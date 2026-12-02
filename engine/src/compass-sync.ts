import { createHash } from "node:crypto";
import { collection } from "./store.ts";
import { emit } from "./events.ts";
import { now } from "./util.ts";
import { localParts } from "./time.ts";
import { getSecret } from "./secrets.ts";
import { settings } from "./settings.ts";
import { notifyUser } from "./notify.ts";
import { createEvent, deleteEvent, discoverCalendars, getDestination, lastDiscovery, listEvents, updateEvent, type CalendarInfo } from "./calendar.ts";

/**
 * Compass classes in Dan's own calendar.
 * Dan's timetable lives in a read-only Compass feed calendar that his phone
 * doesn't show. At 6:05 am every day and on Sunday at 7:05 pm (and on "Sync
 * now") DanDroid reads Compass for today and the next 7 days and, for each
 * class, looks in his main calendar:
 *   - nothing at that time: adds the class (same time, title and room) with
 *     a mark in the description, using the same create-and-verify path as
 *     appointments, so re-running never makes a duplicate;
 *   - something already there (a prac, a hand-made entry): leaves it alone,
 *     and only tells Dan if its time or room differs from Compass;
 *   - a class DanDroid added that has since moved or gone: that copy (and only
 *     a copy carrying the mark) is moved or removed to match.
 * Compass is never written to; anything DanDroid didn't add is never changed.
 */
export const ADDED_MARK = "Added by DanDroid from Compass.";
const REF = "Compass ID: ";
export const DAILY_AT = "06:05";
export const SUNDAY_AT = "19:05";
const RETRY_MS = 30 * 60_000;
const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

type Ref = { accountId: string; calendarId: string };
export type SyncStatus = "ok" | "off" | "needs-compass" | "needs-target" | "error";

interface State {
  enabled: boolean;
  /** Chosen by the person when it wasn't obvious. */
  compass: Ref | null;
  target: Ref | null;
  lastRunAt?: string;
  lastStatus?: SyncStatus;
  lastResult?: string;
  lastDifferences: string[];
  /** Differences already told to the person (hashes), so each is mentioned once. */
  flagged: string[];
  /** Hand-made entries earlier matched to a Compass class: compass id → their event id. */
  matched: Record<string, string>;
  lastDaily?: string;
  lastSunday?: string;
  lastAttemptMs?: number;
}
const file = collection<State>("compass-sync", { enabled: true, compass: null, target: null, lastDifferences: [], flagged: [], matched: {} });
const state = () => file.get();

interface Slot {
  id: string;
  summary: string;
  startMs: number;
  endMs: number;
  location: string;
  raw: any;
}
function toSlot(it: any): Slot | null {
  const st = it?.start?.dateTime;
  const en = it?.end?.dateTime;
  if (it?.status === "cancelled" || typeof it?.id !== "string" || !st || !en) return null; // all-day entries don't count
  const startMs = new Date(st).getTime();
  const endMs = new Date(en).getTime();
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs <= startMs) return null;
  return { id: it.id, summary: String(it.summary ?? "").trim(), startMs, endMs, location: String(it.location ?? "").trim(), raw: it };
}
const descLines = (s: Slot) => (typeof s.raw.description === "string" ? s.raw.description.split(/\r?\n/).map((l: string) => l.trim()) : []);
const isOurs = (s: Slot) => descLines(s).includes(ADDED_MARK);
const refOf = (s: Slot) => descLines(s).find((l: string) => l.startsWith(REF))?.slice(REF.length) ?? "";

const norm = (t: string) => t.toLowerCase().replace(/\s+/g, " ").trim();
const esc = (t: string) => t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
/** Same room: equal, or one is the other with more address around it. */
function sameRoom(a: string, b: string) {
  const x = norm(a);
  const y = norm(b);
  if (x === y) return true;
  const [short, long] = x.length <= y.length ? [x, y] : [y, x];
  return !!short && new RegExp(`(^|[^a-z0-9])${esc(short)}($|[^a-z0-9])`).test(long);
}
const sameTime = (a: Slot, b: Slot) => Math.abs(a.startMs - b.startMs) < 60_000 && Math.abs(a.endMs - b.endMs) < 60_000;
const matches = (copy: Slot, c: Slot) => sameTime(copy, c) && copy.summary === (c.summary || "Class") && (!c.location || norm(copy.location) === norm(c.location));

const clock = (ms: number) => {
  const d = new Date(ms);
  const h = d.getHours();
  return `${h % 12 || 12}:${String(d.getMinutes()).padStart(2, "0")} ${h < 12 ? "am" : "pm"}`;
};
const dayName = (ms: number) => DAYS[new Date(ms).getDay()];
const days = (list: number[]) => {
  const names = [...new Set([...list].sort((a, b) => a - b).map(dayName))];
  return names.length > 1 ? `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}` : names[0] ?? "";
};
const classes = (n: number) => `${n} class${n === 1 ? "" : "es"}`;
const hash = (s: string) => createHash("sha1").update(s).digest("hex").slice(0, 16);

// ---------------- Finding the calendars ----------------

const same = (a: Ref | null | undefined, b: Ref | null | undefined) => !!a && !!b && a.accountId === b.accountId && a.calendarId === b.calendarId;
const refOfCal = (c: CalendarInfo): Ref => ({ accountId: c.accountId, calendarId: c.calendarId });
const find = (list: CalendarInfo[], r: Ref | null | undefined) => (r ? list.find((c) => same(refOfCal(c), r)) : undefined);

/** Calendars that look like Compass: read-only, with "compass" or "timetable" in the name or id. */
export function compassCandidates(list: CalendarInfo[]) {
  return list.filter((c) => !c.writable && /compass|timetable/i.test(`${c.name} ${c.calendarId}`));
}

function pickCompass(list: CalendarInfo[]): CalendarInfo | null {
  const chosen = find(list, state().compass);
  if (chosen) return chosen;
  const c = compassCandidates(list);
  return c.length === 1 ? c[0] : null;
}

/** Where classes are added: the chosen calendar, else the main calendar DanDroid saves to, else the main calendar of Compass's own account. */
function pickTarget(list: CalendarInfo[], compass: CalendarInfo): CalendarInfo | null {
  const ok = (c: CalendarInfo | undefined) => (c && c.writable && !same(refOfCal(c), refOfCal(compass)) ? c : null);
  const chosen = ok(find(list, state().target));
  if (chosen) return chosen;
  const dest = ok(find(list, getDestination()));
  if (dest) return dest;
  const mains = list.filter((c) => c.accountId === compass.accountId && c.primary && ok(c));
  return mains.length === 1 ? mains[0] : null;
}

// ---------------- The sync ----------------

export interface SyncResult {
  status: SyncStatus;
  message: string;
  added: number;
  updated: number;
  removed: number;
  differences: number;
}
const none = (status: SyncStatus, message: string): SyncResult => ({ status, message, added: 0, updated: 0, removed: 0, differences: 0 });

let running = false;

export async function syncCompass(): Promise<SyncResult> {
  if (!state().enabled) return finish(none("off", "Turned off."));
  if (running) return none("ok", "A sync is already running.");
  running = true;
  try {
    return finish(await doSync());
  } catch (e) {
    return finish(none("error", `Couldn't finish: ${String((e as Error).message ?? e).slice(0, 160)}`));
  } finally {
    running = false;
  }
}

function finish(r: SyncResult): SyncResult {
  file.update((s) => {
    s.lastRunAt = now();
    s.lastStatus = r.status;
    s.lastResult = r.message;
  });
  emit("compass-sync.changed", {});
  return r;
}

async function doSync(): Promise<SyncResult> {
  const found = await discoverCalendars();
  const compass = pickCompass(found.calendars);
  if (!compass) {
    const n = compassCandidates(found.calendars).length;
    return none("needs-compass", n ? "More than one calendar looks like Compass. Choose the right one in Settings." : "No Compass calendar found. Choose it in Settings.");
  }
  const target = pickTarget(found.calendars, compass);
  if (!target) return none("needs-target", "Choose which calendar the classes should be added to.");
  const dest: Ref = refOfCal(target);

  const from = new Date();
  from.setHours(0, 0, 0, 0);
  const to = new Date(from);
  to.setDate(to.getDate() + 8);
  const compassSlots = (await listEvents(compass.accountId, compass.calendarId, from, to)).map(toSlot).filter((s): s is Slot => !!s);
  const mine = (await listEvents(dest.accountId, dest.calendarId, from, to)).map(toSlot).filter((s): s is Slot => !!s);

  const ours = mine.filter(isOurs);
  const others = mine.filter((s) => !isOurs(s));
  const byRef = new Map<string, Slot>();
  for (const o of ours) if (refOf(o) && !byRef.has(refOf(o))) byRef.set(refOf(o), o);
  const compassIds = new Set(compassSlots.map((c) => c.id));

  const addedAt: number[] = [];
  const updatedAt: number[] = [];
  const removedAt: number[] = [];
  const toCheck: { id: string; c: Slot }[] = [];
  let unconfirmed = 0;
  let failed = 0;
  const diffs: { key: string; text: string }[] = [];
  const matched = { ...state().matched };

  for (const c of compassSlots) {
    const copy = byRef.get(c.id);
    const description = `${ADDED_MARK}\n${REF}${c.id}`;
    const ev = { summary: c.summary || "Class", start: new Date(c.startMs).toISOString(), durationMinutes: Math.max(1, Math.round((c.endMs - c.startMs) / 60_000)), location: c.location || undefined, description };
    if (copy) {
      // DanDroid's own copy: keep it the same as Compass.
      if (matches(copy, c)) continue;
      try {
        await updateEvent(dest, copy.id, ev);
        toCheck.push({ id: copy.id, c });
        updatedAt.push(c.startMs);
      } catch {
        failed++;
      }
      continue;
    }
    const overlapping = others.filter((o) => o.startMs < c.endMs && o.endMs > c.startMs).sort((a, b) => Math.abs(a.startMs - c.startMs) - Math.abs(b.startMs - c.startMs));
    const existing = overlapping[0];
    if (existing) {
      matched[c.id] = existing.id;
      const timeDiffers = !sameTime(existing, c);
      const roomDiffers = !!c.location && !sameRoom(existing.location, c.location);
      if (timeDiffers || roomDiffers) {
        const yours = [roomDiffers ? existing.location || "no room" : "", timeDiffers ? `${clock(existing.startMs)}–${clock(existing.endMs)}` : ""].filter(Boolean).join(", ");
        const theirs = [roomDiffers ? c.location : "", timeDiffers ? `${clock(c.startMs)}–${clock(c.endMs)}` : ""].filter(Boolean).join(", ");
        diffs.push({ key: hash([c.id, c.startMs, c.endMs, c.location, existing.id, existing.startMs, existing.endMs, existing.location].join("|")), text: `${dayName(c.startMs)} ${c.summary} differs from Compass (your entry: ${yours}; Compass: ${theirs})` });
      }
      continue;
    }
    // A hand-made entry that used to match this class, now somewhere else: flag it rather than add a second one.
    const old = matched[c.id] ? others.find((o) => o.id === matched[c.id]) : undefined;
    if (old) {
      diffs.push({ key: hash(["moved", c.id, c.startMs, c.endMs, old.id, old.startMs].join("|")), text: `${dayName(c.startMs)} ${c.summary} moved in Compass to ${clock(c.startMs)}–${clock(c.endMs)} (your entry is at ${clock(old.startMs)}–${clock(old.endMs)})` });
      continue;
    }
    const r = await createEvent(ev, dest).catch(() => null);
    if (r?.status === "created" && r.verified) addedAt.push(c.startMs);
    else if (r?.status === "created") unconfirmed++;
    else if (r?.status !== "duplicate") failed++;
  }

  // DanDroid's own copies of classes that are no longer in Compass.
  for (const o of ours) {
    const ref = refOf(o);
    if (!ref || compassIds.has(ref)) continue;
    try {
      await deleteEvent(dest, o.id);
      removedAt.push(o.startMs);
    } catch {
      failed++;
    }
  }

  // Check the moves really happened.
  if (toCheck.length) {
    const after = (await listEvents(dest.accountId, dest.calendarId, from, to).catch(() => [])).map(toSlot).filter((s): s is Slot => !!s);
    for (const { id, c } of toCheck) {
      const e = after.find((s) => s.id === id);
      if (!e || !matches(e, c)) {
        unconfirmed++;
        updatedAt.splice(updatedAt.indexOf(c.startMs), 1);
      }
    }
  }

  const prev = new Set(state().flagged);
  const fresh = diffs.filter((d) => !prev.has(d.key));
  file.update((s) => {
    s.flagged = diffs.map((d) => d.key);
    s.matched = matched;
    s.lastDifferences = diffs.map((d) => d.text);
  });

  const lines: string[] = [];
  if (addedAt.length) lines.push(`Added ${classes(addedAt.length)} to your calendar for ${days(addedAt)}.`);
  if (updatedAt.length) lines.push(`Updated ${classes(updatedAt.length)} to match Compass for ${days(updatedAt)}.`);
  if (removedAt.length) lines.push(`Removed ${classes(removedAt.length)} no longer in Compass for ${days(removedAt)}.`);
  for (const d of fresh.slice(0, 3)) lines.push(`${d.text}.`);
  if (fresh.length > 3) lines.push(`${fresh.length - 3} more differ from Compass.`);
  if (unconfirmed) lines.push(`${classes(unconfirmed)} may not have saved. Please check your calendar.`);
  if (lines.length)
    await notifyUser({ title: "Compass classes", body: lines.join(" "), priority: "normal", type: "compass-sync", source: "Compass", silentRecord: false }).catch(() => {});

  const parts = [
    addedAt.length ? `added ${classes(addedAt.length)}` : "",
    updatedAt.length ? `updated ${updatedAt.length}` : "",
    removedAt.length ? `removed ${removedAt.length}` : "",
    diffs.length ? `${diffs.length} difference${diffs.length === 1 ? "" : "s"} to check` : "",
    failed ? `${failed} couldn't be saved` : "",
  ].filter(Boolean);
  return {
    status: failed && !addedAt.length && !updatedAt.length && !removedAt.length ? "error" : "ok",
    message: parts.length ? `Checked ${classes(compassSlots.length)}: ${parts.join(", ")}.` : `Checked ${classes(compassSlots.length)}: nothing to change.`,
    added: addedAt.length,
    updated: updatedAt.length,
    removed: removedAt.length,
    differences: diffs.length,
  };
}

// ---------------- Settings and status ----------------

const label = (c: CalendarInfo | undefined) => (c ? { accountId: c.accountId, calendarId: c.calendarId, name: c.name, accountAlias: c.accountAlias } : null);

export function status() {
  const s = state();
  const list = lastDiscovery()?.calendars ?? [];
  const compass = pickCompass(list);
  const target = compass ? pickTarget(list, compass) : null;
  return {
    enabled: s.enabled,
    compass: label(compass ?? undefined),
    /** True when DanDroid can't tell which calendar is Compass, so it does nothing until one is chosen. */
    needsCompass: !compass,
    needsTarget: !!compass && !target,
    target: label(target ?? undefined),
    calendars: list.map((c) => ({ ...refOfCal(c), name: c.name, accountAlias: c.accountAlias, writable: c.writable })),
    dailyAt: DAILY_AT,
    sundayAt: SUNDAY_AT,
    lastRunAt: s.lastRunAt ?? null,
    lastStatus: s.lastStatus ?? null,
    lastResult: s.lastResult ?? null,
    differences: s.lastDifferences,
  };
}

const asRef = (v: any): Ref | null | undefined => {
  if (v === null) return null;
  return typeof v?.accountId === "string" && typeof v?.calendarId === "string" ? { accountId: v.accountId, calendarId: v.calendarId } : undefined;
};

export function configure(input: any) {
  const compass = asRef(input?.compass);
  const target = asRef(input?.target);
  file.update((s) => {
    if (typeof input?.enabled === "boolean") s.enabled = input.enabled;
    if (compass !== undefined) s.compass = compass;
    if (target !== undefined) s.target = target;
  });
  emit("compass-sync.changed", {});
  return status();
}

// ---------------- Schedule ----------------

let ticker: NodeJS.Timeout | null = null;
/** Every minute: at/after 6:05 am once a day, and after 7:05 pm on Sundays. A failed try waits half an hour. */
export function startCompassSync() {
  if (ticker) return;
  const tick = () => {
    const s = state();
    if (!s.enabled || running || !getSecret("composio") || !settings().composio.userId) return; // nothing to read until Google Calendar is connected
    const p = localParts(new Date());
    const dailyDue = p.hm >= DAILY_AT && s.lastDaily !== p.ymd;
    const sundayDue = p.wd === 0 && p.hm >= SUNDAY_AT && s.lastSunday !== p.ymd;
    if (!dailyDue && !sundayDue) return;
    if (s.lastAttemptMs && Date.now() - s.lastAttemptMs < RETRY_MS && s.lastStatus === "error") return;
    file.update((x) => void (x.lastAttemptMs = Date.now()));
    void syncCompass().then((r) => {
      if (r.status === "error") return;
      file.update((x) => {
        if (dailyDue) x.lastDaily = p.ymd;
        if (sundayDue) x.lastSunday = p.ymd;
      });
    });
  };
  ticker = setInterval(tick, 60_000);
  ticker.unref?.();
}
