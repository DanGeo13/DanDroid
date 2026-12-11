/**
 * Runs Decision-4B on the phone, carefully:
 *  - loaded only when a decision is asked for, and unloaded after a few idle minutes (default 10);
 *  - before loading: enough free memory, not too hot, battery not low (unless charging or urgent);
 *  - a live call always wins: non-urgent decisions answer with their fallback while one is on, and the model
 *    is never loaded during a call;
 *  - one decision at a time, urgent ones first; each can be cancelled;
 *  - no polling of its own: other parts of DanDroid (check-ins, alerts) ask when they have something new.
 * When it can't run, every decision returns the caller's plain-code fallback with the reason, so DanDroid works as
 * before. Only the kind of decision and its result are logged here, never the facts it was given.
 */
import { bridge, bridgeAvailable } from "../bridge.ts";
import { settings, updateSettings } from "../settings.ts";
import { collection } from "../store.ts";
import { decideWith, serverAsker, type FallbackReason, type Result, type Task } from "./decide.ts";

export type Mode = "disabled" | "advisory" | "assisted" | "proactive";
export interface DecisionPrefs {
  /** Disabled: DanDroid as before. Advisory: decisions are only suggestions (default, Dan 4 Dec 2026). */
  mode: Mode;
  /** The Decision model file (in the app's model folder). */
  model?: string;
  /** CPU threads (0 = automatic). */
  threads: number;
  /** Read the model straight from the file (much less memory, a little slower). */
  lowMemory: boolean;
  /** Unload after this many idle minutes. */
  idleMinutes: number;
  /** Background decisions wait below this battery level unless charging. */
  minBatteryPct: number;
  /** Background decisions wait while the phone is hot. */
  skipWhenHot: boolean;
  /** Re-read close calls with the options in other orders (off: one reading scored better in testing). */
  doubleCheck: boolean;
}
export const DECISION_DEFAULTS: DecisionPrefs = { mode: "advisory", threads: 0, lowMemory: true, idleMinutes: 10, minBatteryPct: 20, skipWhenHot: true, doubleCheck: false };
export const decisionPrefs = (): DecisionPrefs => ({ ...DECISION_DEFAULTS, ...(settings().decision ?? {}) });
export const CONTEXT_SIZE = 2048;

export function saveDecisionPrefs(b: Record<string, unknown>): DecisionPrefs {
  updateSettings((s) => {
    const d: Partial<DecisionPrefs> = { ...(s.decision ?? {}) };
    if (b.mode === "disabled" || b.mode === "advisory" || b.mode === "assisted" || b.mode === "proactive") d.mode = b.mode;
    if (typeof b.model === "string") d.model = b.model || undefined;
    if (typeof b.threads === "number") d.threads = Math.max(0, Math.min(8, Math.round(b.threads)));
    if (typeof b.idleMinutes === "number") d.idleMinutes = Math.max(1, Math.min(120, Math.round(b.idleMinutes)));
    if (typeof b.minBatteryPct === "number") d.minBatteryPct = Math.max(0, Math.min(90, Math.round(b.minBatteryPct)));
    for (const k of ["lowMemory", "skipWhenHot", "doubleCheck"] as const) if (typeof b[k] === "boolean") d[k] = b[k] as boolean;
    s.decision = d;
  });
  return decisionPrefs();
}

// ---------------- The runner (the app's "decision" slot) ----------------

interface SlotStatus { state: "off" | "loading" | "ready" | "stopped"; model: string | null; port: number; error: string | null; lowMemory?: boolean }
interface PhoneStatus {
  available: boolean;
  slots?: boolean;
  models: { name: string; size: number }[];
  ramFree?: number;
  ramTotal?: number;
  lowMemory?: boolean;
  decision?: SlotStatus;
  device?: { batteryPct?: number; charging?: boolean; thermalStatus?: number; powerSave?: boolean };
}

async function phone(): Promise<PhoneStatus | null> {
  if (!bridgeAvailable()) return null;
  return bridge<PhoneStatus>("/local-model/status", {}, 8000).catch(() => null);
}

/** Why the model can't be used right now (null = it can). */
export async function readiness(urgent = false): Promise<{ reason: FallbackReason; detail: string } | null> {
  const p = decisionPrefs();
  if (p.mode === "disabled") return { reason: "disabled", detail: "Decision Intelligence is off." };
  if (!p.model) return { reason: "no-model", detail: "Choose a Decision model first." };
  const lock = await import("../intelligence/test-lock.ts");
  if (lock.wizardRunning()) return { reason: "testing", detail: lock.WIZARD_BUSY };
  if (!urgent && (await voiceBusy())) return { reason: "voice-busy", detail: "A call is on; decisions wait." };
  const st = await phone();
  if (!st?.available) return { reason: "no-model", detail: "Needs the DanDroid app with the model runner." };
  if (!st.slots) return { reason: "no-model", detail: "Update the DanDroid app to run a Decision model." };
  const file = st.models.find((m) => m.name === p.model);
  if (!file) return { reason: "no-model", detail: `${p.model} isn't in DanDroid's model folder. Import it again.` };
  const dev = st.device ?? {};
  if (!urgent && p.skipWhenHot && (dev.thermalStatus ?? 0) >= 3) return { reason: "too-hot", detail: "The phone is hot; background decisions wait." };
  if (!urgent && !dev.charging && dev.batteryPct !== undefined && dev.batteryPct < p.minBatteryPct) return { reason: "low-battery", detail: `Battery ${dev.batteryPct}% (below ${p.minBatteryPct}%).` };
  if (st.decision?.state !== "ready" && st.decision?.state !== "loading") {
    // Loading needs room: the model's pages (low-memory mode reads them from the file as needed) plus working memory.
    const need = p.lowMemory ? 1.2e9 : file.size + 0.8e9;
    if (st.lowMemory || (st.ramFree ?? Infinity) < need) return { reason: "not-enough-memory", detail: `Free memory ${fmtGb(st.ramFree)}, needs about ${fmtGb(need)}.` };
  }
  return null;
}
const fmtGb = (b?: number) => (b === undefined ? "unknown" : `${(b / 1e9).toFixed(1)} GB`);

let voiceBusy = async () => (await import("../call-session.ts")).anyLiveCall();
export const setVoiceBusyForTests = (f: () => Promise<boolean>) => void (voiceBusy = f);

/** Starts the decision runner if needed and waits until it answers (up to `waitMs`). Returns its address. */
async function ensureLoaded(waitMs = Number(process.env.MAUSDROID_DECISION_LOAD_MS ?? 120_000)): Promise<{ baseUrl: string; model: string }> {
  const p = decisionPrefs();
  let st = await phone();
  if (st?.decision?.state !== "ready" || st.decision.model !== p.model) {
    if (st?.decision?.state !== "loading" || st.decision.model !== p.model) {
      await (await import("../intelligence/lifecycle.ts")).releaseSpecialist();
      await bridge("/local-model/start", { name: p.model, contextSize: CONTEXT_SIZE, threads: p.threads, slot: "decision", lowMemory: p.lowMemory });
      loads++;
    }
    const until = Date.now() + waitMs;
    for (;;) {
      await new Promise((r) => setTimeout(r, 500));
      st = await phone();
      if (st?.decision?.state === "ready") break;
      if (st?.decision?.state === "stopped" || st?.decision?.state === "off") throw new Error(st?.decision?.error || "The Decision model stopped while loading.");
      if (Date.now() > until) throw new Error("The Decision model took too long to load.");
    }
  }
  const d = st!.decision!;
  return { baseUrl: `http://127.0.0.1:${d.port}/v1`, model: String(d.model).replace(/\.gguf$/, "") };
}

let idleTimer: NodeJS.Timeout | null = null;
function scheduleUnload() {
  if (idleTimer) clearTimeout(idleTimer);
  idleTimer = setTimeout(() => void unload("idle"), Number(process.env.MAUSDROID_DECISION_IDLE_MS ?? decisionPrefs().idleMinutes * 60_000));
  idleTimer.unref?.();
}
export async function unload(why: "idle" | "asked" | "call" = "asked") {
  if (idleTimer) clearTimeout(idleTimer);
  idleTimer = null;
  if (!bridgeAvailable()) return;
  await bridge("/local-model/stop", { slot: "decision" }).catch(() => {});
  lastUnload = { at: new Date().toISOString(), why };
}

// ---------------- The queue ----------------

interface Job { task: Task; urgent: boolean; source: string; signal?: AbortSignal; resolve: (r: Result) => void }
const queue: Job[] = [];
let running = false;
let loads = 0;
let lastUnload: { at: string; why: string } | null = null;

/**
 * Asks Decision-4B one question. Never throws for model problems: when it can't answer, the result is the task's
 * fallback with `fallback` set to why. `urgent` decisions go first and may run during a call or on low battery.
 */
export function decide(task: Task, o: { urgent?: boolean; source?: string; signal?: AbortSignal } = {}): Promise<Result> {
  return new Promise((resolve) => {
    const job: Job = { task, urgent: Boolean(o.urgent), source: o.source ?? "app", signal: o.signal, resolve };
    if (job.urgent) queue.splice(queue.findIndex((j) => !j.urgent) >>> 0, 0, job);
    else queue.push(job);
    void pump();
  });
}

async function pump() {
  if (running) return;
  running = true;
  try {
    for (let job = queue.shift(); job; job = queue.shift()) {
      const r = await runOne(job);
      record(r, job.source);
      job.resolve(r);
    }
  } finally {
    running = false;
  }
}

async function runOne(job: Job): Promise<Result> {
  const t0 = Date.now();
  const fb = (reason: FallbackReason, detail: string): Result => ({ kind: job.task.kind, key: job.task.fallback, scores: {}, margin: 0, rotations: 0, answerMass: 0, lowMargin: false, model: decisionPrefs().model ?? null, ms: Date.now() - t0, fallback: reason, detail });
  if (job.signal?.aborted) return fb("error", "Cancelled.");
  const notReady = await readiness(job.urgent);
  if (notReady) return fb(notReady.reason, notReady.detail);
  let at: { baseUrl: string; model: string };
  try {
    at = await ensureLoaded();
  } catch (e) {
    return fb("error", (e as Error).message);
  }
  const p = decisionPrefs();
  const r = await decideWith(job.task, serverAsker(at.baseUrl, at.model), { closeCall: p.doubleCheck ? 0.2 : 0, signal: job.signal, timeoutMs: 30_000 });
  scheduleUnload();
  return { ...r, ms: Date.now() - t0 };
}

// ---------------- What happened (no facts, only kinds and results) ----------------

export interface Run { at: string; source: string; kind: string; key: string; fallback?: FallbackReason; margin: number; lowMargin: boolean; ms: number; model: string | null }
const runs = collection<Run[]>("decision-runs", []);
function record(r: Result, source: string) {
  runs.update((l) => {
    l.push({ at: new Date().toISOString(), source, kind: r.kind, key: r.key, ...(r.fallback ? { fallback: r.fallback } : {}), margin: r.margin, lowMargin: r.lowMargin, ms: r.ms, model: r.model });
    if (l.length > 300) l.splice(0, l.length - 300);
  });
}
export const recentRuns = (n = 50) => runs.get().slice(-n).reverse();

/** Everything the Settings screen shows. */
export async function decisionStatus() {
  const p = decisionPrefs();
  const st = await phone();
  const r = runs.get();
  const answered = r.filter((x) => !x.fallback);
  const ms = answered.map((x) => x.ms).sort((a, b) => a - b);
  return {
    prefs: p,
    available: Boolean(st?.available && st.slots),
    needsAppUpdate: Boolean(st?.available && !st.slots),
    runner: st?.decision ?? null,
    model: p.model ? st?.models.find((m) => m.name === p.model) ?? null : null,
    models: st?.models ?? [],
    ram: { free: st?.ramFree ?? null, total: st?.ramTotal ?? null },
    device: st?.device ?? null,
    stats: { decisions: r.length, answered: answered.length, fallbacks: r.length - answered.length, medianMs: ms.length ? ms[Math.floor(ms.length / 2)] : null, loads, lastUnload },
    recent: recentRuns(20),
  };
}
