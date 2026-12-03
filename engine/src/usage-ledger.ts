import { collection } from "./store.ts";
import { clip } from "./util.ts";

/**
 * Usage ledger: always on, passive. One row per AI call made with an API key (the subscription programs
 * report only % of their limit, which usage-limits.ts already tracks). Numbers and names only: never message
 * text, tool input/output or keys. Kept on the phone (JSON file; the phone's Node 18 has no SQLite), last 3,000 rows.
 */
export interface LedgerRow {
  at: string;
  turnId: string;
  bot: string;
  provider: string;
  model: string;
  tier?: string;
  tokensIn: number;
  tokensOut: number;
  /** Input tokens read from the provider's prompt cache (billed ~10% on Claude, ~50% on OpenAI). */
  cacheRead: number;
  /** Input tokens written to Claude's prompt cache (billed ~125%). */
  cacheWrite: number;
  /** The answer was reused from the response cache: no AI call was made. */
  responseCacheHit: boolean;
  /** Estimated input tokens saved per step (estimates: about 4 characters per token). */
  savings: { contextGuru?: number; layerCache?: number; responseCache?: number };
  /** Which flags were on for this call. */
  flags: string[];
  /** "automation" = a routine or other automatic run (counts against the daily AI budget). */
  source?: "you" | "automation";
}

const MAX_ROWS = 3000;
const ledger = collection<LedgerRow[]>("usage-ledger", []);
const n = (v: unknown) => (typeof v === "number" && Number.isFinite(v) && v > 0 ? Math.round(v) : 0);

export function recordUsage(r: Omit<LedgerRow, "at" | "tokensIn" | "tokensOut" | "cacheRead" | "cacheWrite"> & { tokensIn?: number; tokensOut?: number; cacheRead?: number; cacheWrite?: number }) {
  const row: LedgerRow = {
    at: new Date().toISOString(),
    turnId: clip(r.turnId, 40),
    bot: clip(r.bot, 60),
    provider: clip(r.provider, 40),
    model: clip(r.model, 80),
    tier: r.tier,
    tokensIn: n(r.tokensIn),
    tokensOut: n(r.tokensOut),
    cacheRead: n(r.cacheRead),
    cacheWrite: n(r.cacheWrite),
    responseCacheHit: r.responseCacheHit === true,
    savings: Object.fromEntries(Object.entries(r.savings ?? {}).filter(([, v]) => n(v) > 0).map(([k, v]) => [k, n(v)])),
    flags: r.flags.slice(0, 30),
    ...(r.source ? { source: r.source } : {}),
  };
  ledger.update((all) => {
    all.push(row);
    if (all.length > MAX_ROWS) all.splice(0, all.length - MAX_ROWS);
  });
  return row;
}

/**
 * Totals for the screen. "Billed-equivalent input" counts cache reads at 10% and cache writes at 125% (Claude's
 * prices relative to normal input); it's an estimate for comparison, not a bill.
 */
/** Calls and tokens per value of `key` (provider, model, who asked), biggest first. */
function group(rows: LedgerRow[], key: (r: LedgerRow) => string) {
  const m = new Map<string, { calls: number; tokensIn: number; tokensOut: number; cacheRead: number }>();
  for (const r of rows) {
    const k = key(r) || "?";
    const e = m.get(k) ?? { calls: 0, tokensIn: 0, tokensOut: 0, cacheRead: 0 };
    e.calls++;
    e.tokensIn += r.tokensIn;
    e.tokensOut += r.tokensOut;
    e.cacheRead += r.cacheRead;
    m.set(k, e);
  }
  return [...m].map(([name, v]) => ({ name, ...v })).sort((a, b) => b.tokensIn + b.tokensOut - (a.tokensIn + a.tokensOut)).slice(0, 12);
}

export function ledgerSummary(days = 30, nowMs = Date.now()) {
  const since = nowMs - days * 86_400_000;
  const rows = ledger.get().filter((r) => Date.parse(r.at) >= since);
  const sum = (f: (r: LedgerRow) => number) => rows.reduce((a, r) => a + f(r), 0);
  const savings: Record<string, number> = {};
  for (const r of rows) for (const [k, v] of Object.entries(r.savings)) savings[k] = (savings[k] ?? 0) + (v ?? 0);
  const byDay = new Map<string, { calls: number; tokensIn: number; tokensOut: number; cacheRead: number }>();
  for (const r of rows) {
    const d = r.at.slice(0, 10);
    const e = byDay.get(d) ?? { calls: 0, tokensIn: 0, tokensOut: 0, cacheRead: 0 };
    e.calls++;
    e.tokensIn += r.tokensIn;
    e.tokensOut += r.tokensOut;
    e.cacheRead += r.cacheRead;
    byDay.set(d, e);
  }
  const tokensIn = sum((r) => r.tokensIn);
  const cacheRead = sum((r) => r.cacheRead);
  const cacheWrite = sum((r) => r.cacheWrite);
  const plain = Math.max(0, tokensIn - cacheRead - cacheWrite);
  return {
    days,
    calls: rows.length,
    responseCacheHits: rows.filter((r) => r.responseCacheHit).length,
    tokensIn,
    tokensOut: sum((r) => r.tokensOut),
    cacheRead,
    cacheWrite,
    billedEquivalentIn: Math.round(plain + cacheRead * 0.1 + cacheWrite * 1.25),
    savings,
    byProvider: group(rows, (r) => r.provider),
    byModel: group(rows, (r) => r.model),
    bySource: group(rows, (r) => r.source ?? "you"),
    byDay: [...byDay].map(([day, v]) => ({ day, ...v })).sort((a, b) => (a.day < b.day ? 1 : -1)).slice(0, 14),
    recent: rows.slice(-20).reverse(),
    estimated: true,
  };
}

export const ledgerRows = () => ledger.get().slice();
