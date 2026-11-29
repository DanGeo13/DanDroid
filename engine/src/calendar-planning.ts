import { discoverCalendars, lastDiscovery, SLUGS, type CalendarInfo } from "./calendar.ts";
import { argsFor, executeTool } from "./composio.ts";

const minute = 60_000;
const day = 24 * 60 * minute;

type Selection = { accountId: string; calendarId: string };
type Window = { start: number; end: number };
type Busy = Window & { title: string; calendar: string };

export class CalendarPlanningError extends Error {}

function record(input: unknown): Record<string, unknown> | null {
  return input !== null && typeof input === "object" && !Array.isArray(input) ? input as Record<string, unknown> : null;
}

function timestamp(value: unknown): number {
  if (typeof value !== "string") return NaN;
  const match = /^(20\d{2}-\d{2}-\d{2})T(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d{1,3})?)?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/.exec(value);
  if (!match) return NaN;
  const date = Date.parse(match[1]);
  if (!Number.isFinite(date) || iso(date).slice(0, 10) !== match[1]) return NaN;
  return Date.parse(value);
}

function minutes(value: unknown, min: number, max: number, label: string) {
  if (typeof value !== "number" || !Number.isInteger(value) || value < min || value > max) {
    throw new CalendarPlanningError(`Enter ${label} between ${min} and ${max} minutes.`);
  }
  return value * minute;
}

const iso = (ms: number) => new Date(ms).toISOString();
const asSlot = ({ start, end }: Window) => ({ start: iso(start), end: iso(end) });
const overlaps = (a: Window, b: Window) => a.start < b.end && b.start < a.end;

function selections(raw: unknown): Selection[] {
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > 10) {
    throw new CalendarPlanningError("Choose between one and ten calendars to check.");
  }
  const choices = new Map<string, Selection>();
  for (const value of raw) {
    const choice = record(value);
    if (typeof choice?.accountId !== "string" || !choice.accountId || typeof choice.calendarId !== "string" || !choice.calendarId) {
      throw new CalendarPlanningError("Choose a valid calendar.");
    }
    choices.set(JSON.stringify([choice.accountId, choice.calendarId]), { accountId: choice.accountId, calendarId: choice.calendarId });
  }
  return [...choices.values()];
}

function eventPage(value: unknown, depth = 0): { items: unknown[]; incomplete: boolean } | null {
  const node = record(value);
  if (!node || depth > 5) return null;
  const pageToken = Boolean(node.nextPageToken ?? node.next_page_token);
  for (const key of ["items", "events"]) {
    if (Array.isArray(node[key])) return { items: node[key], incomplete: pageToken };
  }
  for (const child of Object.values(node)) {
    const page = eventPage(child, depth + 1);
    if (page) return { ...page, incomplete: page.incomplete || pageToken };
  }
  return null;
}

async function readBusy(calendar: CalendarInfo, range: Window): Promise<{ busy: Busy[]; incomplete: boolean }> {
  const args = await argsFor(SLUGS.events, {
    cal: { names: ["calendarId", "calendar_id"], value: calendar.calendarId },
    min: { names: ["timeMin", "time_min"], value: iso(range.start) },
    max: { names: ["timeMax", "time_max"], value: iso(range.end) },
    single: { names: ["singleEvents", "single_events"], value: true },
    limit: { names: ["maxResults", "max_results"], value: 250 },
  });
  const required = [["calendarId", "calendar_id"], ["timeMin", "time_min"], ["timeMax", "time_max"], ["singleEvents", "single_events"]];
  if (required.some((names) => !names.some((name) => Object.hasOwn(args, name)))) return { busy: [], incomplete: true };
  const page = eventPage(await executeTool(SLUGS.events, args, calendar.accountId));
  if (!page) return { busy: [], incomplete: true };
  const busy: Busy[] = [];
  let incomplete = page.incomplete;
  for (const item of page.items) {
    const event = record(item);
    if (event?.status === "cancelled" || event?.transparency === "transparent") continue;
    const attendees = event?.attendees;
    if (Array.isArray(attendees) && attendees.some((person) => record(person)?.self === true && record(person)?.responseStatus === "declined")) continue;
    const start = timestamp(record(event?.start)?.dateTime);
    const end = timestamp(record(event?.end)?.dateTime);
    if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) {
      // Opaque all-day events need the source calendar's time zone to place them safely.
      incomplete = true;
      continue;
    }
    if (overlaps({ start, end }, range)) busy.push({
      start, end, calendar: calendar.name,
      title: typeof event?.summary === "string" && event.summary.trim() ? event.summary.slice(0, 160) : "Busy",
    });
  }
  return { busy, incomplete };
}

export async function checkCalendarPlan(raw: unknown) {
  const input = record(raw);
  const preferred = timestamp(input?.preferredStart);
  const window = { start: timestamp(input?.windowStart), end: timestamp(input?.windowEnd) };
  const length = minutes(input?.durationMinutes, 5, 480, "a duration");
  const buffer = minutes(input?.bufferMinutes ?? 0, 0, 180, "a buffer");
  const requested = { start: preferred, end: preferred + length };
  if (![preferred, window.start, window.end].every(Number.isFinite) || window.end - window.start > 7 * day || requested.start < window.start || requested.end > window.end) {
    throw new CalendarPlanningError("Choose a search window of up to seven days that fits the requested time. Include a time zone.");
  }
  const choices = selections(input?.calendars);
  const discovery = lastDiscovery() ?? await discoverCalendars().catch(() => ({ calendars: [] }));
  const range = { start: window.start - buffer, end: window.end + buffer };
  const checks = await Promise.all(choices.map(async (choice) => {
    const calendar = discovery.calendars.find((item) => item.accountId === choice.accountId && item.calendarId === choice.calendarId);
    if (!calendar || calendar.accessRole === "freeBusyReader") return { name: calendar?.name ?? "Selected calendar", busy: [], incomplete: true };
    try {
      return { name: calendar.name, ...await readBusy(calendar, range) };
    } catch {
      return { name: calendar.name, busy: [], incomplete: true };
    }
  }));
  const busy = checks.flatMap((check) => check.busy).sort((a, b) => a.start - b.start);
  const unchecked = checks.filter((check) => check.incomplete).map((check) => check.name);
  const fits = (slot: Window) => !busy.some((event) => overlaps({ start: slot.start - buffer, end: slot.end + buffer }, event));
  const conflicts = busy.filter((event) => overlaps({ start: requested.start - buffer, end: requested.end + buffer }, event))
    .map((event) => ({ ...asSlot(event), title: event.title, calendar: event.calendar }));
  const alternatives: Window[] = [];
  if (conflicts.length && !unchecked.length) {
    const step = 15 * minute;
    for (let start = preferred - Math.floor((preferred - window.start) / step) * step; start + length <= window.end; start += step) {
      const slot = { start, end: start + length };
      if (start !== preferred && fits(slot)) alternatives.push(slot);
    }
    alternatives.sort((a, b) => Math.abs(a.start - preferred) - Math.abs(b.start - preferred) || a.start - b.start);
  }
  return {
    requested: asSlot(requested),
    status: conflicts.length ? "conflict" : unchecked.length ? "unverified" : "available",
    conflicts,
    alternatives: alternatives.slice(0, 3).map(asSlot),
    unchecked,
  };
}
