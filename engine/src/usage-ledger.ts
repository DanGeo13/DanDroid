import { collection } from "./store.ts";
import { clip } from "./util.ts";
import { localParts } from "./time.ts";

const emptyCounts = () => ({ quick: 0, saved: 0, routine: 0, reused: 0, free: 0 });
type Counts = ReturnType<typeof emptyCounts>;
const daily = collection<Record<string, Counts>>("calls-saved", {});
function firstDay(now: number, days: number) {
  const date = new Date(now);
  date.setDate(date.getDate() - days + 1);
  return localParts(date).ymd;
}

export function countSaved(kind: keyof Counts, now = Date.now()) {
  const today = localParts(new Date(now)).ymd;
  const oldest = firstDay(now, 60);
  daily.update(rows => {
    for (const day of Object.keys(rows)) if (day < oldest || day > today) delete rows[day];
    const row = (rows[today] ??= emptyCounts());
    row[kind] = (row[kind] ?? 0) + 1;
  });
}

function callsSaved(days: number, now: number) {
  const counts = emptyCounts();
  const start = firstDay(now, Math.min(60, days));
  const end = localParts(new Date(now)).ymd;
  for (const [day, row] of Object.entries(daily.get())) {
    if (day < start || day > end) continue;
    for (const kind of Object.keys(counts) as (keyof Counts)[]) counts[kind] += row[kind] ?? 0;
  }
  // A free model's answer is still an AI call: counted apart (freeAnswers).
  const { free, ...saved } = counts;
  return { saved: { total: Object.values(saved).reduce((a, b) => a + b, 0), ...saved }, free };
}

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

/**
 * Voice timing (Phase 8.7): one row per spoken reply in a call, in the same ledger file. Times in ms, plus which
 * listening and speaking paths were used. Never what was said.
 */
export interface VoiceRow {
  at: string;
  kind: "voice";
  event: "turn" | "interrupt";
  bot: string;
  /** "on-device" (live mic + pre-roll) or "phone speech service". */
  stt?: string;
  /** "phrase player" or "plain" (Android TextToSpeech queue), and the voice engine (package name; blank = phone default). */
  tts?: string;
  ttsEngine?: string;
  /** The silence window that ends your turn (ms). Part of what you wait, not measured separately yet. */
  silenceMs?: number;
  /** Heard you → the AI's first words. */
  firstTokenMs?: number;
  /** The AI's first words → first sound (queueing + making the phrase + the phone starting playback). */
  tokenToAudioMs?: number;
  /** Heard you → first sound (includes the deliberate beat, `beatMs`). */
  turnMs?: number;
  beatMs?: number;
  /** Interrupt rows: your voice → DanDroid silent. */
  interruptMs?: number;
  /** AI tokens used while answering (API-key calls only). */
  tokens?: number;
  /** The reply was interrupted or cancelled before any sound. */
  noAudio?: boolean;
}

const MAX_ROWS = 3000;
type Row = LedgerRow | VoiceRow;
const isVoice = (r: Row): r is VoiceRow => (r as VoiceRow).kind === "voice";
const ledger = collection<Row[]>("usage-ledger", []);
const aiRows = () => ledger.get().filter((r): r is LedgerRow => !isVoice(r));
const push = (row: Row) =>
  ledger.update((all) => {
    all.push(row);
    if (all.length > MAX_ROWS) all.splice(0, all.length - MAX_ROWS);
  });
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
  push(row);
  return row;
}

const ms = (v: unknown) => (typeof v === "number" && Number.isFinite(v) && v >= 0 && v < 600_000 ? Math.round(v) : undefined);
export function recordVoice(r: Omit<VoiceRow, "at" | "kind">): VoiceRow {
  const row: VoiceRow = { at: new Date().toISOString(), kind: "voice", event: r.event, bot: clip(r.bot, 60) };
  for (const k of ["stt", "tts", "ttsEngine"] as const) if (r[k] !== undefined) row[k] = clip(String(r[k]), 80);
  for (const k of ["silenceMs", "firstTokenMs", "tokenToAudioMs", "turnMs", "beatMs", "interruptMs", "tokens"] as const) {
    const v = k === "tokens" ? (n(r[k]) || undefined) : ms(r[k]);
    if (v !== undefined) row[k] = v;
  }
  if (r.noAudio) row.noAudio = true;
  push(row);
  return row;
}

/** AI tokens a bot used since a moment (for a call reply's token cost). */
export function tokensSince(bot: string, sinceMs: number) {
  return aiRows().filter((r) => r.bot === bot && Date.parse(r.at) >= sinceMs - 1000).reduce((a, r) => a + r.tokensIn + r.tokensOut, 0);
}

const median = (a: number[]) => {
  if (!a.length) return null;
  const s = a.slice().sort((x, y) => x - y);
  return s.length % 2 ? s[(s.length - 1) / 2] : Math.round((s[s.length / 2 - 1] + s[s.length / 2]) / 2);
};
const p90 = (a: number[]) => (a.length ? a.slice().sort((x, y) => x - y)[Math.min(a.length - 1, Math.floor(a.length * 0.9))] : null);

/** Phase 8.7 targets (ms). "measured: false" = needs the newer app (not measured by this version). */
export const VOICE_TARGETS = [
  { key: "onsetToPartialMs", label: "Start talking → first words on screen", target: 300, measured: false },
  { key: "endToFinalMs", label: "Stop talking → words final", target: 150, measured: false },
  { key: "firstTokenMs", label: "Heard you → AI starts answering", target: null, measured: true },
  { key: "tokenToAudioMs", label: "AI starts → first sound", target: 500, measured: true },
  { key: "interruptMs", label: "You interrupt → DanDroid silent", target: 150, measured: true },
  { key: "turnMs", label: "Heard you → first sound (whole turn)", target: 1200, measured: true },
] as const;

/** Voice timing summary: median and 90th percentile per measure, overall and per listening / speaking path. */
export function voiceSummary(days = 30, nowMs = Date.now()) {
  const since = nowMs - days * 86_400_000;
  const rows = ledger.get().filter((r): r is VoiceRow => isVoice(r) && Date.parse(r.at) >= since);
  const turns = rows.filter((r) => r.event === "turn");
  const stats = (list: VoiceRow[]) =>
    VOICE_TARGETS.map((t) => {
      const vals = list.map((r) => (r as unknown as Record<string, number | undefined>)[t.key]).filter((v): v is number => typeof v === "number");
      return { key: t.key, label: t.label, target: t.target, measured: t.measured, count: vals.length, median: median(vals), p90: p90(vals) };
    });
  const by = (key: "stt" | "tts") => {
    const m = new Map<string, VoiceRow[]>();
    for (const r of rows) if (r[key]) m.set(r[key]!, [...(m.get(r[key]!) ?? []), r]);
    return [...m].map(([name, list]) => ({ name, turns: list.filter((r) => r.event === "turn").length, stats: stats(list) }));
  };
  return {
    days,
    turns: turns.length,
    interrupts: rows.filter((r) => r.event === "interrupt").length,
    noAudio: turns.filter((r) => r.noAudio).length,
    stats: stats(rows),
    byStt: by("stt"),
    byTts: by("tts"),
    recent: rows.slice(-20).reverse(),
  };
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
  const rows = aiRows().filter((r) => Date.parse(r.at) >= since);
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
    ...(({ saved, free }) => ({ callsSaved: saved, freeAnswers: free }))(callsSaved(days, nowMs)),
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

/** AI-call rows only (voice rows are separate: voiceSummary). */
export const ledgerRows = () => aiRows();
