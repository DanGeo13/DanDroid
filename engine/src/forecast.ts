import { nodeFetch } from "./net-fetch.ts";
import { homePlace, listPlaces } from "./places.ts";
import { localParts } from "./time.ts";
import { clip } from "./util.ts";

/**
 * Weather forecasts from Open-Meteo (free, no key, non-commercial use, with attribution).
 * Where: a place name (a saved place first, then Open-Meteo's place search), or the saved home place.
 * The phone's location is never read here: that needs the person's OK (device_location).
 */
const API = process.env.MAUSDROID_OPEN_METEO ?? "https://api.open-meteo.com";
const GEO = process.env.MAUSDROID_OPEN_METEO_GEO ?? "https://geocoding-api.open-meteo.com";

/** WMO weather codes, in words. */
const CODES: [number[], string][] = [
  [[0], "clear"], [[1], "mostly clear"], [[2], "partly cloudy"], [[3], "cloudy"], [[45, 48], "fog"],
  [[51, 53, 55, 56, 57], "drizzle"], [[61, 63, 66, 80], "showers"], [[65, 67, 81, 82], "heavy rain"],
  [[71, 73, 75, 77, 85, 86], "snow"], [[95], "thunderstorms"], [[96, 99], "thunderstorms with hail"],
];
export const describeCode = (code: number) => CODES.find(([c]) => c.includes(code))?.[1] ?? "mixed weather";

async function getJson(url: string): Promise<any> {
  const res = await nodeFetch(url, { signal: AbortSignal.timeout(12_000) });
  if (!res.ok) throw Object.assign(new Error(`the weather service answered ${res.status}`), { status: res.status });
  return res.json();
}

export interface Where { name: string; lat: number; lon: number }

/** Finds where to forecast for: a saved place by name, then a place search (Australia first), else home. */
export async function resolvePlace(place?: string): Promise<Where> {
  const q = String(place ?? "").trim();
  if (!q || /^(home|here|my place|my house)$/i.test(q)) {
    const h = homePlace();
    if (h?.lat !== undefined && h?.lon !== undefined) return { name: h.name, lat: h.lat, lon: h.lon };
    throw new Error("Which suburb or town? (Home has no saved position yet: save it in Places.)");
  }
  const saved = listPlaces().find((p) => p.lat !== undefined && p.lon !== undefined && [p.name, ...p.aliases].some((n) => n.toLowerCase() === q.toLowerCase()));
  if (saved) return { name: saved.name, lat: saved.lat!, lon: saved.lon! };
  const data = await getJson(`${GEO}/v1/search?name=${encodeURIComponent(clip(q, 80))}&count=5&language=en&format=json`);
  const list: any[] = Array.isArray(data?.results) ? data.results : [];
  const hit = list.find((r) => r.country_code === "AU") ?? list[0];
  if (!hit || !Number.isFinite(hit.latitude) || !Number.isFinite(hit.longitude)) throw new Error(`Couldn't find a place called "${q}".`);
  return { name: [hit.name, hit.admin1].filter(Boolean).join(", "), lat: hit.latitude, lon: hit.longitude };
}

/** The day asked for as YYYY-MM-DD in the phone's time zone: today, tomorrow, a weekday name, or a date (up to 7 days ahead). */
export function dayFor(day: string | undefined, at = new Date()): string {
  const d = String(day ?? "today").trim().toLowerCase();
  const add = (n: number) => localParts(new Date(at.getTime() + n * 86_400_000)).ymd;
  if (!d || d === "today") return add(0);
  if (d === "tomorrow") return add(1);
  if (/^\d{4}-\d{2}-\d{2}$/.test(d)) return d;
  const names = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];
  const want = names.findIndex((n) => n.startsWith(d.slice(0, 3)));
  if (want >= 0) return add(((want - localParts(at).wd + 7) % 7) || 0);
  throw new Error('day must be today, tomorrow, a weekday or a date (YYYY-MM-DD)');
}

export interface DayForecast { date: string; min: number; max: number; rainChance: number | null; rainMm: number | null; windKmh: number | null; uv: number | null; code: number | null }
/** Today and the next 7 days in one place. Days that came back without temperatures are left out. */
export async function forecastDays(place?: string): Promise<{ place: string; days: DayForecast[] }> {
  const where = await resolvePlace(place);
  const url = `${API}/v1/forecast?latitude=${where.lat}&longitude=${where.lon}&daily=weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max,precipitation_sum,wind_speed_10m_max,uv_index_max&timezone=auto&forecast_days=8`;
  const d = (await getJson(url))?.daily;
  const days = (Array.isArray(d?.time) ? (d.time as string[]) : []).flatMap((date, i): DayForecast[] => {
    const n = (k: string) => (Number.isFinite(d?.[k]?.[i]) ? Number(d[k][i]) : null);
    const max = n("temperature_2m_max"), min = n("temperature_2m_min");
    return max === null || min === null ? [] : [{ date, min, max, rainChance: n("precipitation_probability_max"), rainMm: n("precipitation_sum"), windKmh: n("wind_speed_10m_max"), uv: n("uv_index_max"), code: n("weather_code") }];
  });
  if (!days.length) throw new Error("The forecast came back without temperatures.");
  return { place: where.name, days };
}

/** One day's forecast in a sentence, with the numbers. */
export async function forecast(input: { place?: string; day?: string }, at = new Date()) {
  const ymd = dayFor(input.day, at);
  const { place, days } = await forecastDays(input.place);
  const d = days.find((x) => x.date === ymd);
  if (!d) throw new Error(`No forecast for ${ymd} (forecasts go up to 7 days ahead).`);
  const { min, max, rainChance: rain, rainMm: mm, windKmh: wind, uv, code } = d;
  const when = ymd === localParts(at).ymd ? "Today" : ymd === localParts(new Date(at.getTime() + 86_400_000)).ymd ? "Tomorrow" : ymd;
  const parts = [`${when} in ${place}: ${code === null ? "" : `${describeCode(code)}, `}${Math.round(min)} to ${Math.round(max)}°C`];
  if (rain !== null) parts.push(`${Math.round(rain)}% chance of rain${mm ? ` (about ${mm.toFixed(1)} mm)` : ""}`);
  if (wind !== null) parts.push(`wind up to ${Math.round(wind)} km/h`);
  if (uv !== null) parts.push(`UV ${Math.round(uv)}`);
  return { text: `${parts.join(", ")}. (Forecast by Open-Meteo.)`, place, date: ymd, min, max, rainChance: rain, rainMm: mm, windKmh: wind, uv, summary: code === null ? null : describeCode(code) };
}
