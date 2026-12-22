import { settings, updateSettings } from "../settings.ts";
import { collection } from "../store.ts";
import { decideWith, chatGPTAsker, chatGPTProvider, type FallbackReason, type Result, type Task } from "./decide.ts";

export type Mode = "disabled" | "advisory" | "assisted" | "proactive";
export interface DecisionPrefs {
  /** Disabled: DanDroid as before. Advisory: decisions are only suggestions (default, Dan 4 Dec 2026). */
  mode: Mode;
}

export const DECISION_DEFAULTS: DecisionPrefs = { mode: "advisory" };
export const decisionPrefs = (): DecisionPrefs => ({ mode: settings().decision?.mode ?? DECISION_DEFAULTS.mode });

export function saveDecisionPrefs({ mode }: Record<string, unknown>): DecisionPrefs {
  if (mode === "disabled" || mode === "advisory" || mode === "assisted" || mode === "proactive") {
    updateSettings((s) => { s.decision = { mode }; });
  }
  return decisionPrefs();
}

export async function readiness(urgent = false): Promise<{ reason: FallbackReason; detail: string } | null> {
  if (decisionPrefs().mode === "disabled") return { reason: "disabled", detail: "Decision Intelligence is off." };
  if (!urgent && await voiceBusy()) return { reason: "voice-busy", detail: "Decisions wait during calls." };
  if (!chatGPTProvider()) return { reason: "no-ai", detail: "Turn on ChatGPT and sign in first." };
  return null;
}

let voiceBusy = async () => (await import("../call-session.ts")).anyLiveCall();
export const setVoiceBusyForTests = (f: () => Promise<boolean>) => void (voiceBusy = f);

interface Job { task: Task; urgent: boolean; source: string; signal?: AbortSignal; resolve: (r: Result) => void }
const queue: Job[] = [];
let running = false;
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
  const fb = (fallback: FallbackReason, detail: string): Result => ({
    kind: job.task.kind, key: job.task.fallback, via: "fallback", model: null, ms: Date.now() - t0, fallback, detail,
  });
  try {
    if (job.signal?.aborted) return fb("error", "Cancelled.");
    const blocked = await readiness(job.urgent);
    if (blocked) return fb(blocked.reason, blocked.detail);
    const result = await decideWith(job.task, chatGPTAsker, { signal: job.signal });
    return { ...result, ms: Date.now() - t0 };
  } catch {
    return fb("error", "Could not check this decision.");
  }
}

export interface Run extends Result { at: string; source: string }
const runs = collection<Run[]>("decision-runs", []);
function record(r: Result, source: string) {
  runs.update((l) => {
    l.push({ at: new Date().toISOString(), source, ...r });
    if (l.length > 300) l.splice(0, l.length - 300);
  });
}
export const recentRuns = (n = 50) => runs.get().slice(-n).reverse();

/** Everything the Settings screen shows. */
export async function decisionStatus() {
  const p = decisionPrefs();
  const r = runs.get();
  const answered = r.filter((x) => !x.fallback);
  const ms = answered.map((x) => x.ms).sort((a, b) => a - b);
  return {
    prefs: p,
    available: Boolean(chatGPTProvider()),
    stats: { decisions: r.length, answered: answered.length, fallbacks: r.length - answered.length, medianMs: ms.length ? ms[Math.floor(ms.length / 2)] : null },
    recent: recentRuns(20),
  };
}
