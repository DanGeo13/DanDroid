import { busyBetween, discoverCalendars, listEvents } from "../calendar.ts";

type CalendarEvent = { name: string; title: string; start: string; end: string; allDay: boolean };
export async function readCalendarDay(value: unknown) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) throw new Error("Use a date in YYYY-MM-DD format.");
  const from = new Date(`${value}T00:00:00`);
  if (!Number.isFinite(from.getTime()) || from.getFullYear() !== Number(value.slice(0, 4)) ||
      from.getMonth() + 1 !== Number(value.slice(5, 7)) || from.getDate() !== Number(value.slice(8))) throw new Error("Use a valid date.");
  const to = new Date(from);
  to.setDate(to.getDate() + 1);
  const { events: all, calendarsRead, partial } = await readCalendars(from, to);
  return { date: value, calendarsRead, partial, events: all.slice(0, 75).map(({ location: _where, ...e }) => e), truncated: all.length > 75 };
}

/** Every event between two moments, across the connected calendars (at most 12). */
export async function readCalendars(from: Date, to: Date, max?: number) {
  const calendars = await discoverCalendars();
  const issues = calendars.problems.length;
  const selected = calendars.calendars.slice(0, 12);
  let full = false;
  const batches = await Promise.allSettled(selected.map(async (entry) => {
    const events = await listEvents(entry.accountId, entry.calendarId, from, to, max);
    if (max && events.length >= max) full = true;
    return events.filter((e) => e.status !== "cancelled").flatMap((e): (CalendarEvent & { location: string })[] => {
      const start = e.start?.dateTime ?? e.start?.date;
      const end = e.end?.dateTime ?? e.end?.date;
      if (typeof start !== "string" || typeof end !== "string") return [];
      const normalise = (part: string) => part.includes("T") && Number.isFinite(Date.parse(part)) ? new Date(part).toISOString() : part;
      return [{ name: entry.name, title: String(e.summary ?? "Untitled event").slice(0, 160), start: normalise(start), end: normalise(end), allDay: !e.start.dateTime, location: String(e.location ?? "").slice(0, 200) }];
    });
  }));
  const all = batches.flatMap((r) => r.status === "fulfilled" ? r.value : []);
  const partial = issues > 0 || batches.some((r) => r.status === "rejected") || calendars.calendars.length > selected.length;
  return { calendarsRead: batches.filter((r) => r.status === "fulfilled").length, partial: partial || full, events: all };
}

export async function calendarConflict(input: Record<string, unknown>) {
  const start = new Date(String(input.start ?? ""));
  const end = new Date(String(input.end ?? ""));
  const length = end.getTime() - start.getTime();
  if (!Number.isFinite(length) || length <= 0 || length > 24 * 3600_000) throw new Error("Use a valid start and end less than one day apart.");
  const result = await busyBetween(start, end);
  return { conflict: result.busy, event: result.event };
}

export function duplicateSummary(day: Awaited<ReturnType<typeof readCalendarDay>>) {
  if (!day.calendarsRead) return "No connected calendar could be read.";
  const groups = new Map<string, CalendarEvent[]>();
  for (const event of day.events) {
    const key = JSON.stringify([event.title.trim().toLowerCase(), event.start, event.end, event.allDay]);
    const group = groups.get(key) ?? [];
    group.push(event);
    groups.set(key, group);
  }
  const duplicates = [...groups.values()].filter((group) => group.length > 1);
  const result = duplicates.length ? `Possible duplicates on ${day.date}\n\n${duplicates.map((group) =>
    `- ${group[0].title} · ${group.length} matching entries · ${group.map((e) => e.name).join(", ")}`).join("\n")}`
    : `No matching title and time pairs on ${day.date} in the events checked.`;
  return day.partial || day.truncated ? `${result}\n\nSome calendars or events were unavailable in this check.` : result;
}
