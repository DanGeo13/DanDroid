import { alwaysAi } from "./task-code/judgement.ts";
import { repairLine } from "./task-code/failure.ts";
import { scriptState } from "./task-code/state.ts";
import { collection } from "./store.ts";
import { id, now } from "./util.ts";
import { emit } from "./events.ts";
import { describeSchedule, nextOccurrence, validateSchedule, type Schedule } from "./schedule.ts";
import type { ProviderReport } from "./fallback.ts";

export type { Schedule } from "./schedule.ts";

/**
 * Routines: a bot repeats a task on a schedule or when an alert arrives
 * ("every weekday at 7:00 brief me", "when Compass posts a notice, summarise
 * it"). Every run is recorded with an honest status: a queued run is never
 * reported as done.
 */
export interface Routine {
  id: string;
  botId: string;
  title: string;
  prompt: string;
  schedule: Schedule;
  enabled: boolean;
  createdAt: string;
  updatedAt?: string;
  lastRunAt?: string;
  nextRunAt?: string;
  /** Occurrence id of nextRunAt (used to never run the same occurrence twice). */
  nextKey?: string;
  lastResult?: { status: RunStatus; at: string; summary: string };
  /** Retries after a failure (default 1) and the wait between them. */
  retry?: { max: number; delayMinutes: number };
  /** A run that takes longer is stopped and marked timed out (default 15). */
  timeoutMinutes?: number;
  /** Local "HH:MM" by which a run must finish (e.g. the weekly audit's 08:00). */
  deadline?: string;
  /** Minutes after a run starts when research tools stop (weekly audit: 5). */
  researchCutoffMinutes?: number;
  /** Tools this routine's runs may be given (names; "x*" = all starting with x). Leave out for the built-in list or all of the bot's tools. */
  allowedTools?: string[];
  /** Built-in routine (e.g. the weekly audit); only its owner bot or the person can change it. */
  system?: string;
  /** Stops by itself at this time (ISO): a watch with an end date. The routine is paused, not deleted. */
  endsAt?: string;
  /** A saved JavaScript script that does this job without AI (see routine-scripts.ts). Only DanDroid writes it. */
  script?: string;
  /** "script" runs the saved script with no AI call; "ai" (default) asks the AI every time. */
  mode?: "ai" | "script";
  /** The person chose "always use AI": a script is never switched on. */
  forceAi?: boolean;
  /** How the script is doing (kept by DanDroid). */
  scriptInfo?: ScriptInfo;
}

export interface ScriptInfo {
  /** AI runs in a row that succeeded. */
  aiWins: number;
  /** Script runs in a row that failed. */
  fails: number;
  /** Changes when the job changes, so code or a retry for the old job is dropped. */
  revision?: string;
  /** When DanDroid may next try to write the code (after a good AI run). */
  nextTry?: number;
  /** Drafts refused in a row, and rewrites since the code last worked. */
  tries?: number;
  repairs?: number;
  /** A draft waiting to be checked, because a service was unavailable; `repaired`: it was already fixed once. */
  pending?: string;
  pendingSince?: number;
  repaired?: boolean;
  /** The last alert (codes and keys hidden), to try out code for alert routines. */
  alertText?: string;
  /** Why the last draft was refused. */
  refusal?: string;
  /** Occurrences in a row lost to an outage, and when that began. */
  outages?: number;
  outageSince?: number;
  asked?: boolean;
  /** The AI said this job needs judgement, so it stays on AI. */
  notScriptable?: boolean;
  /** What saved code could do when the AI said that (HELPER_SET in routine-scripts.ts); it is asked again when that grows. */
  helperSet?: number;
  /** Waiting for a fresh rewrite. */
  locked?: boolean;
  /** Why the last script run failed; the next good AI run rewrites the script. */
  needsRewrite?: string;
  /** A short plain note for the routine's history. */
  note?: string;
}

/** Fields only DanDroid's own script code may set (never the API). */
const SCRIPT_FIELDS = ["script", "mode", "scriptInfo"] as const;

export type RunStatus = "queued" | "running" | "succeeded" | "failed" | "timed_out" | "missed" | "skipped";

export interface Run {
  id: string;
  routineId: string;
  botId: string;
  key: string;
  trigger: "schedule" | "manual" | "alert" | "catch-up" | "retry" | "share" | "decision" | "context";
  scheduledFor?: string;
  queuedAt: string;
  startedAt?: string;
  finishedAt?: string;
  status: RunStatus;
  attempt: number;
  result?: string;
  error?: string;
  /** The job this run was for (ScriptInfo.revision). */
  revision?: string;
  /** How many times saved code was already tried again after an outage. */
  scriptRetry?: number;
  retryAt?: string;
  retried?: boolean;
  /** Which AI answered (or failed last), each failed attempt's status and a short cleaned error, and whether a backup AI was used. */
  provider?: ProviderReport;
  /** What did the work: the saved script (no AI) or the AI. */
  via?: "script" | "ai";
  /** A short plain note, e.g. "Script failed: …; used AI". */
  note?: string;
  /** The alert text of a run held by quiet hours (given to it when it runs). */
  extra?: string;
}

const file = collection<Routine[]>("routines", []);
const runsFile = collection<Run[]>("routine-runs", []);

/** Older routines get today's defaults; nothing about them changes. */
file.update((l) => {
  for (const r of l) {
    r.retry ??= { max: 1, delayMinutes: 5 };
    r.timeoutMinutes ??= 15;
    if (r.enabled && !r.nextKey && r.nextRunAt) r.nextKey = `legacy@${r.nextRunAt}`;
  }
});

export function computeNext(r: Pick<Routine, "schedule">, from = new Date()) {
  const o = nextOccurrence(r.schedule, from);
  return { nextRunAt: o?.at.toISOString(), nextKey: o?.key };
}

export const listRoutines = (botId?: string) => file.get().filter((r) => !botId || r.botId === botId);
export const getRoutine = (rid: string) => file.get().find((r) => r.id === rid);

export interface RoutineInput {
  botId: string;
  title: string;
  prompt: string;
  schedule: Schedule;
  enabled?: boolean;
  retry?: Routine["retry"];
  timeoutMinutes?: number;
  deadline?: string;
  researchCutoffMinutes?: number;
  allowedTools?: string[];
  system?: string;
  endsAt?: string;
}

function check(schedule: Schedule) {
  const errs = validateSchedule(schedule);
  if (errs.length) throw new Error(errs.join(" "));
  if (schedule.kind === "geofence") throw new Error("Place-based (geofence) routines are prepared but not switched on in this version.");
}

export function createRoutine(input: RoutineInput, userEdited = false): Routine {
  if (input.schedule?.decision && !userEdited) {
    input = { ...input, schedule: { ...input.schedule, decision: { ...input.schedule.decision, allowed: false } } };
  }
  check(input.schedule);
  checkEnd(input.endsAt);
  if (!input.title?.trim()) throw new Error("Give the routine a short title.");
  if (!input.prompt?.trim()) throw new Error("Say what the routine should do.");
  const clean: Record<string, unknown> = { ...input };
  for (const k of SCRIPT_FIELDS) delete clean[k];
  const routine: Routine = {
    retry: { max: 1, delayMinutes: 5 },
    timeoutMinutes: 15,
    ...(clean as unknown as RoutineInput),
    title: input.title.trim(),
    id: id("rt"),
    createdAt: now(),
    enabled: input.enabled ?? true,
  };
  Object.assign(routine, routine.enabled ? computeNext(routine) : { nextRunAt: undefined, nextKey: undefined });
  file.update((l) => void l.push(routine));
  emit("routines.changed", {});
  return routine;
}

/** Changes a routine in place (same id). */
export function updateRoutine(rid: string, patch: Partial<Routine>, userEdited = false): Routine {
  let out: Routine | undefined;
  if (patch.schedule) check(patch.schedule);
  if (patch.endsAt) checkEnd(patch.endsAt);
  file.update((l) => {
    const r = l.find((x) => x.id === rid);
    if (!r) throw new Error("No such routine");
    const { id: _id, createdAt: _c, botId: _b, system: _s, ...safe } = patch;
    for (const k of SCRIPT_FIELDS) delete safe[k];
    const newJob = (safe.prompt !== undefined && safe.prompt !== r.prompt) ||
      (safe.schedule !== undefined && ((safe.schedule.conditions || "") !== (r.schedule.conditions || "") ||
        JSON.stringify(safe.schedule.alert) !== JSON.stringify(r.schedule.alert)));
    const schedule = safe.schedule ?? r.schedule;
    if (schedule.decision && !userEdited && (safe.schedule || newJob || safe.allowedTools !== undefined)) {
      safe.schedule = { ...schedule, decision: { ...schedule.decision, allowed: false } };
    }
    Object.assign(r, safe, { updatedAt: now() });
    // A different job needs a different script: start learning again.
    if (newJob) {
      delete r.script;
      r.mode = "ai";
      r.scriptInfo = { aiWins: 0, fails: 0, revision: id("job") };
      scriptState.update(all => { delete all[rid]; });
    }
    // "Always use AI" wins; turning it off brings back a saved script.
    if (safe.forceAi === true) r.mode = "ai";
    else if (safe.forceAi === false && r.script && !r.scriptInfo?.locked) r.mode = "script";
    Object.assign(r, r.enabled ? computeNext(r) : { nextRunAt: undefined, nextKey: undefined });
    out = { ...r };
  });
  emit("routines.changed", {});
  return out!;
}

/** An end date must be a real time in the future, within a year. */
function checkEnd(endsAt?: string) {
  if (endsAt === undefined || endsAt === null || endsAt === "") return;
  const t = Date.parse(endsAt);
  if (!Number.isFinite(t)) throw new Error("The end date isn't a date.");
  if (t <= Date.now()) throw new Error("The end date has already passed.");
  if (t > Date.now() + 366 * 86_400_000) throw new Error("Choose an end date within a year.");
}

/**
 * How many times in a row this routine has failed: occurrences (not retries) whose last attempt failed or timed out,
 * counting back from the latest one that finished. A success ends the streak; skipped and missed runs don't count.
 */
export function failStreak(routineId: string): { count: number; lastError?: string } {
  const byKey = new Map<string, Run>();
  for (const r of runsFile.get()) {
    if (r.routineId !== routineId || !["succeeded", "failed", "timed_out"].includes(r.status)) continue;
    const prev = byKey.get(r.key);
    if (!prev || r.queuedAt >= prev.queuedAt) byKey.set(r.key, r);
  }
  const latest = [...byKey.values()].sort((a, b) => (b.finishedAt ?? b.queuedAt).localeCompare(a.finishedAt ?? a.queuedAt));
  let count = 0;
  for (const r of latest) {
    if (r.status === "succeeded") break;
    count++;
  }
  return { count, lastError: count ? latest[0].error : undefined };
}

export function deleteRoutine(rid: string) {
  file.update((l) => {
    const i = l.findIndex((x) => x.id === rid);
    if (i >= 0) l.splice(i, 1);
  });
  emit("routines.changed", {});
}

export const pauseRoutine = (rid: string) => updateRoutine(rid, { enabled: false });
export const resumeRoutine = (rid: string) => updateRoutine(rid, { enabled: true });

/** Moves a routine on to its next occurrence after `from`. */
export function advance(rid: string, from: Date) {
  file.update((l) => {
    const r = l.find((x) => x.id === rid);
    if (!r) return;
    Object.assign(r, computeNext(r, from));
    if (!r.nextRunAt && (r.schedule.kind === "once" || (r.schedule.kind === "custom" && r.schedule.custom?.mode === "dates"))) r.enabled = false;
  });
  emit("routines.changed", {});
}

// ---------------- Runs ----------------

export const listRuns = (routineId?: string, limit = 50) =>
  runsFile
    .get()
    .filter((r) => !routineId || r.routineId === routineId)
    .slice(-limit)
    .reverse();

export const getRun = (runId: string) => runsFile.get().find((r) => r.id === runId);

export function addRun(r: Omit<Run, "id" | "queuedAt">): Run {
  const run: Run = { ...r, id: id("run"), queuedAt: now() };
  runsFile.update((l) => {
    l.push(run);
    if (l.length > 3000) l.splice(0, l.length - 3000);
  });
  emit("routines.changed", {});
  return run;
}

export function patchRun(runId: string, patch: Partial<Run>): Run | undefined {
  let out: Run | undefined;
  runsFile.update((l) => {
    const r = l.find((x) => x.id === runId);
    if (r) {
      Object.assign(r, patch);
      out = { ...r };
    }
  });
  if (out && patch.status && ["succeeded", "failed", "timed_out", "missed", "skipped"].includes(patch.status)) {
    file.update((l) => {
      const rt = l.find((x) => x.id === out!.routineId);
      if (rt) rt.lastResult = { status: out!.status, at: now(), summary: (out!.result ?? out!.error ?? "").slice(0, 300) };
    });
  }
  emit("routines.changed", {});
  return out;
}

/** Script bookkeeping (DanDroid's own code only). */
export function changeScript(rid: string, fn: (r: Routine) => void): Routine | undefined {
  let out: Routine | undefined;
  file.update((l) => {
    const r = l.find((x) => x.id === rid);
    if (!r) return;
    r.scriptInfo ??= { aiWins: 0, fails: 0 };
    fn(r);
    out = { ...r };
  });
  emit("routines.changed", {});
  return out;
}

export function markRoutineRan(rid: string) {
  file.update((l) => {
    const r = l.find((x) => x.id === rid);
    if (r) r.lastRunAt = now();
  });
}

export function historySummary(routineId: string) {
  const recent = listRuns(routineId, 20);
  const count = (s: RunStatus) => recent.filter((r) => r.status === s).length;
  return { last20: { succeeded: count("succeeded"), failed: count("failed") + count("timed_out"), missed: count("missed"), skipped: count("skipped") }, lastStatus: recent[0]?.status ?? null };
}

/** Everything about a routine, for the screen and the routine_list tool. */
export function routineDetails(r: Routine) {
  return {
    id: r.id,
    title: r.title,
    prompt: r.prompt,
    botId: r.botId,
    schedule: r.schedule,
    scheduleText: describeSchedule(r.schedule),
    enabled: r.enabled,
    nextRunAt: r.nextRunAt ?? null,
    lastRunAt: r.lastRunAt ?? null,
    lastResult: r.lastResult ?? null,
    history: historySummary(r.id),
    retry: r.retry,
    timeoutMinutes: r.timeoutMinutes,
    deadline: r.deadline ?? null,
    endsAt: r.endsAt || null,
    failStreak: failStreak(r.id).count,
    system: r.system ?? null,
    mode: r.script && r.mode === "script" ? "script" : "ai",
    script: r.script ?? null,
    forceAi: !!r.forceAi,
    paused: !r.forceAi && !r.scriptInfo?.notScriptable && !!(r.scriptInfo?.locked || r.scriptInfo?.tries || r.scriptInfo?.pending),
    runLine: r.forceAi ? "Runs by AI: you chose this" :
      !r.system && alwaysAi(r) ? `Runs by AI: ${alwaysAi(r)}` :
      r.scriptInfo?.notScriptable ? (r.scriptInfo.note?.startsWith("Runs by AI: ") ? r.scriptInfo.note : "Runs by AI: needs judgement") :
      r.scriptInfo?.locked || r.scriptInfo?.tries || r.scriptInfo?.pending ? repairLine(r.scriptInfo.nextTry) :
      r.mode === "script" && r.script ? "Runs by saved code, no AI" : "Runs by AI",
    scriptNote: r.scriptInfo?.note ?? null,
    scriptRunsThisWeek: scriptRunsThisWeek(r.id),
  };
}

/** Runs that did their job with a saved script (no AI) in the last 7 days. */
export function scriptRunsThisWeek(routineId?: string): number {
  const since = Date.now() - 7 * 86_400_000;
  return runsFile.get().filter((r) => r.via === "script" && r.status === "succeeded" && (!routineId || r.routineId === routineId) && new Date(r.finishedAt ?? r.queuedAt).getTime() >= since).length;
}
