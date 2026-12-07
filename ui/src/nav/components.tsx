/**
 * Shared navigation pieces. Every screen uses these instead of drawing its own: the bottom bar (PrimaryNav), the
 * screen header (ScreenHeader, nav/header.tsx), destination rows (SignRow from places.tsx) and the More screen
 * (nav/more.tsx). They all read from nav/registry.ts.
 */
import type { JSX } from "preact";
import { IconArrow, IconBell, IconBot, IconCalendar, IconCar, IconChart, IconChat, IconCheck, IconClock, IconCloudRain, IconDoc, IconDroid, IconGear, IconGlobe, IconInbox, IconLink, IconMemory, IconMic, IconMore, IconNews, IconPlus, IconRing, IconSearch, IconSpark, IconWrench } from "../icons.tsx";
import { ScreenHeader } from "./header.tsx";
export { ScreenHeader };
import { PRIMARY, feature, primaryFor, type Feature, type IconKey, type Route } from "./registry.ts";

const ICONS: Record<IconKey, () => JSX.Element> = {
  inbox: IconInbox, calendar: IconCalendar, mic: IconMic, link: IconLink, more: IconMore, bell: IconBell, check: IconCheck, news: IconNews, doc: IconDoc, arrow: IconArrow, ring: IconRing,
  cloud: IconCloudRain, bot: IconBot, plus: IconPlus, spark: IconSpark, clock: IconClock, wrench: IconWrench, memory: IconMemory, chart: IconChart, gear: IconGear, globe: IconGlobe, chat: IconChat,
  search: IconSearch, droid: IconDroid, car: IconCar,
};
export const FeatureIcon = ({ icon }: { icon: IconKey }) => {
  const C = ICONS[icon] ?? IconMore;
  return <C />;
};

/** The bottom bar: the five primary destinations from the registry, always in the same order. */
export function PrimaryNav({ route, go, badges }: { route: Route; go: (f: Feature) => void; badges?: Record<string, number> }) {
  const lit = primaryFor(route).id;
  return (
    <nav class="signnav" aria-label="Main">
      {PRIMARY.map((f) => {
        const n = badges?.[f.id] ?? 0;
        return (
          <button key={f.id} class={lit === f.id ? "on" : undefined} aria-current={lit === f.id ? "page" : undefined} aria-label={n ? `${f.tabLabel}, ${n} waiting` : undefined} onClick={() => go(f)}>
            <span class="nav-ico">
              <FeatureIcon icon={f.icon} />
              {n ? <span class="badge">{n > 99 ? "99+" : n}</span> : null}
            </span>
            {f.tabLabel}
          </button>
        );
      })}
    </nav>
  );
}

// ---- Pinned and recently opened (this device only; a convenience, so it never blocks anything) ----

const KEY = "dandroid.nav";
type Memory = { pinned: string[]; recent: string[] };
export function readMemory(): Memory {
  try {
    const m = JSON.parse(localStorage.getItem(KEY) ?? "{}");
    return { pinned: Array.isArray(m.pinned) ? m.pinned.filter((x: unknown) => typeof x === "string") : [], recent: Array.isArray(m.recent) ? m.recent.filter((x: unknown) => typeof x === "string") : [] };
  } catch {
    return { pinned: [], recent: [] };
  }
}
export function writeMemory(m: Memory) {
  try {
    localStorage.setItem(KEY, JSON.stringify(m));
  } catch {
    /* private mode: still works for this visit */
  }
}
/** Remember a feature as recently opened (primary destinations and screens without a fixed route are skipped). */
export function noteVisit(id: string) {
  const f = feature(id);
  if (!f || f.primary || f.listed === false || !f.route) return;
  const m = readMemory();
  writeMemory({ ...m, recent: [id, ...m.recent.filter((x) => x !== id)].slice(0, 6) });
}
