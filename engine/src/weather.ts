import { collection } from "./store.ts";
import { emit } from "./events.ts";
import { clip, now } from "./util.ts";
import { notifyUser } from "./notify.ts";
import { cachedDay, expectedDay, listPlaces, type ExpectedStop } from "./places.ts";

/**
 * Weather warnings from the Bureau of Meteorology's NSW warnings feed (personal,
 * non-commercial use, with attribution), matched to the districts of places in
 * Dan's plans over the next 24 hours. A failed or old check is shown as unknown,
 * never as "all clear". The feed supplements official warnings; it doesn't replace them.
 */
export const BOM_FEED = process.env.MAUSDROID_BOM_FEED ?? "https://www.bom.gov.au/fwo/IDZ00054.warnings_nsw.xml";
const STALE_MS = 3 * 3600_000;

export interface Warning {
  id: string;
  title: string;
  link: string;
  issued?: string;
  /** When the warning ends, if the feed says (the NSW RSS feed usually doesn't). */
  expires?: string;
  districts: string[];
}

export interface RelatedPlan {
  key: string;
  title: string;
  start: string;
  place: string;
}

const store = collection<{ enabled: boolean; warnings: Warning[]; lastCheck: { at: string; ok: boolean; error?: string } | null; alerted: string[] }>("weather", {
  enabled: true,
  warnings: [],
  lastCheck: null,
  alerted: [],
});
store.update((s) => {
  s.warnings ??= [];
  s.alerted ??= [];
  if (s.enabled === undefined) s.enabled = true;
});

const decode = (s: string) => s.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'").trim();
const tag = (xml: string, name: string) => {
  const m = new RegExp(`<${name}[^>]*>([\\s\\S]*?)</${name}>`, "i").exec(xml);
  return m ? decode(m[1]) : "";
};
const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
const mentions = (text: string, word: string) => Boolean(norm(word)) && ` ${norm(text)} `.includes(` ${norm(word)} `);

/** Land warnings only (marine and coastal-waters warnings don't affect trips on land). */
const isLand = (title: string) => !/coastal waters|marine wind|ocean wind|hazardous surf|tsunami.*no threat/i.test(title);

/** Reads the feed's items. Cancellations are dropped: a withdrawn warning disappears. */
export function parseFeed(xml: string, districts: string[]): Warning[] {
  const items = xml.match(/<item\b[\s\S]*?<\/item>/gi) ?? [];
  const out: Warning[] = [];
  for (const item of items.slice(0, 80)) {
    const title = clip(tag(item, "title"), 300);
    if (!title || /^cancell?ation/i.test(title) || !isLand(title)) continue;
    const link = tag(item, "link");
    const id = tag(item, "guid") || link || title;
    const pub = Date.parse(tag(item, "pubDate"));
    const exp = Date.parse(tag(item, "expires") || tag(item, "cap:expires"));
    out.push({ id: clip(id, 300), title, link: /^https?:\/\//.test(link) ? link : "https://www.bom.gov.au/nsw/warnings/", issued: Number.isFinite(pub) ? new Date(pub).toISOString() : undefined, expires: Number.isFinite(exp) ? new Date(exp).toISOString() : undefined, districts: districts.filter((d) => mentions(title, d)) });
  }
  return out;
}

export const weatherEnabled = () => store.get().enabled;
export function setWeatherEnabled(on: boolean) {
  store.update((s) => void (s.enabled = on));
  emit("weather", {});
  return weatherView();
}

/** Plans in the next 24 hours at a place in one of the warning's districts. */
function relatedPlans(w: Warning, at = Date.now()): RelatedPlan[] {
  const stops: ExpectedStop[] = [...(cachedDay("today")?.stops ?? []), ...(cachedDay("tomorrow")?.stops ?? [])];
  const seen = new Set<string>();
  const out: RelatedPlan[] = [];
  for (const s of stops) {
    const t = Date.parse(s.end ?? s.start);
    // One "At Home" entry, not one per day.
    const id = s.home ? `home:${s.place?.id}` : s.key;
    if (!s.place?.district || !w.districts.includes(s.place.district) || t < at || Date.parse(s.start) > at + 24 * 3600_000 || seen.has(id)) continue;
    seen.add(id);
    out.push({ key: s.key, title: s.home ? `At ${s.place.name}` : s.title, start: s.start, place: s.place.name });
  }
  return out;
}

export function weatherView(at = Date.now()) {
  const s = store.get();
  const last = s.lastCheck;
  const stale = !last || !last.ok || at - Date.parse(last.at) > STALE_MS;
  const placesWithDistrict = listPlaces().filter((p) => p.district).length;
  const warnings = s.warnings.map((w) => ({ ...w, related: relatedPlans(w, at) }));
  return {
    enabled: s.enabled,
    checkedAt: last?.at ?? null,
    ok: Boolean(last?.ok),
    error: last?.error,
    stale,
    placesWithDistrict,
    affecting: warnings.filter((w) => w.related.length),
    other: warnings.filter((w) => !w.related.length),
    // Tomorrow's plans at places with a weather district (checked again as the day approaches).
    tomorrow: (cachedDay("tomorrow")?.stops ?? []).filter((x) => !x.home && x.place?.district).map((x) => ({ key: x.key, title: x.title, start: x.start, place: x.place!.name })),
    nextCheck: s.enabled && last ? new Date(Date.parse(last.at) + 3600_000).toISOString() : null,
    source: "Bureau of Meteorology",
    sourceUrl: "https://www.bom.gov.au/nsw/warnings/",
  };
}

let running: Promise<ReturnType<typeof weatherView>> | null = null;

/** Checks the feed, refreshes today's and tomorrow's plans, and alerts once per warning per plan. */
export function checkWeather(): Promise<ReturnType<typeof weatherView>> {
  if (running) return running;
  running = (async () => {
    try {
      const res = await fetch(BOM_FEED, { headers: { "user-agent": "DanDroid personal assistant (non-commercial)", accept: "application/rss+xml, application/xml, text/xml" }, signal: AbortSignal.timeout(15000) });
      if (!res.ok) throw new Error(`The Bureau's feed answered ${res.status}.`);
      const xml = await res.text();
      if (!/<rss|<channel/i.test(xml)) throw new Error("The Bureau's feed didn't look like a warnings feed.");
      const districts = [...new Set(listPlaces().map((p) => p.district).filter((d): d is string => Boolean(d)))];
      const warnings = parseFeed(xml, districts.length ? districts : []);
      store.update((s) => {
        s.warnings = warnings;
        s.lastCheck = { at: now(), ok: true };
      });
    } catch (e) {
      store.update((s) => void (s.lastCheck = { at: now(), ok: false, error: e instanceof Error && e.name !== "TimeoutError" ? e.message : "The Bureau's feed didn't answer in time." }));
      emit("weather", {});
      return weatherView();
    }
    // Plans move: re-read them before matching (a failure keeps the last known plans).
    await expectedDay("today").catch(() => null);
    await expectedDay("tomorrow").catch(() => null);
    const view = weatherView();
    const fresh: { key: string; w: (typeof view.affecting)[number]; plan: RelatedPlan }[] = [];
    for (const w of view.affecting) for (const plan of w.related) {
      const key = `${w.id}|${plan.key}`;
      if (!store.get().alerted.includes(key)) fresh.push({ key, w, plan });
    }
    if (fresh.length) {
      store.update((s) => {
        s.alerted.push(...fresh.map((f) => f.key));
        if (s.alerted.length > 500) s.alerted.splice(0, s.alerted.length - 500);
      });
      for (const f of fresh) {
        const when = new Date(f.plan.start);
        const hm = `${when.getHours() % 12 || 12}:${String(when.getMinutes()).padStart(2, "0")} ${when.getHours() < 12 ? "am" : "pm"}`;
        await notifyUser({
          title: `${f.w.title.replace(/\s+for\s+.*$/i, "")} near ${f.plan.place}`,
          body: `${f.plan.title} at ${hm}. ${f.w.title}. Source: Bureau of Meteorology.`,
          type: "weather",
          source: "Bureau of Meteorology",
          eventId: `weather:${f.key}`,
          link: "weather:",
          priority: "normal",
        }).catch(() => {});
      }
    }
    emit("weather", {});
    return view;
  })().finally(() => {
    running = null;
  });
  return running;
}

let timer: NodeJS.Timeout | null = null;
/** Hourly checks while weather is on and at least one saved place has a district. */
export function startWeather() {
  if (timer) return;
  const tick = () => {
    if (store.get().enabled && listPlaces().some((p) => p.district)) void checkWeather().catch(() => {});
  };
  setTimeout(tick, 60_000).unref?.();
  timer = setInterval(tick, 3600_000);
  timer.unref?.();
}
