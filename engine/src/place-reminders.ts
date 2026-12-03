import { collection } from "./store.ts";
import { emit } from "./events.ts";
import { clip, id as newId, now } from "./util.ts";
import { bridge, bridgeAvailable } from "./bridge.ts";
import { getLocation } from "./location.ts";
import { inQuietHours, notifyUser } from "./notify.ts";
import { clearNeed, postNeed } from "./needs.ts";
import { cachedDay, expectedDay, listPlaces, metres, type ExpectedStop, type Place } from "./places.ts";
import { localParts } from "./time.ts";

/**
 * "Remind me when I get to work / leave work to…". No tracking: location is only asked for around the
 * times the calendar says Dan should be arriving or leaving, one fix every 5 or 15 minutes, never
 * continuously. Only reminders, outcomes ("inside", "outside", "no fix") and times are kept; never coordinates.
 */
export type When = "arrive" | "leave";
export type Repeat = "once" | "every weekday" | "every day";

export interface PlaceReminder {
  id: string;
  placeId: string;
  placeName: string;
  when: When;
  text: string;
  repeat: Repeat;
  /** Normal priority unless Dan asked for sound. */
  sound: boolean;
  createdAt: string;
  status: "active" | "done";
  /** First day (YYYY-MM-DD) this reminder may fire; moves on after a repeating reminder fires. */
  notBefore: string;
  /** Day a fix was last seen inside the place (needed before "left" can count). */
  insideOn?: string;
  firedAt?: string;
}

interface Outgoing { id: string; placeName: string; when: When; text: string; sound: boolean; day: string }

const store = collection<{ reminders: PlaceReminder[]; outbox: Outgoing[]; blocked: string | null; fallback: { date: string; n: number } }>("place-reminders", { reminders: [], outbox: [], blocked: null, fallback: { date: "", n: 0 } });
store.update((s) => {
  s.reminders ??= [];
  s.outbox ??= [];
  s.blocked ??= null;
  s.fallback ??= { date: "", n: 0 };
});
/** What a check ran and found. Never positions. */
const checkLog = collection<{ at: string; place: string; when: When; outcome: "inside" | "outside" | "no fix" }[]>("place-reminder-checks", []);

export class PlaceReminderError extends Error {}

const MIN = 60_000;
const ACCURACY_M = 150;
const FALLBACK_DAILY_CAP = 20;
const NEED_KEY = "place-reminders-location";
export const recentPlaceChecks = () => checkLog.get().slice().reverse().slice(0, 30);

/** Seams for tests (a fixed clock and a fixed calendar). */
export const deps = {
  now: () => new Date(),
  plans: defaultPlans as (placeId: string, at: Date) => Promise<ExpectedStop[]>,
};

const changed = () => emit("place-reminders", {});
const ymd = (d: Date) => localParts(d).ymd;
const atHour = (d: Date, h: number) => new Date(d.getFullYear(), d.getMonth(), d.getDate(), h).getTime();
const isWeekday = (d: Date) => d.getDay() >= 1 && d.getDay() <= 5;

function nextDay(from: Date, repeat: Repeat): string {
  const d = new Date(from.getFullYear(), from.getMonth(), from.getDate() + 1);
  while (repeat === "every weekday" && !isWeekday(d)) d.setDate(d.getDate() + 1);
  return ymd(d);
}

// ---------------- The reminders ----------------

export const listPlaceReminders = () => store.get().reminders.filter((r) => r.status === "active").map((r) => ({ ...r }));

export function addPlaceReminder(input: { place: Place; when: string; text: string; repeat?: string; sound?: boolean }): PlaceReminder {
  const { place } = input;
  if (input.when !== "arrive" && input.when !== "leave") throw new PlaceReminderError('Say whether it is when you "arrive" or when you "leave".');
  const text = clip(String(input.text ?? "").trim(), 200);
  if (!text) throw new PlaceReminderError("What should the reminder say?");
  const repeat = (input.repeat ?? "once") as Repeat;
  if (!["once", "every weekday", "every day"].includes(repeat)) throw new PlaceReminderError('Repeat can be "once", "every weekday" or "every day".');
  if (place.lat === undefined || place.lon === undefined)
    throw new PlaceReminderError(`${place.name} doesn't have a saved position yet, so DanDroid can't tell when you're there. Open Places and tap "Save my current position" while you're at ${place.name}, then ask again.`);
  if (listPlaceReminders().length >= 20) throw new PlaceReminderError("That's the most place reminders DanDroid keeps (20). Cancel one first.");
  const at = deps.now();
  const r: PlaceReminder = {
    id: newId("prem"), placeId: place.id, placeName: place.name, when: input.when, text, repeat, sound: input.sound === true, createdAt: at.toISOString(), status: "active",
    notBefore: repeat === "every weekday" && !isWeekday(at) ? nextDay(at, repeat) : ymd(at),
  };
  store.update((s) => {
    s.reminders.push(r);
    // Keep the finished ones short.
    const done = s.reminders.filter((x) => x.status === "done");
    if (done.length > 30) s.reminders = s.reminders.filter((x) => x.status === "active" || done.slice(-30).includes(x));
  });
  changed();
  return { ...r };
}

export function cancelPlaceReminder(id: string): boolean {
  const had = store.get().reminders.some((r) => r.id === id && r.status === "active");
  if (had) store.update((s) => void (s.reminders = s.reminders.filter((r) => r.id !== id)));
  if (had) changed();
  return had;
}

/** The saved place a name means (matched like a calendar venue), or the short question to ask when it isn't exactly one. */
export function findPlaceByName(name: string): { place: Place } | { question: string } {
  const places = listPlaces();
  const saved = places.length ? `Saved places: ${places.map((p) => p.name).join(", ")}.` : "There are no saved places yet. Add one in Places first.";
  const text = String(name ?? "").trim();
  const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
  const words = (p: Place) => [p.name, ...p.aliases].map(norm).filter(Boolean);
  const exact = places.filter((p) => words(p).includes(norm(text)));
  if (exact.length === 1) return { place: exact[0] };
  const loose = places.filter((p) => words(p).some((w) => ` ${norm(text)} `.includes(` ${w} `)));
  if (!exact.length && loose.length === 1) return { place: loose[0] };
  const hits = exact.length ? exact : loose;
  if (hits.length > 1) return { question: `"${text}" could be ${hits.map((p) => p.name).join(" or ")}. Which place do you mean?` };
  return { question: `I don't have a saved place called "${text}". ${saved} Which one do you mean?` };
}

// ---------------- When to look ----------------

async function defaultPlans(placeId: string, at: Date): Promise<ExpectedStop[]> {
  let day = cachedDay("today");
  if (!day || day.date !== ymd(at) || Date.now() - Date.parse(day.checkedAt) > 15 * MIN) day = await expectedDay("today", at);
  return day.stops.filter((s) => s.place?.id === placeId && !s.home);
}

interface Look { from: number; to: number; every: number; fallback: boolean }

/** The times to look for one reminder today, or null when nothing is expected. */
function lookWindow(r: PlaceReminder, place: Place, stops: ExpectedStop[], at: Date): Look | null {
  const starts = stops.map((s) => Date.parse(s.start)).filter(Number.isFinite);
  if (r.when === "arrive") {
    if (starts.length) {
      const first = Math.min(...starts);
      return { from: first - 30 * MIN, to: first + 60 * MIN, every: 5 * MIN, fallback: false };
    }
    return { from: atHour(at, 7), to: atHour(at, 19), every: 15 * MIN, fallback: true };
  }
  if (starts.length) {
    const ends = stops.map((s) => (s.end ? Date.parse(s.end) : Date.parse(s.start) + 60 * MIN)).filter(Number.isFinite);
    const last = Math.max(...ends);
    return { from: last, to: last + 120 * MIN, every: 5 * MIN, fallback: false };
  }
  if (place.work && isWeekday(at)) return { from: atHour(at, 15), to: atHour(at, 15) + 120 * MIN, every: 5 * MIN, fallback: false };
  return null;
}

// ---------------- Checking ----------------

const lastCheck = new Map<string, number>();
/** Distance (metres) of the last fix seen outside a place, for "moving away". Never coordinates; not kept across restarts. */
const lastOutside = new Map<string, number>();
let running = false;

const logCheck = (r: PlaceReminder, outcome: "inside" | "outside" | "no fix", at: Date) =>
  checkLog.update((l) => {
    l.push({ at: at.toISOString(), place: r.placeName, when: r.when, outcome });
    if (l.length > 200) l.splice(0, l.length - 200);
  });

const NO_PERMISSION = new Set(["permission_not_requested", "permission_denied", "permission_permanently_denied"]);

function askForLocation() {
  postNeed(NEED_KEY, {
    kind: "question",
    title: "Place reminders need location",
    detail: "DanDroid needs your location to tell when you arrive at or leave a place. It only checks around the times in your plans, never all the time. Turn it on in Settings → Phone → Location.",
    options: ["OK"],
    link: "settings:phone",
  }, () => {});
}

/** Has the permission changed since it was missing? A permission query only; no location is read. */
async function permissionBack(): Promise<boolean> {
  if (!bridgeAvailable()) return false;
  const p = await bridge<{ permission?: string }>("/location/permission").catch(() => null);
  return p?.permission === "granted";
}

function finish(r: PlaceReminder, at: Date) {
  store.update((s) => {
    const x = s.reminders.find((y) => y.id === r.id);
    if (!x) return;
    x.firedAt = at.toISOString();
    x.insideOn = undefined;
    if (x.repeat === "once") x.status = "done";
    else x.notBefore = nextDay(at, x.repeat);
    s.outbox.push({ id: x.id, placeName: x.placeName, when: x.when, text: x.text, sound: x.sound, day: ymd(at) });
  });
  lastOutside.delete(r.id);
  lastCheck.delete(r.id);
  changed();
}

/** Sends what's waiting, unless it's quiet hours (then it waits until they end). */
async function deliver() {
  if (!store.get().outbox.length || inQuietHours()) return;
  const out = store.get().outbox.slice();
  store.update((s) => void (s.outbox = s.outbox.filter((o) => !out.includes(o))));
  for (const o of out) {
    await notifyUser({
      title: o.when === "arrive" ? `You're at ${o.placeName}` : `You're leaving ${o.placeName}`,
      body: o.text,
      priority: o.sound ? "high" : "normal",
      type: "place-reminder",
      source: "Place reminders",
      eventId: `place-reminder:${o.id}:${o.day}`,
      durableEvent: true,
    }).catch(() => {});
  }
}

/** One round of checking. Called every minute; looks at the phone only when a reminder's window says it is time. */
export async function runPlaceChecks(at: Date = deps.now()): Promise<void> {
  if (running) return;
  running = true;
  try {
    await deliver();
    const today = ymd(at);
    const places = listPlaces();
    const active = store.get().reminders.filter((r) => r.status === "active");
    for (const r of active.filter((x) => !places.some((p) => p.id === x.placeId))) cancelPlaceReminder(r.id); // its place was removed
    const eligible = active.filter((r) => r.notBefore <= today && places.some((p) => p.id === r.placeId));
    if (!eligible.length) return;
    if (store.get().blocked) {
      if (!(await permissionBack())) return;
      store.update((s) => void (s.blocked = null));
      clearNeed(NEED_KEY);
    }
    const plans = new Map<string, ExpectedStop[]>();
    let due: { r: PlaceReminder; place: Place; look: Look }[] = [];
    for (const r of eligible) {
      const place = places.find((p) => p.id === r.placeId)!;
      if (place.lat === undefined || place.lon === undefined) continue;
      if (!plans.has(place.id)) plans.set(place.id, await deps.plans(place.id, at).catch(() => []));
      const look = lookWindow(r, place, plans.get(place.id)!, at);
      const t = at.getTime();
      if (!look || t < look.from || t > look.to) continue;
      if (t - (lastCheck.get(r.id) ?? 0) < look.every - 30_000) continue;
      due.push({ r, place, look });
    }
    const spent = store.get().fallback.date === today ? store.get().fallback.n : 0;
    if (spent >= FALLBACK_DAILY_CAP) due = due.filter((d) => !d.look.fallback);
    if (!due.length) return;
    if (due.every((d) => d.look.fallback)) store.update((s) => void (s.fallback = { date: today, n: spent + 1 }));
    for (const d of due) lastCheck.set(d.r.id, at.getTime());

    const fix = await getLocation("Place reminders", 5 * MIN);
    if (NO_PERMISSION.has(String(fix.error ?? ""))) {
      store.update((s) => void (s.blocked = fix.permission));
      for (const d of due) logCheck(d.r, "no fix", at);
      askForLocation();
      return;
    }
    const usable = !fix.error && !fix.stale && typeof fix.latitude === "number" && typeof fix.longitude === "number" && typeof fix.accuracy_m === "number" && fix.accuracy_m <= ACCURACY_M;
    for (const { r, place } of due) {
      if (!usable) {
        logCheck(r, "no fix", at);
        continue;
      }
      const d = metres({ lat: fix.latitude!, lon: fix.longitude! }, { lat: place.lat!, lon: place.lon! });
      const inside = d <= 300;
      logCheck(r, inside ? "inside" : "outside", at);
      if (inside) {
        lastOutside.delete(r.id);
        if (r.when === "arrive") finish(r, at);
        else store.update((s) => void (s.reminders.find((x) => x.id === r.id)!.insideOn = today));
        continue;
      }
      if (r.when !== "leave") continue;
      const prev = lastOutside.get(r.id);
      lastOutside.set(r.id, d);
      const seenInside = store.get().reminders.find((x) => x.id === r.id)?.insideOn === today;
      if (seenInside && prev !== undefined && d > prev) finish(r, at);
    }
    await deliver();
  } finally {
    running = false;
  }
}

let timer: NodeJS.Timeout | null = null;
/** Every minute; does nothing unless a reminder's window is open. */
export function startPlaceReminders() {
  if (timer) return;
  timer = setInterval(() => void runPlaceChecks().catch(() => {}), 60_000);
  timer.unref?.();
}
