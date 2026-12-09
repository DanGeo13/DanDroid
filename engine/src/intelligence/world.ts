import { collection } from "../store.ts";

export interface WorldEntry {
  source: string;
  retrievedAt: string;
  freshForMs: number;
  verification: "verified" | "reported";
  permissions: string[];
  uncertainties: string[];
  data: unknown;
}

export class WorldState {
  private entries = new Map<string, WorldEntry>();

  observe(source: string, data: unknown, options: Pick<WorldEntry, "freshForMs" | "verification" | "permissions" | "uncertainties"> & { retrievedAt?: string }) {
    // One timestamp per fact: a caller that also shares it passes the same time to rememberWorld.
    this.entries.set(source, { source, data, retrievedAt: new Date().toISOString(), ...options });
  }

  snapshot(at = Date.now()) {
    return [...this.entries.values()].filter((e) => at - Date.parse(e.retrievedAt) <= e.freshForMs);
  }
}

/**
 * The shared world state: what DanDroid last learned from each source, kept across turns and shared by every
 * specialist (no expert has its own memory). Each entry keeps its source, when it was retrieved, how long it stays
 * fresh, whether it was verified, the permission it came through and its known uncertainties. Stale entries are never
 * handed to a model as current. Predictions are never stored here: only observed data.
 */
const shared = collection<Record<string, WorldEntry>>("world-state", {});
const MAX_SHARED = 120;

export function rememberWorld(key: string, entry: Omit<WorldEntry, "retrievedAt"> & { retrievedAt?: string }) {
  shared.update((all) => {
    all[key] = { retrievedAt: new Date().toISOString(), ...entry, data: clipData(entry.data) };
    const keys = Object.keys(all).sort((a, b) => all[a].retrievedAt.localeCompare(all[b].retrievedAt));
    for (const old of keys.slice(0, Math.max(0, keys.length - MAX_SHARED))) delete all[old];
  });
}

/** Fresh shared entries whose key starts with one of the prefixes (e.g. a tool name). */
export function recallWorld(prefixes: string[], at = Date.now()): (WorldEntry & { key: string })[] {
  return Object.entries(shared.get())
    .filter(([k, e]) => prefixes.some((p) => k === p || k.startsWith(`${p}:`)) && at - Date.parse(e.retrievedAt) <= e.freshForMs)
    .map(([key, e]) => ({ key, ...e }));
}

/** Everything shared, with how fresh it is (Settings → AI → specialists shows this). */
export function worldOverview(at = Date.now()) {
  return Object.entries(shared.get()).map(([key, e]) => ({ key, source: e.source, retrievedAt: e.retrievedAt, verification: e.verification, fresh: at - Date.parse(e.retrievedAt) <= e.freshForMs }));
}

const clipData = (d: unknown) => (typeof d === "string" ? d.slice(0, 1500) : d);

export interface Handover {
  objective: string;
  context: WorldEntry[];
  constraints: string[];
  completed: string[];
  outstanding: string[];
  proposal?: string;
  uncertainties: string[];
}

export function reviewAdvice(primary: string, independent: string | undefined, required: boolean): string {
  if (!independent) return required ? `${primary}\n\nIndependent verification was unavailable. Treat this as preliminary advice.` : primary;
  return `### Proposed answer\n\n${primary}\n\n### Independent assessment\n\n${independent}\n\nBoth assessments were generated separately. Confirm any disagreement before acting.`;
}
