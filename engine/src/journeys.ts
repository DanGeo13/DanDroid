import { collection } from "./store.ts";
import { emit } from "./events.ts";
import { clip, now } from "./util.ts";
import { getSecret, hasSecret, setSecret } from "./secrets.ts";
import { notifyUser } from "./notify.ts";
import { feature } from "./features.ts";
import { TASKS } from "./decision/tasks.ts";
import type { Result } from "./decision/decide.ts";
import { decisionPrefs } from "./decision/manager.ts";
import { cachedDay, expectedDay, homePlace, listPlaces, placeAt, type ExpectedStop, type Place } from "./places.ts";
import { getLocation } from "./location.ts";
import { bridgeAvailable } from "./bridge.ts";

/**
 * Journeys (Stage 3): driving with TomTom (live traffic; with and without tolls)
 * and Sydney public transport with Transport for NSW. Each provider has its own
 * key (in DanDroid's encrypted secret store), an on/off switch and a monthly cap.
 * Only route inputs and times are sent. Checks run in short windows before a
 * selected journey, never all day; alerts stop once Dan is on his way.
 */
export const TOMTOM = process.env.MAUSDROID_TOMTOM_API ?? "https://api.tomtom.com";
const TFNSW = process.env.MAUSDROID_TFNSW_API ?? "https://api.transport.nsw.gov.au";
export type Provider = "tomtom" | "tfnsw";
const KEY_NAME: Record<Provider, string> = { tomtom: "journeys:tomtom", tfnsw: "journeys:tfnsw" };
const DEFAULT_CAP: Record<Provider, number> = { tomtom: 1500, tfnsw: 3000 };

interface Coords { lat: number; lon: number }
export interface DriveOption {
  tolls: boolean;
  minutes: number;
  delayMinutes: number;
  km: number;
  /** If you leave now. */
  arrive: string;
  /** Leave by this to arrive on time (including the place's buffer). */
  leaveBy: string;
  lateMinutes: number;
}
/** A traffic incident on (or right next to) a drive route. */
export interface DriveIncident {
  id: string;
  kind: string;
  road: string;
  description: string;
  delayMinutes?: number;
  /** Which route it is on: the toll route, the no-toll route, or both. */
  route: "toll" | "no-toll" | "both";
}
export interface DriveResult {
  key: string;
  title: string;
  start: string;
  destination: string;
  origin: string;
  bufferMinutes: number;
  options: DriveOption[];
  /** Incidents on the route(s) (older saved results don't have this). */
  incidents?: DriveIncident[];
  live: boolean;
  checkedAt: string;
  mapsUrl: string;
  problem?: string;
  /** Dan is already at (or next door to) the destination: no trip, no alert, nothing shown. */
  alreadyThere?: boolean;
}
export interface TransitLeg { mode: string; line?: string; from: string; to: string; depart: string; arrive: string; delayMinutes?: number; realtime: boolean }
export interface TransitOption { depart: string; arrive: string; minutes: number; legs: TransitLeg[]; realtime: boolean; delayMinutes: number; alerts: string[] }
export interface TransitResult { key: string; title: string; start: string; destination: string; origin: string; options: TransitOption[]; checkedAt: string; live: boolean; mapsUrl: string; problem?: string; alreadyThere?: boolean }

interface Settings {
  enabled: Record<Provider, boolean>;
  caps: Record<Provider, number>;
  /** Alerts before a journey (leave soon / leave now). */
  alerts: boolean;
  /** Let the "leave now" alert make a sound (off until Dan turns it on). */
  sound: boolean;
  /** Start from the phone's location when it's fresh (one quick fix before a trip, never tracking). */
  useLocation?: boolean;
}
const store = collection<{ settings: Settings; usage: Record<string, number>; geocodes: Record<string, Coords | null>; acknowledged: string[]; alerted: string[]; incidentsSeen: Record<string, string[]>; drive: Record<string, DriveResult>; transit: Record<string, TransitResult> }>("journeys", {
  settings: { enabled: { tomtom: true, tfnsw: true }, caps: { ...DEFAULT_CAP }, alerts: true, sound: false },
  usage: {},
  geocodes: {},
  acknowledged: [],
  alerted: [],
  incidentsSeen: {},
  drive: {},
  transit: {},
});
store.update((s) => {
  s.settings ??= { enabled: { tomtom: true, tfnsw: true }, caps: { ...DEFAULT_CAP }, alerts: true, sound: false };
  s.usage ??= {};
  s.geocodes ??= {};
  s.acknowledged ??= [];
  s.alerted ??= [];
  s.incidentsSeen ??= {};
  s.drive ??= {};
  s.transit ??= {};
});

export class JourneyError extends Error {}
const changed = () => emit("journeys", {});
const month = () => new Date().toISOString().slice(0, 7);
const used = (p: Provider) => store.get().usage[`${p}:${month()}`] ?? 0;

export function providerStatus() {
  const s = store.get().settings;
  return (["tomtom", "tfnsw"] as Provider[]).map((p) => ({
    provider: p,
    label: p === "tomtom" ? "TomTom (driving)" : "Transport for NSW (public transport)",
    configured: hasSecret(KEY_NAME[p]),
    enabled: s.enabled[p],
    used: used(p),
    cap: s.caps[p],
  }));
}
export const journeySettings = () => ({ ...store.get().settings, providers: providerStatus() });

export async function saveJourneySettings(input: any) {
  for (const p of ["tomtom", "tfnsw"] as Provider[]) {
    const key = input?.keys?.[p];
    if (typeof key === "string") {
      const v = key.trim();
      if (v && !/^[A-Za-z0-9._\-]{8,200}$/.test(v)) throw new JourneyError(`That doesn't look like a ${p === "tomtom" ? "TomTom" : "Transport for NSW"} key.`);
      await setSecret(KEY_NAME[p], v || null);
    }
  }
  store.update((s) => {
    for (const p of ["tomtom", "tfnsw"] as Provider[]) {
      if (typeof input?.enabled?.[p] === "boolean") s.settings.enabled[p] = input.enabled[p];
      const cap = Number(input?.caps?.[p]);
      if (Number.isFinite(cap) && cap >= 10 && cap <= 50000) s.settings.caps[p] = Math.round(cap);
    }
    if (typeof input?.alerts === "boolean") s.settings.alerts = input.alerts;
    if (typeof input?.sound === "boolean") s.settings.sound = input.sound;
    if (typeof input?.useLocation === "boolean") s.settings.useLocation = input.useLocation;
  });
  changed();
  return journeySettings();
}

/** One request to a provider, counted against its monthly cap. The key never leaves this function. */
/** Throws the plain message when a provider can't be used right now (switched off, no key, monthly limit used up). Counts nothing. */
export function providerReady(p: Provider): string {
  const s = store.get().settings;
  if (!s.enabled[p]) throw new JourneyError(`${p === "tomtom" ? "Driving times" : "Public transport"} is switched off.`);
  const key = getSecret(KEY_NAME[p]);
  if (!key) throw new JourneyError(`Add your ${p === "tomtom" ? "TomTom" : "Transport for NSW"} key in Journeys → Connected services.`);
  if (used(p) >= s.caps[p]) throw new JourneyError(`This month's ${p === "tomtom" ? "TomTom" : "Transport for NSW"} limit (${s.caps[p]} checks) is used up. Raise it in Connected services or wait for next month.`);
  return key;
}

export async function call(p: Provider, url: string, headers: Record<string, string> = {}, post?: unknown): Promise<any> {
  const key = providerReady(p);
  store.update((st) => void (st.usage[`${p}:${month()}`] = (st.usage[`${p}:${month()}`] ?? 0) + 1));
  const full = p === "tomtom" ? `${url}${url.includes("?") ? "&" : "?"}key=${encodeURIComponent(key)}` : url;
  const h = p === "tfnsw" ? { ...headers, authorization: `apikey ${key}` } : headers;
  const res = await fetch(full, post === undefined ? { headers: h, signal: AbortSignal.timeout(15000) } : { method: "POST", headers: { ...h, "content-type": "application/json" }, body: JSON.stringify(post), signal: AbortSignal.timeout(15000) }).catch((e) => {
    throw new JourneyError(e?.name === "TimeoutError" ? "The service didn't answer in time." : "The service couldn't be reached.");
  });
  if (res.status === 401 || res.status === 403) throw new JourneyError(`The ${p === "tomtom" ? "TomTom" : "Transport for NSW"} key was refused. Check it in Connected services.`);
  if (res.status === 429) throw new JourneyError("The service says too many requests right now. Try again shortly.");
  if (!res.ok) throw new JourneyError(`The service answered ${res.status}.`);
  return res.json();
}

export async function testKey(p: Provider) {
  try {
    if (p === "tomtom") await call(p, `${TOMTOM}/search/2/geocode/${encodeURIComponent("Sydney NSW")}.json?countrySet=AU&limit=1`);
    else await call(p, `${TFNSW}/v1/tp/stop_finder?outputFormat=rapidJSON&type_sf=any&name_sf=${encodeURIComponent("Central Station")}&coordOutputFormat=EPSG:4326&TfNSWSF=true&version=10.2.1.42`);
    return { ok: true };
  } catch (e) {
    return { ok: false, problem: (e as Error).message };
  }
}

// ---------------- Where from, where to ----------------

async function geocode(text: string): Promise<Coords | null> {
  const k = text.trim().toLowerCase();
  if (!k) return null;
  const cached = store.get().geocodes[k];
  if (cached !== undefined) return cached;
  const data = await call("tomtom", `${TOMTOM}/search/2/geocode/${encodeURIComponent(text.trim())}.json?countrySet=AU&limit=1`);
  const pos = data?.results?.[0]?.position;
  const c = pos && Number.isFinite(pos.lat) && Number.isFinite(pos.lon) ? { lat: pos.lat, lon: pos.lon } : null;
  store.update((s) => {
    s.geocodes[k] = c;
    const keys = Object.keys(s.geocodes);
    if (keys.length > 300) for (const old of keys.slice(0, keys.length - 300)) delete s.geocodes[old];
  });
  return c;
}

async function placeCoords(p: Place): Promise<Coords | null> {
  if (p.lat !== undefined && p.lon !== undefined) return { lat: p.lat, lon: p.lon };
  return p.address ? geocode(p.address) : null;
}

const PHONE_FRESH_MS = 15 * 60_000;
const SAME_SPOT_M = 300;
export const metres = (a: Coords, b: Coords) => {
  const r = Math.PI / 180;
  const x = (b.lon - a.lon) * r * Math.cos(((a.lat + b.lat) / 2) * r);
  const y = (b.lat - a.lat) * r;
  return Math.sqrt(x * x + y * y) * 6_371_000;
};

/** The event just before this one, if Dan will still be there (it ends at most 2 hours before). */
export function previousStop(stop: ExpectedStop, day: ExpectedStop[]): ExpectedStop | undefined {
  const start = Date.parse(stop.start);
  const prev = day.filter((s) => !s.home && s.key !== stop.key && Date.parse(s.start) < start && (s.place || s.venue)).pop();
  if (!prev) return undefined;
  return start - Date.parse(prev.end ?? prev.start) <= 2 * 3600_000 ? prev : undefined;
}

/** Already at the destination because the previous event is at the same saved place (no network needed). */
export function samePlaceAsBefore(stop: ExpectedStop, day: ExpectedStop[]): boolean {
  const prev = previousStop(stop, day);
  return Boolean(prev?.place && stop.place && prev.place.id === stop.place.id);
}

/**
 * Where a trip starts: the phone's location when it's fresh (within 15 minutes, for a trip in the next 3 hours),
 * otherwise the previous event's place (if it ends within 2 hours), otherwise Home.
 */
async function startPoint(stop: ExpectedStop, day: ExpectedStop[]): Promise<{ from: Coords | null; label: string; placeId?: string }> {
  const s = store.get().settings;
  if (s.useLocation !== false && bridgeAvailable() && Date.parse(stop.start) - Date.now() <= 3 * 3600_000) {
    const r = await getLocation("Journeys: where your trip starts", PHONE_FRESH_MS).catch(() => null);
    if (r && typeof r.latitude === "number" && typeof r.longitude === "number" && !r.stale && (r.age_s ?? 0) * 1000 <= PHONE_FRESH_MS) {
      const at = placeAt(r.latitude, r.longitude);
      return { from: { lat: r.latitude, lon: r.longitude }, label: at ? `${at.name} (where you are)` : "Where you are now", placeId: at?.id };
    }
  }
  const prev = previousStop(stop, day);
  if (prev) {
    const place = prev.place ? listPlaces().find((p) => p.id === prev.place!.id) : undefined;
    const label = `${place?.name ?? prev.venue} (after ${prev.title})`;
    if (place && stop.place?.id === place.id) return { from: null, label, placeId: place.id };
    const from = place ? await placeCoords(place) : prev.venue ? await geocode(prev.venue) : null;
    if (from) return { from, label, placeId: place?.id };
  }
  const home = homePlace();
  if (!home) throw new JourneyError("Save your Home in Places (with its address, or tap I'm here) so DanDroid knows where you start.");
  const from = await placeCoords(home);
  if (!from) throw new JourneyError("Home has no address or saved position yet. Add one in Places.");
  return { from, label: `${home.name} (saved)`, placeId: home.id };
}

type Ends = { here: false; from: Coords; fromLabel: string; to: Coords; toLabel: string; buffer: number } | { here: true; toLabel: string; fromLabel: string; buffer: number };

async function ends(stop: ExpectedStop): Promise<Ends> {
  const place = stop.place ? listPlaces().find((p) => p.id === stop.place!.id) : undefined;
  const toLabel = place?.name ?? stop.venue ?? stop.title;
  const buffer = place?.bufferMinutes ?? 10;
  const start = await startPoint(stop, await today());
  if (place && start.placeId === place.id) return { here: true, toLabel, fromLabel: start.label, buffer };
  const to = place ? await placeCoords(place) : stop.venue ? await geocode(stop.venue) : null;
  if (!to) throw new JourneyError(stop.venue || place ? `DanDroid couldn't find "${place?.address ?? stop.venue ?? place?.name}" on the map. Add an address in Places.` : "This plan has no venue. Choose one in Places.");
  if (!start.from || metres(start.from, to) < SAME_SPOT_M) return { here: true, toLabel, fromLabel: start.label, buffer };
  return { here: false, from: start.from, fromLabel: start.label, to, toLabel, buffer };
}

const mapsLink = (from: Coords, to: Coords, mode: "driving" | "transit") => `https://www.google.com/maps/dir/?api=1&origin=${from.lat},${from.lon}&destination=${to.lat},${to.lon}&travelmode=${mode}`;
const mins = (s: number) => Math.round(s / 60);

async function today(): Promise<ExpectedStop[]> {
  const day = cachedDay("today") && Date.now() - Date.parse(cachedDay("today")!.checkedAt) < 15 * 60_000 ? cachedDay("today")! : await expectedDay("today");
  return day.stops;
}

async function upcoming(key?: string): Promise<ExpectedStop[]> {
  return (await today()).filter((s) => !s.home && (key ? s.key === key : Date.parse(s.start) > Date.now() - 15 * 60_000));
}

// ---------------- Traffic incidents ----------------

const INCIDENT_KINDS: Record<number, string> = { 1: "crash", 2: "fog", 3: "hazard", 4: "heavy rain", 5: "ice", 6: "traffic jam", 7: "lane closed", 8: "road closed", 9: "roadworks", 10: "strong wind", 11: "flooding", 14: "broken-down vehicle" };
const NEAR_ROUTE_M = 150;
const MIN_JAM_SECONDS = 5 * 60;
/** Biggest box we'll ask TomTom about (about 100 km across). */
const MAX_BOX_DEGREES = 1;

type Pt = { lat: number; lon: number };
const boxOf = (pts: Pt[]) => {
  const lats = pts.map((p) => p.lat), lons = pts.map((p) => p.lon);
  const m = 0.003; // about 300 m of margin
  return { minLat: Math.min(...lats) - m, maxLat: Math.max(...lats) + m, minLon: Math.min(...lons) - m, maxLon: Math.max(...lons) + m };
};
const routePoints = (data: any): Pt[] =>
  (Array.isArray(data?.routes?.[0]?.legs) ? data.routes[0].legs : [])
    .flatMap((l: any) => (Array.isArray(l?.points) ? l.points : []))
    .map((p: any) => ({ lat: Number(p?.latitude), lon: Number(p?.longitude) }))
    .filter((p: Pt) => Number.isFinite(p.lat) && Number.isFinite(p.lon));
const nearRoute = (pts: Pt[], route: Pt[]) => pts.some((p) => route.some((r) => Math.abs(r.lat - p.lat) < 0.003 && Math.abs(r.lon - p.lon) < 0.004 && metres(r, p) <= NEAR_ROUTE_M));

/** Ask TomTom for incidents in the box around the route(s); keep the meaningful ones that touch a route. One counted call. */
async function incidentsFor(routes: { tolls: boolean; points: Pt[] }[]): Promise<DriveIncident[]> {
  const all = routes.flatMap((r) => r.points);
  if (!all.length) return [];
  const b = boxOf(all);
  if (b.maxLat - b.minLat > MAX_BOX_DEGREES || b.maxLon - b.minLon > MAX_BOX_DEGREES) return [];
  const fields = "{incidents{type,geometry{type,coordinates},properties{id,iconCategory,magnitudeOfDelay,events{description,iconCategory},from,to,roadNumbers,delay}}}";
  const url = `${TOMTOM}/traffic/services/5/incidentDetails?bbox=${b.minLon.toFixed(5)},${b.minLat.toFixed(5)},${b.maxLon.toFixed(5)},${b.maxLat.toFixed(5)}&fields=${encodeURIComponent(fields)}&language=en-GB&timeValidityFilter=present`;
  const data = await call("tomtom", url);
  const out: DriveIncident[] = [];
  for (const inc of (Array.isArray(data?.incidents) ? data.incidents : []).slice(0, 500)) {
    const p = inc?.properties ?? {};
    const cat = Number(p.iconCategory ?? p.events?.[0]?.iconCategory);
    const kind = INCIDENT_KINDS[cat];
    if (!kind) continue;
    const delaySec = Number.isFinite(Number(p.delay)) && p.delay !== null ? Number(p.delay) : undefined;
    if (cat === 6 && !(delaySec !== undefined && delaySec >= MIN_JAM_SECONDS)) continue;
    const g = inc?.geometry;
    const raw: any[] = g?.type === "Point" ? [g.coordinates] : Array.isArray(g?.coordinates) ? g.coordinates.flat(g?.type === "MultiLineString" ? 1 : 0) : [];
    const pts: Pt[] = raw.filter((c) => Array.isArray(c) && Number.isFinite(c[0]) && Number.isFinite(c[1])).map((c) => ({ lon: c[0], lat: c[1] }));
    if (!pts.length) continue;
    const onToll = nearRoute(pts, routes.find((r) => r.tolls)?.points ?? []);
    const onNoToll = nearRoute(pts, routes.find((r) => !r.tolls)?.points ?? []);
    if (!onToll && !onNoToll) continue;
    const road = clip(String(p.from ?? (Array.isArray(p.roadNumbers) ? p.roadNumbers[0] : "") ?? ""), 80);
    const description = clip(String(p.events?.[0]?.description ?? kind), 120);
    out.push({
      id: String(p.id ?? `${kind}|${road}|${pts[0].lat.toFixed(3)},${pts[0].lon.toFixed(3)}`),
      kind, road, description,
      delayMinutes: delaySec !== undefined && delaySec >= 60 ? mins(delaySec) : undefined,
      route: onToll && onNoToll ? "both" : onToll ? "toll" : "no-toll",
    });
  }
  const seen = new Set<string>();
  return out.filter((i) => (seen.has(i.id) ? false : (seen.add(i.id), true))).slice(0, 8);
}

/** "crash on the M4 near Parramatta, about 10 min delay" */
export function incidentText(i: DriveIncident): string {
  return `${i.kind}${i.road ? ` on ${i.road}` : ""}${i.delayMinutes ? `, about ${i.delayMinutes} min delay` : ""}`;
}

// ---------------- Driving ----------------

export async function drive(key: string, force = false): Promise<DriveResult> {
  const cached = store.get().drive[key];
  if (cached && !force && Date.now() - Date.parse(cached.checkedAt) < 5 * 60_000) return cached;
  const [stop] = await upcoming(key);
  if (!stop) throw new JourneyError("That plan isn't in today's calendar any more.");
  const e = await ends(stop);
  if (e.here) return remember("drive", { key, title: stop.title, start: stop.start, destination: e.toLabel, origin: e.fromLabel, bufferMinutes: e.buffer, options: [], live: false, checkedAt: now(), mapsUrl: "", alreadyThere: true });
  const start = Date.parse(stop.start);
  const route = async (tolls: boolean): Promise<{ option: DriveOption; points: Pt[] }> => {
    const q = `traffic=true&travelMode=car&departAt=now&routeType=fastest${tolls ? "" : "&avoid=tollRoads"}`;
    const data = await call("tomtom", `${TOMTOM}/routing/1/calculateRoute/${e.from.lat},${e.from.lon}:${e.to.lat},${e.to.lon}/json?${q}`);
    const sum = data?.routes?.[0]?.summary;
    if (!sum || !Number.isFinite(sum.travelTimeInSeconds)) throw new JourneyError("TomTom didn't return a route.");
    const travel = sum.travelTimeInSeconds * 1000;
    const total = travel + e.buffer * 60_000;
    const arriveMs = Date.now() + total;
    const option: DriveOption = {
      tolls,
      minutes: mins(sum.travelTimeInSeconds),
      delayMinutes: mins(sum.trafficDelayInSeconds ?? 0),
      km: Math.round((sum.lengthInMeters ?? 0) / 100) / 10,
      arrive: new Date(arriveMs).toISOString(),
      leaveBy: new Date(start - total).toISOString(),
      lateMinutes: Math.max(0, Math.round((arriveMs - start) / 60_000)),
    };
    return { option, points: routePoints(data) };
  };
  const result: DriveResult = { key, title: stop.title, start: stop.start, destination: e.toLabel, origin: e.fromLabel, bufferMinutes: e.buffer, options: [], live: true, checkedAt: now(), mapsUrl: mapsLink(e.from, e.to, "driving") };
  const withTolls = await route(true);
  result.options.push(withTolls.option);
  const noToll = await route(false).catch(() => null);
  const routes = [{ tolls: true, points: withTolls.points }];
  // Only show the no-toll route when it really is a different trip.
  if (noToll && (noToll.option.minutes !== withTolls.option.minutes || noToll.option.km !== withTolls.option.km)) {
    result.options.push(noToll.option);
    routes.push({ tolls: false, points: noToll.points });
  }
  // Kept in memory only (never saved): the fastest route's points, for "what's ahead on my route".
  const fastest = routes.reduce((a, b) => ((result.options[routes.indexOf(b)]?.minutes ?? 1e9) < (result.options[routes.indexOf(a)]?.minutes ?? 1e9) ? b : a));
  if (fastest.points.length) routeMemory.set(key, fastest.points);
  // One incidents check per drive check; if it fails (or the monthly limit is reached) the drive still works.
  result.incidents = await incidentsFor(routes).catch(() => []);
  if (routes.length === 1) result.incidents = result.incidents.map((i) => ({ ...i, route: "both" }));
  store.update((s) => {
    s.drive[key] = result;
    for (const k of Object.keys(s.drive)) if (Date.parse(s.drive[k].start) < Date.now() - 6 * 3600_000) delete s.drive[k];
  });
  changed();
  return result;
}

const routeMemory = new Map<string, Pt[]>();

/**
 * The rest of the route Dan is driving, if a journey is in progress ("on my way", or now is between its
 * leave-by time and a bit after its start) and he is on it (within 400 m of a route point). Memory only.
 */
export function routeAhead(pos: Pt): Pt[] | null {
  const st = store.get();
  const at = Date.now();
  for (const [key, r] of Object.entries(st.drive)) {
    const pts = routeMemory.get(key);
    if (!pts?.length || !r.options.length) continue;
    const leave = Math.min(...r.options.map((o) => Date.parse(o.leaveBy)));
    const start = Date.parse(r.start);
    const inProgress = (st.acknowledged.includes(key) && at <= start + 3600_000) || (at >= leave && at <= start + 3600_000);
    if (!inProgress) continue;
    let best = 0, bestD = Infinity;
    pts.forEach((p, i) => {
      if (Math.abs(p.lat - pos.lat) > 0.01 || Math.abs(p.lon - pos.lon) > 0.01) return;
      const d = metres(pos, p);
      if (d < bestD) (bestD = d), (best = i);
    });
    if (bestD <= 400) return pts.slice(best);
  }
  return null;
}

function remember<K extends "drive" | "transit">(kind: K, r: K extends "drive" ? DriveResult : TransitResult) {
  store.update((s) => void ((s[kind] as Record<string, unknown>)[r.key] = r));
  changed();
  return r;
}

// ---------------- Public transport ----------------

const ymd = (d: Date) => `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, "0")}${String(d.getDate()).padStart(2, "0")}`;
const hhmm = (d: Date) => `${String(d.getHours()).padStart(2, "0")}${String(d.getMinutes()).padStart(2, "0")}`;

export async function transit(key: string, force = false): Promise<TransitResult> {
  const cached = store.get().transit[key];
  if (cached && !force && Date.now() - Date.parse(cached.checkedAt) < 3 * 60_000) return cached;
  const [stop] = await upcoming(key);
  if (!stop) throw new JourneyError("That plan isn't in today's calendar any more.");
  const e = await ends(stop);
  if (e.here) return remember("transit", { key, title: stop.title, start: stop.start, destination: e.toLabel, origin: e.fromLabel, options: [], checkedAt: now(), live: false, mapsUrl: "", alreadyThere: true });
  const arriveBy = new Date(Date.parse(stop.start) - e.buffer * 60_000);
  const q = new URLSearchParams({
    outputFormat: "rapidJSON", coordOutputFormat: "EPSG:4326", depArrMacro: "arr", itdDate: ymd(arriveBy), itdTime: hhmm(arriveBy),
    type_origin: "coord", name_origin: `${e.from.lon}:${e.from.lat}:EPSG:4326`, type_destination: "coord", name_destination: `${e.to.lon}:${e.to.lat}:EPSG:4326`,
    calcNumberOfTrips: "3", TfNSWTR: "true", version: "10.2.1.42",
  });
  const data = await call("tfnsw", `${TFNSW}/v1/tp/trip?${q}`);
  const t = (leg: any, side: "origin" | "destination", which: "Planned" | "Estimated") => leg?.[side]?.[side === "origin" ? `departureTime${which}` : `arrivalTime${which}`];
  const options: TransitOption[] = (Array.isArray(data?.journeys) ? data.journeys : []).slice(0, 3).map((j: any) => {
    const legs: TransitLeg[] = (Array.isArray(j.legs) ? j.legs : []).map((l: any) => {
      const planned = t(l, "origin", "Planned");
      const est = t(l, "origin", "Estimated");
      const realtime = Boolean(l.isRealtimeControlled && est);
      return {
        mode: String(l.transportation?.product?.name ?? (l.transportation?.product?.class === 100 ? "Walk" : "Service")),
        line: l.transportation?.disassembledName ? clip(String(l.transportation.disassembledName), 20) : undefined,
        from: clip(String(l.origin?.disassembledName ?? l.origin?.name ?? ""), 80),
        to: clip(String(l.destination?.disassembledName ?? l.destination?.name ?? ""), 80),
        depart: new Date(est ?? planned).toISOString(),
        arrive: new Date(t(l, "destination", "Estimated") ?? t(l, "destination", "Planned")).toISOString(),
        delayMinutes: realtime && planned ? Math.round((Date.parse(est) - Date.parse(planned)) / 60_000) : undefined,
        realtime,
      };
    }).filter((l: TransitLeg) => Number.isFinite(Date.parse(l.depart)) && Number.isFinite(Date.parse(l.arrive)));
    const alerts = (Array.isArray(j.legs) ? j.legs : []).flatMap((l: any) => (Array.isArray(l.infos) ? l.infos : []).map((i: any) => clip(String(i.subtitle ?? i.title ?? ""), 160))).filter(Boolean);
    const first = legs[0], last = legs[legs.length - 1];
    return first && last ? {
      depart: first.depart, arrive: last.arrive,
      minutes: Math.round((Date.parse(last.arrive) - Date.parse(first.depart)) / 60_000),
      legs, realtime: legs.some((l) => l.realtime), delayMinutes: Math.max(0, ...legs.map((l) => l.delayMinutes ?? 0)),
      alerts: [...new Set<string>(alerts)].slice(0, 3),
    } : null;
  }).filter(Boolean) as TransitOption[];
  const result: TransitResult = { key, title: stop.title, start: stop.start, destination: e.toLabel, origin: e.fromLabel, options, checkedAt: now(), live: options.some((o) => o.realtime), mapsUrl: mapsLink(e.from, e.to, "transit"), problem: options.length ? undefined : "No public transport journeys found for this time." };
  store.update((s) => {
    s.transit[key] = result;
    for (const k of Object.keys(s.transit)) if (Date.parse(s.transit[k].start) < Date.now() - 6 * 3600_000) delete s.transit[k];
  });
  changed();
  return result;
}

// ---------------- The list, acknowledgement and alerts ----------------

export async function journeyList() {
  const day = await today().catch(() => [] as ExpectedStop[]);
  const s = store.get();
  // Nothing to show when Dan is already there (same place as the event before, or the last check found him there).
  const thereNow = (k: string) => Boolean(s.drive[k]?.alreadyThere && Date.now() - Date.parse(s.drive[k].checkedAt) < 15 * 60_000);
  const stops = day.filter((x) => !x.home && Date.parse(x.start) > Date.now() - 15 * 60_000 && !samePlaceAsBefore(x, day) && !thereNow(x.key));
  return {
    providers: providerStatus(),
    settings: s.settings,
    journeys: stops.map((x) => ({
      key: x.key, title: x.title, start: x.start, place: x.place?.name ?? x.venue, confidence: x.confidence, hasVenue: Boolean(x.place || x.venue),
      onMyWay: s.acknowledged.includes(x.key),
      drive: s.drive[x.key] ?? null,
      transit: s.transit[x.key] ? { checkedAt: s.transit[x.key].checkedAt, best: s.transit[x.key].options[0] ?? null } : null,
    })),
  };
}

export function onMyWay(key: string) {
  store.update((s) => {
    if (!s.acknowledged.includes(key)) s.acknowledged.push(key);
    if (s.acknowledged.length > 200) s.acknowledged.splice(0, s.acknowledged.length - 200);
  });
  changed();
}

/** A ready-to-send message for running late (Dan picks who and presses send). */
export function lateMessage(r: DriveResult) {
  const best = r.options.reduce((a, b) => (b.lateMinutes < a.lateMinutes ? b : a), r.options[0]);
  const late = best?.lateMinutes ?? 0;
  return late > 0 ? `Sorry, I'm running about ${late} minutes late for ${r.title}. I'll be there as soon as I can.` : `I'm on my way to ${r.title} and should be there on time.`;
}

const hm = (iso: string) => {
  const d = new Date(iso);
  return `${d.getHours() % 12 || 12}:${String(d.getMinutes()).padStart(2, "0")} ${d.getHours() < 12 ? "am" : "pm"}`;
};

/**
 * One check: for today's next journeys with a venue, recheck driving in the hour
 * before the leave-by time and alert at most twice per journey (leave soon, then
 * leave now / late). Stops after "I'm on my way", the start time or a cancellation.
 */
export async function checkDepartures(at = Date.now()) {
  const s = store.get().settings;
  if (!s.alerts || !s.enabled.tomtom || !hasSecret(KEY_NAME.tomtom)) return [];
  const sent: string[] = [];
  const day = await today().catch(() => [] as ExpectedStop[]);
  const next = day.filter((x) => !x.home && Date.parse(x.start) > at - 15 * 60_000 && !samePlaceAsBefore(x, day));
  for (const stop of next.slice(0, 3)) {
    const st = store.get();
    if (st.acknowledged.includes(stop.key) || Date.parse(stop.start) <= at || !(stop.place || stop.venue)) continue;
    const last = st.drive[stop.key];
    const estLeave = last?.options.length ? Math.min(...last.options.map((o) => Date.parse(o.leaveBy))) : Date.parse(stop.start) - 90 * 60_000;
    if (estLeave - at > 60 * 60_000) continue; // not in the window yet
    const r = await drive(stop.key, !last || at - Date.parse(last.checkedAt) > 10 * 60_000).catch(() => null);
    if (!r || r.alreadyThere || !r.options.length) continue;
    const best = r.options.reduce((a, b) => (Date.parse(b.leaveBy) > Date.parse(a.leaveBy) ? b : a), r.options[0]);
    const leaveBy = Date.parse(best.leaveBy);
    const stage = best.lateMinutes > 0 || leaveBy <= at + 2 * 60_000 ? "now" : leaveBy - at <= 15 * 60_000 ? "soon" : null;
    if (!stage) continue;
    const id = `${stop.key}|${stage}`;
    const onChosen = (r.incidents ?? []).filter((i) => i.route === "both" || i.route === (best.tolls ? "toll" : "no-toll"));
    const fresh = onChosen.filter((i) => !(st.incidentsSeen[stop.key] ?? []).includes(i.id));
    const markSeen = () => store.update((x) => {
      x.incidentsSeen[stop.key] = [...new Set([...(x.incidentsSeen[stop.key] ?? []), ...onChosen.map((i) => i.id)])].slice(-30);
      const keys = Object.keys(x.incidentsSeen);
      if (keys.length > 50) for (const old of keys.slice(0, keys.length - 50)) delete x.incidentsSeen[old];
    });
    if (st.alerted.includes(id)) {
      // A leave alert already went out: at most ONE extra alert, for a new incident that adds 10+ minutes.
      const extra = `${stop.key}|traffic`;
      if (!fresh.length || st.alerted.includes(extra)) continue;
      markSeen();
      const pick = await incidentWorthAlert(fresh, { title: r.title, minutes: best.minutes, lateMinutes: best.lateMinutes, minutesToStart: Math.round((Date.parse(r.start) - at) / 60_000) });
      if (!pick) continue;
      const big = pick.incident;
      store.update((x) => void x.alerted.push(extra));
      const advisory = pick.by === "model" && decisionPrefs().mode === "advisory";
      await notifyUser({
        title: pick.by === "rule" ? `New: ${incidentText(big)}, leave now` : `Heads-up: ${incidentText(big)} on your way to ${r.title}`,
        body: `${big.description}. ${r.title} at ${hm(r.start)}, ${r.destination}.${pick.by === "model" ? " (The on-phone Decision model thinks this matters for your trip.)" : ""}`,
        type: "journey",
        source: "Journeys",
        eventId: `journey:${extra}`,
        link: `journey:${stop.key}`,
        until: r.start,
        priority: pick.by === "rule" ? (s.sound ? "high" : "normal") : advisory ? "low" : "normal",
      }).catch(() => {});
      sent.push(extra);
      continue;
    }
    store.update((x) => {
      x.alerted.push(id);
      if (x.alerted.length > 300) x.alerted.splice(0, x.alerted.length - 300);
    });
    markSeen();
    const traffic = fresh.length ? `: ${incidentText(fresh[0])}` : "";
    const title = (stage === "now"
      ? best.lateMinutes > 0 ? `Leave now: you'd arrive about ${best.lateMinutes} minutes late to ${r.title}` : `Leave now for ${r.title}`
      : `Leave by ${hm(best.leaveBy)} for ${r.title}`) + traffic;
    await notifyUser({
      title,
      body: `${best.minutes} min drive${best.tolls ? "" : " avoiding tolls"} with traffic, plus ${r.bufferMinutes} min to park and walk. ${r.destination}, ${hm(r.start)}.${fresh.length > 1 ? ` Also: ${fresh.slice(1, 3).map(incidentText).join("; ")}.` : ""}`,
      type: "journey",
      source: "Journeys",
      eventId: `journey:${id}`,
      link: `journey:${stop.key}`,
      until: r.start,
      priority: stage === "now" && s.sound ? "high" : "normal",
    }).catch(() => {});
    sent.push(id);
  }
  return sent;
}

// ---------------- Decision Intelligence: smaller incidents that still matter (switch decisions.travel) ----------------

type TravelDecider = (state: Record<string, unknown>) => Promise<Pick<Result, "key" | "fallback">>;
let travelDecider: TravelDecider = async (state) => {
  const { decide } = await import("./decision/manager.ts");
  // Incident and trip facts as data; the options are the fixed travel-alert ones in tasks.ts.
  return decide(TASKS["travel-alert"](state), { source: "journeys", urgent: true });
};
let travelBudgetMs = 20_000;
/** Tests replace the decision model and the time limit. */
export const setTravelDeciderForTests = (f: TravelDecider, ms = 20_000) => void ((travelDecider = f), (travelBudgetMs = ms));

/**
 * Which new incident (if any) gets the one extra alert. Plain code first: one adding 10+ minutes always does (as
 * before). With the switch on, the Decision model is asked about the smaller or unknown-delay ones (at most 3);
 * no answer, unsure or slow = no alert, as before.
 */
export async function incidentWorthAlert(fresh: DriveIncident[], trip: { title: string; minutes: number; lateMinutes: number; minutesToStart: number }): Promise<{ incident: DriveIncident; by: "rule" | "model" } | null> {
  const big = fresh.filter((i) => (i.delayMinutes ?? 0) >= 10).sort((a, b) => (b.delayMinutes ?? 0) - (a.delayMinutes ?? 0))[0];
  if (big) return { incident: big, by: "rule" };
  if (!fresh.length || !feature("decisions.travel") || decisionPrefs().mode === "disabled") return null;
  const ask = (async () => {
    for (const i of fresh.slice(0, 3)) {
      const state = {
        incident: i.kind,
        road: i.road.slice(0, 80),
        description: i.description.slice(0, 160),
        delay: i.delayMinutes === undefined ? "unknown" : `${i.delayMinutes} min`,
        trip: { driveMinutes: trip.minutes, minutesUntilStart: trip.minutesToStart, lateMinutes: trip.lateMinutes },
      };
      try {
        const r = await travelDecider(state);
        if (!r.fallback && r.key === "alert") return { incident: i, by: "model" as const };
      } catch {
        /* no answer: next one */
      }
    }
    return null;
  })();
  let timer: NodeJS.Timeout | undefined;
  const out = await Promise.race([ask, new Promise<null>((res) => (timer = setTimeout(() => res(null), travelBudgetMs)))]);
  clearTimeout(timer);
  return out;
}

let timer: NodeJS.Timeout | null = null;
/** Every 5 minutes; does nothing unless a journey is within its check window. */
export function startJourneys() {
  if (timer) return;
  timer = setInterval(() => void checkDepartures().catch(() => {}), 5 * 60_000);
  timer.unref?.();
}
