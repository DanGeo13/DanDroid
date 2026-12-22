import { collection } from "./store.ts";
import { emit } from "./events.ts";
import { clip, id as newId, now } from "./util.ts";
import { argsFor, executeTool } from "./composio.ts";
import { getSecret } from "./secrets.ts";
import { discoverCalendars, getDestination, lastDiscovery, SLUGS, type CalendarInfo } from "./calendar.ts";

/**
 * Places: where Dan expects to be, worked out from his calendar and saved places.
 * Calendar predictions are plans, not positions: each carries a confidence and is
 * re-read when the calendar changes. The phone's actual position is only ever a
 * one-time check he starts (the existing location permission); nothing tracks him.
 */
export interface Place {
  id: string;
  name: string;
  /** Other names the calendar might use ("work", "the clinic"). */
  aliases: string[];
  address?: string;
  /** Bureau of Meteorology forecast district, for weather warnings. */
  district?: string;
  /** Minutes to allow for parking and walking in (used for journeys). */
  bufferMinutes: number;
  /** Set only when Dan saves his current position for this place. */
  lat?: number;
  lon?: number;
  home?: boolean;
  /** Where work events happen when the calendar gives no usable address. */
  work?: boolean;
  createdAt: string;
}

export interface WorkRules {
  /** Every event in these calendars counts as work. */
  calendars: { accountId: string; calendarId: string }[];
  /** Events whose title contains one of these words count as work. */
  keywords: string[];
}

export interface PlaceSettings {
  /** Calendars to read; null means the primary calendars plus DanDroid's save calendar. */
  calendars: { accountId: string; calendarId: string }[] | null;
  work: WorkRules;
}

export type Confidence = "confirmed" | "likely" | "unknown";

export interface ExpectedStop {
  key: string;
  start: string;
  end?: string;
  title: string;
  calendar?: string;
  /** What the calendar says, as written. */
  venue?: string;
  place?: { id: string; name: string; district?: string };
  confidence: Confidence;
  /** Two or more possible venues: Dan picks one. */
  ambiguous?: string[];
  note: string;
  home?: boolean;
  /** A work event (work calendar or a work keyword in the title). */
  work?: boolean;
}

export interface ExpectedDay {
  day: "today" | "tomorrow";
  date: string;
  stops: ExpectedStop[];
  checkedAt: string;
  /** Calendars that couldn't be read completely. */
  unchecked: string[];
  problem?: string;
  /** No calendar is connected yet, so the fix is to connect one, not to try again. */
  connect?: boolean;
}

/** NSW forecast districts used by the Bureau's warnings. */
export const NSW_DISTRICTS = [
  "Metropolitan", "Hunter", "Illawarra", "South Coast", "Central Tablelands", "Southern Tablelands", "Northern Tablelands",
  "Mid North Coast", "Northern Rivers", "North West Slopes and Plains", "Central West Slopes and Plains", "South West Slopes",
  "Riverina", "Lower Western", "Upper Western", "Snowy Mountains", "Australian Capital Territory",
];

const store = collection<{ places: Place[]; settings: PlaceSettings; venueChoices: Record<string, string>; cache: Partial<Record<"today" | "tomorrow", ExpectedDay>> }>("places", {
  places: [],
  settings: { calendars: null, work: { calendars: [], keywords: [] } },
  venueChoices: {},
  cache: {},
});
store.update((s) => {
  s.places ??= [];
  s.settings ??= { calendars: null, work: { calendars: [], keywords: [] } };
  s.settings.work ??= { calendars: [], keywords: [] };
  s.venueChoices ??= {};
  s.cache ??= {};
});

export class PlaceError extends Error {}
const changed = () => emit("places", {});

export const listPlaces = () => store.get().places.slice();
export const placeSettings = () => store.get().settings;
export const homePlace = () => store.get().places.find((p) => p.home);
export const workPlace = () => store.get().places.find((p) => p.work);

const cleanList = (v: unknown) => (Array.isArray(v) ? v : String(v ?? "").split(","))
  .map((x) => String(x).trim()).filter(Boolean).slice(0, 12).map((x) => clip(x, 80));

export function savePlace(input: any): Place {
  const name = String(input?.name ?? "").trim();
  if (!name) throw new PlaceError("Give the place a name, like Home or School.");
  const district = input?.district ? String(input.district) : undefined;
  if (district && !NSW_DISTRICTS.includes(district)) throw new PlaceError("Choose a weather district from the list.");
  const buffer = Number(input?.bufferMinutes ?? 10);
  if (!Number.isFinite(buffer) || buffer < 0 || buffer > 120) throw new PlaceError("The buffer should be between 0 and 120 minutes.");
  let saved: Place | undefined;
  store.update((s) => {
    const existing = input?.id ? s.places.find((p) => p.id === input.id) : undefined;
    if (input?.id && !existing) throw new PlaceError("That place no longer exists.");
    const base: Place = existing ?? { id: newId("place"), name, aliases: [], bufferMinutes: 10, createdAt: now() };
    Object.assign(base, {
      name: clip(name, 80),
      aliases: cleanList(input?.aliases ?? base.aliases),
      address: input?.address !== undefined ? (String(input.address).trim() ? clip(String(input.address).trim(), 200) : undefined) : base.address,
      district,
      bufferMinutes: Math.round(buffer),
    });
    if (input?.home === true) for (const p of s.places) p.home = false;
    if (input?.home !== undefined) base.home = input.home === true;
    if (input?.work === true) for (const p of s.places) p.work = false;
    if (input?.work !== undefined) base.work = input.work === true;
    if (!existing) s.places.push(base);
    if (s.places.length > 100) throw new PlaceError("That's the most places DanDroid keeps. Remove one first.");
    saved = { ...base };
  });
  changed();
  return saved!;
}

export function deletePlace(id: string) {
  store.update((s) => {
    s.places = s.places.filter((p) => p.id !== id);
    for (const [k, v] of Object.entries(s.venueChoices)) if (v === `place:${id}`) delete s.venueChoices[k];
  });
  changed();
}

/** Saves the position from a one-time location check onto a place (so later checks can recognise it). */
export function setPlacePosition(id: string, lat: number, lon: number) {
  if (![lat, lon].every(Number.isFinite) || Math.abs(lat) > 90 || Math.abs(lon) > 180) throw new PlaceError("That position isn't valid.");
  let saved: Place | undefined;
  store.update((s) => {
    const p = s.places.find((x) => x.id === id);
    if (!p) throw new PlaceError("That place no longer exists.");
    p.lat = Math.round(lat * 1e5) / 1e5;
    p.lon = Math.round(lon * 1e5) / 1e5;
    saved = { ...p };
  });
  changed();
  return saved!;
}

export function setPlaceSettings(input: any): PlaceSettings {
  const calendars = input?.calendars === null ? null : Array.isArray(input?.calendars)
    ? input.calendars.filter((c: any) => typeof c?.accountId === "string" && typeof c?.calendarId === "string").map((c: any) => ({ accountId: c.accountId, calendarId: c.calendarId }))
    : store.get().settings.calendars;
  const pairs = (v: any) => (Array.isArray(v) ? v.filter((c: any) => typeof c?.accountId === "string" && typeof c?.calendarId === "string").slice(0, 10).map((c: any) => ({ accountId: c.accountId, calendarId: c.calendarId })) : null);
  const prev = store.get().settings.work ?? { calendars: [], keywords: [] };
  const work: WorkRules = {
    calendars: pairs(input?.work?.calendars) ?? prev.calendars,
    keywords: input?.work?.keywords !== undefined ? cleanList(input.work.keywords).map((k) => k.toLowerCase()) : prev.keywords,
  };
  store.update((s) => void (s.settings = { calendars, work }));
  changed();
  return store.get().settings;
}

// ---------------- Matching a calendar venue to a saved place ----------------

const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
const mentions = (text: string, word: string) => {
  const w = norm(word);
  return Boolean(w) && ` ${norm(text)} `.includes(` ${w} `);
};

/** Splits "Library or Hall B" / "Room 4 / Room 6" into possible venues. */
function alternatives(venue: string): string[] {
  const parts = venue.split(/\s+(?:or|OR|Or)\s+|\s*\/\s*|\s*;\s*/).map((x) => x.trim()).filter((x) => x.length > 1);
  return parts.length > 1 ? parts.slice(0, 4) : [];
}

export function matchVenue(venue: string | undefined, choice?: string): Pick<ExpectedStop, "place" | "confidence" | "ambiguous" | "note" | "venue"> {
  const places = store.get().places;
  const asPlace = (p: Place) => ({ id: p.id, name: p.name, district: p.district });
  if (choice?.startsWith("place:")) {
    const p = places.find((x) => x.id === choice.slice(6));
    if (p) return { venue, place: asPlace(p), confidence: "confirmed", note: "Venue you confirmed" };
  } else if (choice?.startsWith("text:")) {
    return { venue: choice.slice(5), confidence: "confirmed", note: "Venue you confirmed" };
  }
  const text = (venue ?? "").trim();
  if (!text) return { confidence: "unknown", note: "No venue in the calendar" };
  const options = alternatives(text);
  if (options.length) return { venue: text, confidence: "unknown", ambiguous: options, note: `The calendar lists ${options.length} possible venues` };
  const hits = places.filter((p) => [p.name, ...p.aliases].some((w) => mentions(text, w)) || (p.address && norm(text) === norm(p.address)));
  if (hits.length === 1) return { venue: text, place: asPlace(hits[0]), confidence: "likely", note: `Saved place · from calendar` };
  if (hits.length > 1) return { venue: text, confidence: "unknown", ambiguous: hits.map((p) => p.name), note: "Matches more than one saved place" };
  return { venue: text, confidence: "likely", note: "Calendar venue" };
}

export function confirmVenue(key: string, value: { placeId?: string; venue?: string }) {
  const k = String(key ?? "");
  if (!k) throw new PlaceError("Which event is this for?");
  let v: string;
  if (value?.placeId) {
    if (!store.get().places.some((p) => p.id === value.placeId)) throw new PlaceError("That place no longer exists.");
    v = `place:${value.placeId}`;
  } else if (value?.venue && String(value.venue).trim()) v = `text:${clip(String(value.venue).trim(), 200)}`;
  else throw new PlaceError("Choose a saved place or type the venue.");
  store.update((s) => {
    s.venueChoices[k] = v;
    const keys = Object.keys(s.venueChoices);
    if (keys.length > 300) for (const old of keys.slice(0, keys.length - 300)) delete s.venueChoices[old];
    for (const d of Object.values(s.cache)) {
      const stop = d?.stops.find((x) => x.key === k);
      if (stop) Object.assign(stop, matchVenue(stop.venue, v));
    }
  });
  changed();
}

// ---------------- Work events ----------------

/** A work event: in a chosen work calendar, or a work keyword in its title. */
export function isWorkEvent(cal: { accountId: string; calendarId: string }, title: string): boolean {
  const w = store.get().settings.work ?? { calendars: [], keywords: [] };
  if (w.calendars.some((c) => c.accountId === cal.accountId && c.calendarId === cal.calendarId)) return true;
  return w.keywords.some((k) => mentions(title, k));
}

/** "12 Smith St, Parramatta NSW 2150" is somewhere else; "Room 4" or "Library" is a room at work. */
export function looksLikeAddress(venue: string): boolean {
  return /\d+[a-z]?\s+[a-z' -]+\s(st|street|rd|road|ave|avenue|hwy|highway|pde|parade|dr|drive|pl|place|cres|crescent|lane|ln|way|blvd|boulevard|ct|court|tce|terrace|cct|circuit|cl|close)\b/i.test(venue) || /\b(nsw|vic|qld|act)\b/i.test(venue) || /,[^,]+,/.test(venue);
}

/**
 * A work event with no usable address goes to Work: no venue, a room name, a vague or ambiguous venue.
 * A saved place or a real address elsewhere (an off-site meeting) is kept, and so is a venue Dan chose.
 */
function workDefault(m: ReturnType<typeof matchVenue>, chosenByDan: boolean): ReturnType<typeof matchVenue> {
  const work = workPlace();
  if (!work || chosenByDan || m.place) return m;
  if (m.venue && !m.ambiguous?.length && looksLikeAddress(m.venue)) return m;
  return { venue: m.venue, place: { id: work.id, name: work.name, district: work.district }, confidence: "likely", note: m.venue ? `Work (${m.venue})` : "Work (default for work events)" };
}

// ---------------- Reading the calendar ----------------

const rec = (v: unknown): Record<string, any> | null => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, any>) : null);

function eventPage(value: unknown, depth = 0): { items: unknown[]; incomplete: boolean } | null {
  const node = rec(value);
  if (!node || depth > 5) return null;
  const more = Boolean(node.nextPageToken ?? node.next_page_token);
  for (const key of ["items", "events"]) if (Array.isArray(node[key])) return { items: node[key], incomplete: more };
  for (const child of Object.values(node)) {
    const page = eventPage(child, depth + 1);
    if (page) return { ...page, incomplete: page.incomplete || more };
  }
  return null;
}

function chosenCalendars(all: CalendarInfo[]): CalendarInfo[] {
  const picked = store.get().settings.calendars;
  const work = store.get().settings.work?.calendars ?? [];
  const isWork = (c: CalendarInfo) => work.some((p) => p.accountId === c.accountId && p.calendarId === c.calendarId);
  if (picked) return all.filter((c) => isWork(c) || picked.some((p) => p.accountId === c.accountId && p.calendarId === c.calendarId));
  const dest = getDestination();
  return all.filter((c) => isWork(c) || c.primary || (dest && dest.accountId === c.accountId && dest.calendarId === c.calendarId));
}

const dayBounds = (day: "today" | "tomorrow", at = new Date()) => {
  const start = new Date(at.getFullYear(), at.getMonth(), at.getDate() + (day === "tomorrow" ? 1 : 0));
  const end = new Date(start.getFullYear(), start.getMonth(), start.getDate() + 1);
  return { start, end };
};
const ymd = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

/** Where Dan expects to be on a day, from his calendar (timed events with or without a venue). */
export async function expectedDay(day: "today" | "tomorrow", at = new Date()): Promise<ExpectedDay> {
  const { start, end } = dayBounds(day, at);
  const result: ExpectedDay = { day, date: ymd(start), stops: [], checkedAt: now(), unchecked: [] };
  let calendars: CalendarInfo[] = [];
  try {
    const last = lastDiscovery();
    const discovery = last?.calendars.length ? last : await discoverCalendars();
    calendars = chosenCalendars(discovery.calendars);
    if (discovery.problems.some((p) => !p.accountId)) result.connect = true;
  } catch (e) {
    if (!getSecret("composio")) result.connect = true;
    result.problem = "Google Calendar isn't connected, so DanDroid can't see your plans.";
  }
  if (!calendars.length && !result.problem) result.problem = "No calendar chosen. Connect Google Calendar in Settings → Connected apps.";
  const choices = store.get().venueChoices;
  for (const cal of calendars) {
    try {
      const args = await argsFor(SLUGS.events, {
        cal: { names: ["calendarId", "calendar_id"], value: cal.calendarId },
        min: { names: ["timeMin", "time_min"], value: start.toISOString() },
        max: { names: ["timeMax", "time_max"], value: end.toISOString() },
        single: { names: ["singleEvents", "single_events"], value: true },
        order: { names: ["orderBy", "order_by"], value: "startTime" },
        limit: { names: ["maxResults", "max_results"], value: 100 },
      });
      const page = eventPage(await executeTool(SLUGS.events, args, cal.accountId));
      if (!page) {
        result.unchecked.push(cal.name);
        continue;
      }
      if (page.incomplete) result.unchecked.push(cal.name);
      for (const item of page.items) {
        const ev = rec(item);
        if (!ev || ev.status === "cancelled") continue;
        const attendees = Array.isArray(ev.attendees) ? ev.attendees : [];
        if (attendees.some((a: any) => a?.self === true && a?.responseStatus === "declined")) continue;
        const s = rec(ev.start)?.dateTime;
        if (typeof s !== "string") continue; // all-day events don't say where you'll be at a time
        const t = Date.parse(s);
        if (!Number.isFinite(t) || t < start.getTime() || t >= end.getTime()) continue;
        const key = `${cal.calendarId}:${ev.id ?? s}`;
        const venue = typeof ev.location === "string" ? ev.location : undefined;
        const title = clip(typeof ev.summary === "string" && ev.summary.trim() ? ev.summary.trim() : "Event", 120);
        const work = isWorkEvent(cal, title);
        const matched = matchVenue(venue, choices[key]);
        result.stops.push({
          key,
          start: new Date(t).toISOString(),
          end: typeof rec(ev.end)?.dateTime === "string" ? new Date(Date.parse(rec(ev.end)!.dateTime)).toISOString() : undefined,
          title,
          calendar: cal.name,
          ...(work ? workDefault(matched, Boolean(choices[key])) : matched),
          ...(work ? { work: true } : {}),
        });
      }
    } catch {
      result.unchecked.push(cal.name);
    }
  }
  result.stops.sort((a, b) => a.start.localeCompare(b.start));
  const home = homePlace();
  if (home && result.stops.length) {
    result.stops.unshift({ key: `home:${result.date}`, start: start.toISOString(), end: end.toISOString(), title: home.name, place: { id: home.id, name: home.name, district: home.district }, confidence: "confirmed", note: "Saved starting place", home: true });
  }
  store.update((st) => void (st.cache[day] = result));
  changed();
  return result;
}

export const cachedDay = (day: "today" | "tomorrow") => store.get().cache[day];

// ---------------- One-time location check ----------------

export const metres = (a: { lat: number; lon: number }, b: { lat: number; lon: number }) => {
  const r = 6371000, rad = Math.PI / 180;
  const dLat = (b.lat - a.lat) * rad, dLon = (b.lon - a.lon) * rad;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(dLon / 2) ** 2;
  return 2 * r * Math.asin(Math.sqrt(h));
};

/** Which saved place (with a saved position) a point is at, within 300 m. */
export function placeAt(lat: number, lon: number): Place | undefined {
  let best: { p: Place; d: number } | undefined;
  for (const p of store.get().places) {
    if (p.lat === undefined || p.lon === undefined) continue;
    const d = metres({ lat, lon }, { lat: p.lat, lon: p.lon });
    if (d <= 300 && (!best || d < best.d)) best = { p, d };
  }
  return best?.p;
}
