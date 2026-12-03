import { describeLocationError, getLocation, type LocationResult } from "./location.ts";
import { JourneyError, TOMTOM, call, metres, providerReady, routeAhead } from "./journeys.ts";
import { sleep } from "./util.ts";

/**
 * "Find the nearest florist ahead of me": works out which way Dan is travelling
 * (two quick fixes a few seconds apart, or the route of a journey in progress),
 * asks TomTom Search once, and keeps only places ahead, with the side of the road.
 * Nothing is stored and no coordinates are logged. The last answer is held in
 * memory only, so "take me to the first one" can open navigation.
 */
type Pt = { lat: number; lon: number };
export type Side = "left" | "right" | "ahead" | "behind" | "unknown";
export interface AheadPlace {
  name: string;
  distanceM: number;
  /** How far ahead (along the route when there is one). */
  aheadM: number;
  side: Side;
  how: "route" | "heading" | "nearby" | "behind";
  degreesOff?: number;
  openNow?: boolean;
  openUntil?: string;
  address: string;
  lat: number;
  lon: number;
}
export interface AheadAnswer {
  summary: string;
  heading: string | null;
  moving: boolean;
  speedKmh: number | null;
  results: AheadPlace[];
}

const GAP_MS = () => Number(process.env.MAUSDROID_AHEAD_GAP_MS ?? 8000);
const rad = Math.PI / 180;
const bearing = (a: Pt, b: Pt) => {
  const y = Math.sin((b.lon - a.lon) * rad) * Math.cos(b.lat * rad);
  const x = Math.cos(a.lat * rad) * Math.sin(b.lat * rad) - Math.sin(a.lat * rad) * Math.cos(b.lat * rad) * Math.cos((b.lon - a.lon) * rad);
  return (Math.atan2(y, x) / rad + 360) % 360;
};
const norm180 = (d: number) => ((((d + 180) % 360) + 360) % 360) - 180;
const WORDS = ["north", "north-east", "east", "south-east", "south", "south-west", "west", "north-west"];
export const compassWord = (h: number) => WORDS[Math.round((((h % 360) + 360) % 360) / 45) % 8];
const dist = (m: number) => (m < 1000 ? `${Math.max(50, Math.round(m / 50) * 50)} m` : `${(Math.round(m / 100) / 10).toString()} km`);

/** Side from the angle between the direction of travel and the place. */
function sideOf(rel: number): Side {
  if (rel >= -10 && rel <= 10) return "ahead";
  if (rel < -10 && rel >= -120) return "left";
  if (rel > 10 && rel <= 120) return "right";
  return "behind";
}

/** Local flat map in metres around a point (x east, y north). */
const flat = (o: Pt, p: Pt) => ({ x: (p.lon - o.lon) * rad * Math.cos(o.lat * rad) * 6_371_000, y: (p.lat - o.lat) * rad * 6_371_000 });

/** Where the place sits along the route: metres from the start of `route`, how far off it is, and the side (cross product, so bends are handled). */
function alongRoute(route: Pt[], place: Pt): { along: number; off: number; side: Side } {
  let best = { along: 0, off: Infinity, side: "unknown" as Side };
  let acc = 0;
  for (let i = 0; i < route.length - 1; i++) {
    const a = route[i], b = route[i + 1];
    const ab = flat(a, b), ap = flat(a, place);
    const len2 = ab.x * ab.x + ab.y * ab.y;
    const segLen = Math.sqrt(len2);
    const t = len2 ? Math.min(1, Math.max(0, (ap.x * ab.x + ap.y * ab.y) / len2)) : 0;
    const off = Math.hypot(ap.x - ab.x * t, ap.y - ab.y * t);
    if (off < best.off) {
      const cross = ab.x * ap.y - ab.y * ap.x; // > 0: the place is on the left of the direction of travel
      best = { along: acc + segLen * t, off, side: off < 15 ? "ahead" : cross > 0 ? "left" : "right" };
    }
    acc += segLen;
  }
  return best;
}

const thin = (pts: Pt[], max = 150) => {
  if (pts.length <= max) return pts;
  const out: Pt[] = [];
  for (let i = 0; i < max; i++) out.push(pts[Math.round((i * (pts.length - 1)) / (max - 1))]);
  return out;
};

/** Opening hours from a TomTom result (only when it lists them). */
function openingInfo(poi: any): { openNow?: boolean; openUntil?: string } {
  const ranges = poi?.openingHours?.timeRanges;
  if (!Array.isArray(ranges) || !ranges.length) return {};
  const at = Date.now();
  const toMs = (t: any) => (t && typeof t.date === "string" ? new Date(Number(t.date.slice(0, 4)), Number(t.date.slice(5, 7)) - 1, Number(t.date.slice(8, 10)), Number(t.hour ?? 0), Number(t.minute ?? 0)).getTime() : NaN);
  for (const r of ranges) {
    const s = toMs(r?.startTime), e = toMs(r?.endTime);
    if (s <= at && at < e) {
      const d = new Date(e);
      return { openNow: true, openUntil: `${d.getHours() % 12 || 12}${d.getMinutes() ? `:${String(d.getMinutes()).padStart(2, "0")}` : ""}${d.getHours() < 12 ? "am" : "pm"}` };
    }
  }
  return { openNow: false };
}

interface Motion { pos: Pt; moving: boolean; heading: number | null; speedKmh: number | null }

/** Two fixes about 8 seconds apart: moving when 40+ m apart with accuracy 50 m or better. */
async function motion(requester: string): Promise<Motion | { error: string }> {
  const ok = (r: LocationResult) => typeof r.latitude === "number" && typeof r.longitude === "number" && !r.error;
  const first = await getLocation(requester, 10_000);
  if (!ok(first)) return { error: describeLocationError(first) ?? "The phone couldn't get a location fix right now." };
  const t0 = Date.now();
  await sleep(GAP_MS());
  const second = await getLocation(requester, 3_000);
  const a: Pt = { lat: first.latitude!, lon: first.longitude! };
  if (!ok(second)) return { pos: a, moving: false, heading: null, speedKmh: null };
  const b: Pt = { lat: second.latitude!, lon: second.longitude! };
  const d = metres(a, b);
  const stamp = Date.parse(second.timestamp ?? "") - Date.parse(first.timestamp ?? "");
  const secs = (Number.isFinite(stamp) && stamp >= 1000 && stamp <= 120_000 ? stamp : Date.now() - t0) / 1000;
  const accurate = (r: LocationResult) => typeof r.accuracy_m === "number" && r.accuracy_m <= 50;
  if (d >= 40 && accurate(first) && accurate(second)) return { pos: b, moving: true, heading: bearing(a, b), speedKmh: (d / Math.max(secs, 1)) * 3.6 };
  return { pos: b, moving: false, heading: null, speedKmh: null };
}

let last: { at: number; results: AheadPlace[] } | null = null;

export async function placeAhead(requester: string, input: { query: string; side?: string; within_m?: number; open?: boolean }): Promise<AheadAnswer> {
  const query = String(input.query ?? "").trim().replace(/[\/\\?#;]/g, " ").slice(0, 80);
  if (!query) throw new JourneyError("What should I look for?");
  const want: "left" | "right" | "any" = input.side === "left" || input.side === "right" ? input.side : "any";
  providerReady("tomtom"); // plain message first (no key, switched off, limit used) so no location is taken for nothing
  const m = await motion(requester);
  if ("error" in m) throw new JourneyError(m.error);

  const route = routeAhead(m.pos);
  let heading = m.heading;
  if (route && route.length > 1 && heading === null) {
    const near = route.find((p) => metres(m.pos, p) > 30) ?? route[1];
    heading = bearing(m.pos, near);
  }
  const speed = m.speedKmh;
  const moving = m.moving || (route !== null && route.length > 1 && speed !== null);
  const q = encodeURIComponent(query);

  let raw: any[];
  if (route && route.length > 1) {
    const data = await call("tomtom", `${TOMTOM}/search/2/searchAlongRoute/${q}.json?maxDetourTime=600&limit=10`, {}, { route: { points: thin(route).map((p) => ({ lat: Number(p.lat.toFixed(5)), lon: Number(p.lon.toFixed(5)) })) } });
    raw = Array.isArray(data?.results) ? data.results : [];
  } else {
    const radius = moving && (speed ?? 0) > 50 ? 8000 : 3000;
    const data = await call("tomtom", `${TOMTOM}/search/2/search/${q}.json?lat=${m.pos.lat.toFixed(5)}&lon=${m.pos.lon.toFixed(5)}&radius=${radius}&limit=30&countrySet=AU&openingHours=nextSevenDays`);
    raw = Array.isArray(data?.results) ? data.results : [];
  }

  const limit = typeof input.within_m === "number" && input.within_m > 0 ? input.within_m : want !== "any" ? ((speed ?? 0) > 30 ? 1500 : 500) : Infinity;
  const all: AheadPlace[] = [];
  for (const r of raw) {
    const lat = Number(r?.position?.lat), lon = Number(r?.position?.lon);
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) continue;
    const place: Pt = { lat, lon };
    const poi = r.poi ?? {};
    const base = {
      name: String(poi.name ?? r.address?.freeformAddress ?? query).slice(0, 80),
      address: String(r.address?.freeformAddress ?? "").slice(0, 120),
      lat, lon,
      ...openingInfo(poi),
    };
    const straight = metres(m.pos, place);
    if (route && route.length > 1) {
      const a = alongRoute(route, place);
      all.push({ ...base, distanceM: straight, aheadM: a.along, side: a.side === "unknown" ? "ahead" : a.side, how: "route" });
    } else if (moving && heading !== null) {
      const rel = norm180(bearing(m.pos, place) - heading);
      const forward = straight * Math.cos(rel * rad);
      const lateral = Math.abs(straight * Math.sin(rel * rad));
      const isAhead = Math.abs(rel) <= 75 && forward >= 150;
      all.push({ ...base, distanceM: straight, aheadM: forward, side: isAhead ? sideOf(rel) : "behind", how: isAhead ? "heading" : "behind", degreesOff: Math.round(Math.abs(rel)), ...{ _score: forward + lateral } as any });
    } else {
      all.push({ ...base, distanceM: straight, aheadM: straight, side: "unknown", how: "nearby" });
    }
  }

  const score = (p: AheadPlace) => (p as any)._score ?? (p.how === "route" ? p.aheadM : p.distanceM);
  let pool = all.filter((p) => p.how !== "behind");
  if (input.open === true) pool = pool.filter((p) => p.openNow !== false);
  pool.sort((a, b) => score(a) - score(b));
  const behind = all.filter((p) => p.how === "behind" && !(input.open === true && p.openNow === false)).sort((a, b) => a.distanceM - b.distanceM);

  const dir = heading !== null ? compassWord(heading) : null;
  const done = (summary: string, results: AheadPlace[]): AheadAnswer => {
    const kept = results.slice(0, 3);
    last = { at: Date.now(), results: kept };
    return { summary, heading: dir, moving, speedKmh: speed === null ? null : Math.round(speed), results: kept };
  };
  const where = (p: AheadPlace) => {
    const s = p.side === "left" ? "on your left, " : p.side === "right" ? "on your right, " : "";
    return p.how === "nearby" ? `${dist(p.distanceM)} away` : `${s}${dist(p.aheadM)} ahead`;
  };
  const open = (p: AheadPlace) => (p.openNow ? `, open${p.openUntil ? ` until ${p.openUntil}` : " now"}` : p.openNow === false ? ", closed right now" : "");
  const street = (p: AheadPlace) => {
    const s = p.address.split(",")[0].trim();
    return s ? ` on ${s.replace(/^\d+[a-z]?(-\d+)?\s+/i, "")}` : "";
  };
  const line = (p: AheadPlace) => `${p.name}${street(p)}, ${where(p)}${open(p)}`;
  const head = dir ? `You're heading ${dir}. ` : "";

  if (!moving || heading === null) {
    if (!pool.length) return done(`I couldn't find a ${query} within 3 km.`, []);
    const p = pool[0];
    return done(`You don't seem to be moving, so I can't tell which way is ahead. Closest ${query}: ${line(p)}.`, pool);
  }

  // Side asked for: only places on that side (and ahead) within the "up here" distance.
  if (want !== "any") {
    const onSide = pool.filter((p) => p.side === want && p.aheadM <= limit);
    const km = limit >= 1000 ? `${Math.round(limit / 100) / 10} km` : `${Math.round(limit)} m`;
    if (onSide.length) return done(`${head}Closest ${query} on your ${want}: ${line(onSide[0])}.`, onSide);
    const other = pool.find((p) => (p.side === "left" || p.side === "right") && p.side !== want);
    const beyond = pool.find((p) => p.side === want);
    if (other) return done(`${head}None on the ${want} in the next ${km}; there's one on the ${other.side}: ${line(other)}.`, [other]);
    if (beyond) return done(`${head}None on the ${want} in the next ${km}. The closest on that side is ${line(beyond)}.`, []);
    return done(`${head}I couldn't find a ${query} on the ${want} ahead.`, []);
  }

  const within = pool.filter((p) => p.aheadM <= limit);
  if (!within.length) {
    if (behind.length) {
      const b = behind[0];
      return done(`${head}No ${query} ahead of you. The nearest is behind you, ${dist(b.distanceM)} back: ${b.name}${street(b)}. Want directions there?`, [{ ...b, side: "behind" }, ...behind.slice(1)]);
    }
    return done(`${head}I couldn't find a ${query} ahead of you.`, []);
  }
  // Australia drives on the left: a left-side place within 300 m of the closest right-side one is easier to reach.
  let ordered = within;
  const first = within[0];
  if (first.side === "right") {
    const left = within.find((p) => p.side === "left" && score(p) - score(first) <= 300);
    if (left) ordered = [left, ...within.filter((p) => p !== left)];
  }
  const p = ordered[0];
  const easy = p !== first ? ", no need to cross traffic" : "";
  const off = p.how === "heading" && (p.degreesOff ?? 0) >= 10 ? ` (about ${p.degreesOff} degrees off your line)` : "";
  return done(`${head}Closest ${query} ahead: ${line(p)}${easy}${off}.`, ordered);
}

/** The last answer's places, for place_navigate (memory only, kept 30 minutes). */
export function lastPlaces(): AheadPlace[] {
  return last && Date.now() - last.at < 30 * 60_000 ? last.results : [];
}

export const howText = (p: AheadPlace): string => (p.how === "route" ? "ahead on your route" : p.how === "heading" ? `ahead, about ${p.degreesOff ?? 0} degrees off` : p.how === "behind" ? "behind you" : "nearby");
