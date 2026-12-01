import * as improve from "./improve.ts";
import * as routines from "./routines.ts";
import * as log from "./job-log.ts";
import type { Proposal } from "./improve.ts";
import type { Routine, Run } from "./routines.ts";
import { describeSchedule } from "./schedule.ts";
import { now } from "./util.ts";
import { engineVersions } from "./selfupdate.ts";

/**
 * The Jobs view: one read-only place to see cloud builds, improvement requests,
 * approved changes and routine runs. It only READS the existing records.
 * Looking never approves, installs, retries, resumes, pauses, reschedules or
 * completes anything. The only things it can write are its own flags
 * ("On hold", "Verified"), which change nothing else.
 */
export type Group = "in_progress" | "active" | "on_hold" | "finished";
export type JobKind = "build" | "improvement" | "approved-change" | "routine" | "routine-run";

export interface JobAction {
  /** What the person needs to do, in plain words. */
  text: string;
  /** Where the existing action lives. Approval checks stay where they are: this only links there. */
  screen: "improve" | "routines" | "jobs";
  /** The Improvements card to open. */
  improvementId?: string;
  /** The existing endpoint that does it (with its existing checks), for reference. */
  endpoint?: string;
  approvalCheck: boolean;
}

export interface JobAttempt {
  id: string;
  number?: number;
  label: string;
  status: "running" | "succeeded" | "failed" | "cancelled" | "other" | "unknown";
  startedAt?: string;
  endedAt?: string;
  detail?: string;
  trigger?: string;
  prUrl?: string;
  runUrl?: string;
  onHold?: boolean;
  /** "ledger" = recorded as it happened; "record" = imported from an existing build record. */
  source: "ledger" | "record" | "run";
}

export interface Job {
  key: string;
  kind: JobKind;
  type: string;
  name: string;
  id: string;
  group: Group;
  /** "Active · Ready to install", "On hold", "In progress" … */
  label: string;
  /** The source's own recorded status word. */
  recordedStatus: string;
  stage?: string;
  lastUpdate: string | null;
  lastChecked: string | null;
  stale: boolean;
  staleNote?: string;
  needsAction: boolean;
  nextAction: JobAction | null;
  /** Said plainly when nothing is needed. */
  nothingNeeded?: string;
  outcome?: string;
  questions?: string;
  hold?: { reason: string; at: string };
  /** In progress only: a real start time, and plain words instead of guesses. */
  startedAt?: string;
  progress?: string;
  eta?: string;
  /** The Improvements card this job belongs to (and its attempts), both ways. */
  improvementId?: string;
  improvementIds?: string[];
  attempts: JobAttempt[];
  routine?: { enabled: boolean; lastRunAt: string | null; nextRunAt: string | null; lastResult: { status: string; at: string; summary: string } | null; schedule: string };
}

/** A build checked more recently than this counts as "current evidence". */
export const FRESH_MS = 10 * 60_000;

export interface JobsInput {
  proposals: Proposal[];
  routines: Routine[];
  runs: Run[];
  ledger: ReturnType<typeof log.ledger>;
}

const ms = (iso?: string | null) => (iso ? new Date(iso).getTime() : NaN);
const latest = (...l: (string | undefined | null)[]) => l.filter((x): x is string => !!x && !isNaN(ms(x))).sort((a, b) => ms(b) - ms(a))[0] ?? null;

function attemptLabel(a: log.Attempt["outcome"]): string {
  return a === "succeeded" ? "Build succeeded" : a === "failed" ? "Failed" : a === "cancelled" ? "Cancelled" : a === "needed-answers" ? "Asked for answers" : "";
}

/** Attempts of a card's build: the ledger's, or one imported from the build record when the ledger has none. */
function proposalAttempts(p: Proposal, L: JobsInput["ledger"], buildRunning: boolean, stale: boolean): JobAttempt[] {
  const recs = L.attempts.filter((a) => a.parentId === p.id);
  const out: JobAttempt[] = recs.map((a, i) => {
    const open = !a.endedAt;
    const isLast = i === recs.length - 1;
    const label = a.outcome ? attemptLabel(a.outcome) : open && isLast && buildRunning ? (stale ? "Last known: running" : "Running") : "Ended — outcome not recorded";
    const status: JobAttempt["status"] = a.outcome === "succeeded" ? "succeeded" : a.outcome === "failed" ? "failed" : a.outcome === "cancelled" ? "cancelled" : a.outcome === "needed-answers" ? "other" : open && isLast && buildRunning ? "running" : "unknown";
    return { id: a.id, number: a.number, label, status, startedAt: a.startedAt, endedAt: a.endedAt, detail: a.detail, prUrl: a.prUrl, runUrl: a.runUrl, source: "ledger" as const };
  });
  if (!out.length && p.build) {
    // Only what the build record itself supports: a failed card failed, a card with a pull request was built, a dismissed one was cancelled.
    const b = p.build;
    let status: JobAttempt["status"] = "unknown";
    let label = "Outcome not recorded";
    if (p.status === "building") (status = "running"), (label = stale ? "Last known: running" : "Running");
    else if (p.status === "failed") (status = "failed"), (label = "Failed");
    else if (p.status === "declined") (status = "cancelled"), (label = "Cancelled");
    else if (b.prNumber) (status = "succeeded"), (label = "Build succeeded");
    out.push({ id: `${p.id}#${b.attempt ?? 1}`, number: b.attempt ?? 1, label, status, startedAt: b.startedAt, endedAt: p.status === "building" ? undefined : p.decidedAt, detail: p.status === "building" ? undefined : p.result, prUrl: b.prUrl, runUrl: b.runUrl, source: "record" });
  }
  return out;
}

function proposalJob(p: Proposal, I: JobsInput, nowMs: number): Job {
  const L = I.ledger;
  const hold = L.holds.find((h) => h.key === `imp:${p.id}`);
  const check = L.checks[p.id];
  const isBuild = p.area === "code" || !!p.build;
  const type = isBuild ? "Cloud build" : ["applying", "applied", "failed"].includes(p.status) && p.decidedAt ? "Approved change" : "Improvement request";
  const kind: JobKind = isBuild ? "build" : type === "Approved change" ? "approved-change" : "improvement";
  const checkedAt = check?.at ?? null;
  const checkFailedLater = !!check?.errorAt && (!check.at || ms(check.errorAt) >= ms(check.at));
  // "Running" needs current evidence: a recent successful check, with nothing failing since.
  const fresh = !!checkedAt && nowMs - ms(checkedAt) <= FRESH_MS && !checkFailedLater;
  const ask = (text: string, endpoint: string | undefined, approvalCheck = true): JobAction => ({ text, screen: "improve", improvementId: p.id, endpoint, approvalCheck });

  const j: Job = {
    key: `imp:${p.id}`,
    kind,
    type,
    name: p.title,
    id: p.id,
    group: "active",
    label: "Active",
    recordedStatus: p.status,
    lastUpdate: latest(p.decidedAt, p.build?.startedAt, p.createdAt),
    lastChecked: isBuild && p.status === "building" ? checkedAt : now(),
    stale: false,
    needsAction: false,
    nextAction: null,
    improvementId: p.id,
    attempts: [],
  };
  const stage = p.build?.progress;
  let buildRunning = false;
  switch (p.status) {
    case "waiting":
      Object.assign(j, { label: "Active · Queued", nothingNeeded: `Nothing needed yet — it will be shown on ${p.showFrom}.` });
      break;
    case "shown":
      if (p.build?.prNumber) {
        Object.assign(j, { label: "Active · Ready to install", needsAction: true, outcome: "Build succeeded — every test passed. Not installed yet.", nextAction: ask("Tap Install on its card in Improvements (DanDroid restarts with it; you can roll back).", `POST /api/improve/${p.id}/approve`) });
      } else {
        Object.assign(j, { label: "Active · Needs approval", needsAction: true, nextAction: ask("Approve, postpone or dismiss it on its card in Improvements.", `POST /api/improve/${p.id}/approve`) });
        if (p.result) j.outcome = p.result;
      }
      break;
    case "building":
      buildRunning = true;
      j.stage = stage;
      j.startedAt = p.build?.startedAt;
      if (p.build?.questions) {
        Object.assign(j, { label: "Active · Needs your answer", needsAction: true, questions: p.build.questions, nextAction: ask("Answer the questions: type them under “Building in the cloud” in Improvements, or tell Improver in its chat.", `POST /api/improve/${p.id}/answer`, false) });
      } else if (fresh) {
        Object.assign(j, { group: "in_progress", label: "In progress", progress: "Progress unavailable", eta: "ETA unavailable", nothingNeeded: "Nothing needed from you." });
      } else {
        j.stale = true;
        j.label = "Active · Status unknown";
        j.staleNote = `Last known state: building${stage ? ` (${stage})` : ""}. ${checkedAt ? `Last checked ${checkedAt}.` : "Not checked yet."} ${checkFailedLater ? `The last check failed${check?.errorAt ? ` at ${check.errorAt}` : ""}${check?.error ? `: ${check.error}` : ""}. ` : ""}It may or may not still be running.`.trim();
        j.nothingNeeded = "Nothing needed from you yet.";
      }
      break;
    case "applying":
      Object.assign(j, { label: "Active · Improver is working on it", nothingNeeded: "Nothing needed from you unless Improver asks in its chat." });
      break;
    case "applied":
      if (p.build?.prNumber) {
        if (L.verified[p.id]) Object.assign(j, { group: "finished", label: "Finished · Verified", outcome: `Installed, then you marked it verified (${L.verified[p.id]}).` });
        else Object.assign(j, { label: "Active · Installed — verification pending", needsAction: true, outcome: p.result ?? "Installed.", nextAction: { text: "Check the change works on your phone, then tap “Mark verified” here.", screen: "jobs", improvementId: p.id, endpoint: `POST /api/jobs/${p.id}/verified`, approvalCheck: false } });
      } else Object.assign(j, { group: "finished", label: "Finished · Completed", outcome: p.result });
      break;
    case "failed":
      Object.assign(j, { group: "finished", label: "Finished · Failed", outcome: p.result });
      break;
    case "declined":
    case "expired":
      Object.assign(j, { group: "finished", label: "Finished · Cancelled", outcome: p.result ?? (p.status === "expired" ? "Expired." : "Dismissed.") });
      break;
  }
  j.attempts = proposalAttempts(p, L, buildRunning, j.stale);
  if (hold) {
    j.hold = { reason: hold.reason, at: hold.at };
    j.nothingNeeded = undefined;
    j.group = "on_hold";
    j.label = "On hold";
    j.needsAction = false;
    // The card still needs its decision: the link stays, but monitoring does nothing with it.
  }
  return j;
}

const RUN_WORDS: Record<string, [string, JobAttempt["status"]]> = {
  queued: ["Queued", "other"],
  running: ["Running", "running"],
  succeeded: ["Succeeded", "succeeded"],
  failed: ["Failed", "failed"],
  timed_out: ["Timed out", "failed"],
  missed: ["Missed", "other"],
  skipped: ["Skipped", "other"],
};

function runAttempt(r: Run, holds: log.Hold[], limitMs: number, nowMs: number): JobAttempt {
  const [word, status] = RUN_WORDS[r.status] ?? [r.status, "other" as const];
  const stale = r.status === "running" && !(r.startedAt && nowMs - ms(r.startedAt) <= limitMs);
  return {
    id: r.id,
    number: r.attempt,
    label: stale ? "Last known: running" : word,
    status: stale ? "unknown" : status,
    startedAt: r.startedAt ?? r.queuedAt,
    endedAt: r.finishedAt,
    detail: r.error ?? r.result,
    trigger: r.trigger,
    onHold: holds.some((h) => h.key === `run:${r.id}`),
    source: "run",
  };
}

const runLimit = (r: Routine) => ((r.timeoutMinutes ?? 15) + 5) * 60_000;

function routineJob(r: Routine, I: JobsInput, nowMs: number): Job {
  const runs = I.runs.filter((x) => x.routineId === r.id).sort((a, b) => ms(b.queuedAt) - ms(a.queuedAt)).slice(0, 20);
  const hold = I.ledger.holds.find((h) => h.key === `routine:${r.id}`);
  const cur = runs[0];
  const j: Job = {
    key: `routine:${r.id}`,
    kind: "routine",
    type: "Routine",
    name: r.title,
    id: r.id,
    group: "active",
    label: "Active",
    recordedStatus: cur?.status ?? r.lastResult?.status ?? (r.enabled ? "scheduled" : "switched off"),
    lastUpdate: latest(r.lastResult?.at, r.lastRunAt, r.updatedAt, r.createdAt),
    lastChecked: now(),
    stale: false,
    needsAction: false,
    nextAction: null,
    improvementIds: I.proposals.filter((p) => p.routinePatch?.routineId === r.id).map((p) => p.id),
    attempts: runs.map((x) => runAttempt(x, I.ledger.holds, runLimit(r), nowMs)),
    routine: { enabled: r.enabled, lastRunAt: r.lastRunAt ?? null, nextRunAt: r.nextRunAt ?? null, lastResult: r.lastResult ?? null, schedule: describeSchedule(r.schedule) },
  };
  if (r.lastResult) j.outcome = `Last result: ${r.lastResult.status} — ${r.lastResult.summary}`;
  if (cur?.status === "running") {
    if (cur.startedAt && nowMs - ms(cur.startedAt) <= runLimit(r)) Object.assign(j, { group: "in_progress", label: "In progress", stage: "Running now", startedAt: cur.startedAt, progress: "Progress unavailable", eta: "ETA unavailable", nothingNeeded: "Nothing needed from you." });
    else Object.assign(j, { stale: true, label: "Active · Status unknown", staleNote: `Last known state: running since ${cur.startedAt ?? cur.queuedAt}, longer than its time limit. It may have stopped; the record hasn't been updated.`, nothingNeeded: "Nothing needed from you." });
  } else if (cur?.status === "queued") Object.assign(j, { label: "Active · Queued", nothingNeeded: "Nothing needed from you." });
  else if (!r.enabled) Object.assign(j, { label: "Active · Switched off", nothingNeeded: "Nothing needed. It runs again when you switch it on in Routines." });
  else if (r.nextRunAt) Object.assign(j, { label: "Active · Scheduled", nothingNeeded: `Nothing needed. Next run ${r.nextRunAt}.` });
  else Object.assign(j, { label: "Active · Waiting for its trigger", nothingNeeded: "Nothing needed." });
  if (hold) Object.assign(j, { hold: { reason: hold.reason, at: hold.at }, group: "on_hold", label: "On hold", nothingNeeded: undefined });
  return j;
}

/** A single held task (for example a manual test run): shown by itself, beside its routine. */
function runJob(run: Run, hold: log.Hold, I: JobsInput, nowMs: number): Job {
  const r = I.routines.find((x) => x.id === run.routineId);
  const a = runAttempt(run, I.ledger.holds, r ? runLimit(r) : 20 * 60_000, nowMs);
  return {
    key: `run:${run.id}`,
    kind: "routine-run",
    type: "Routine run",
    name: `${r?.title ?? "Routine"} — ${run.trigger === "manual" ? "manual test" : `${run.trigger} run`}`,
    id: run.id,
    group: "on_hold",
    label: "On hold",
    recordedStatus: run.status,
    lastUpdate: latest(run.finishedAt, run.startedAt, run.queuedAt),
    lastChecked: now(),
    stale: false,
    needsAction: false,
    nextAction: null,
    hold: { reason: hold.reason, at: hold.at },
    outcome: run.status === "queued" || run.status === "running" ? undefined : `Recorded: ${a.label}${a.detail ? ` — ${a.detail}` : ""}`,
    attempts: [a],
    ...(r ? { routine: { enabled: r.enabled, lastRunAt: r.lastRunAt ?? null, nextRunAt: r.nextRunAt ?? null, lastResult: r.lastResult ?? null, schedule: describeSchedule(r.schedule) } } : {}),
  };
}

const ORDER: Record<Group, number> = { in_progress: 0, active: 1, on_hold: 2, finished: 3 };

export function buildJobs(I: JobsInput, nowMs = Date.now()): Job[] {
  const jobs: Job[] = [];
  for (const p of I.proposals) jobs.push(proposalJob(p, I, nowMs));
  for (const r of I.routines) jobs.push(routineJob(r, I, nowMs));
  for (const h of I.ledger.holds) {
    if (!h.key.startsWith("run:")) continue;
    const run = I.runs.find((x) => x.id === h.key.slice(4));
    if (run) jobs.push(runJob(run, h, I, nowMs));
  }
  const rank = (j: Job) => (j.group === "active" && j.needsAction ? 0.5 : ORDER[j.group]);
  return jobs.sort((a, b) => rank(a) - rank(b) || ms(b.lastUpdate) - ms(a.lastUpdate));
}

export const HOLD_REASON_DEFAULT = "Paused by Dan — wait for explicit approval to resume testing";

/** Once, the first time Jobs is opened: the manual Morning Brief and Weekly Audio Overview tests are on hold. Only flags are written. */
export function seedHolds(): void {
  if (log.seededHolds()) return;
  log.finishSeeding();
  for (const r of routines.listRoutines()) {
    if (!/morning brief|weekly audio overview/i.test(r.title)) continue;
    const run = routines.listRuns(r.id, 50).find((x) => x.trigger === "manual");
    if (run && !log.holdFor(`run:${run.id}`)) log.setHold(`run:${run.id}`, HOLD_REASON_DEFAULT);
  }
}

export function currentInput(): JobsInput {
  return { proposals: improve.listProposals(), routines: routines.listRoutines(), runs: routines.listRuns(undefined, 1000), ledger: log.ledger() };
}

export function overview(nowMs = Date.now()) {
  seedHolds();
  const jobs = buildJobs(currentInput(), nowMs);
  return {
    checkedAt: new Date(nowMs).toISOString(),
    jobs,
    counts: {
      in_progress: jobs.filter((j) => j.group === "in_progress").length,
      needs_action: jobs.filter((j) => j.needsAction && j.group !== "on_hold").length,
      on_hold: jobs.filter((j) => j.group === "on_hold").length,
      finished: jobs.filter((j) => j.group === "finished").length,
    },
    versions: engineVersions(),
  };
}

/** Where a hold may be placed: a card, a routine, or one routine run. Only the flag is stored. */
export function holdTarget(key: string): boolean {
  const [kind, rest] = [key.slice(0, key.indexOf(":")), key.slice(key.indexOf(":") + 1)];
  if (kind === "imp") return !!improve.getProposal(rest);
  if (kind === "routine") return !!routines.getRoutine(rest);
  if (kind === "run") return !!routines.getRun(rest);
  return false;
}

export function hold(key: string, reason: string) {
  if (!holdTarget(key)) throw new Error("There's no such job.");
  return log.setHold(key, reason);
}

/** Removes the flag only. Never starts a run, resumes or edits a routine or build. */
export function clearHold(key: string) {
  if (!log.clearHold(key)) throw new Error("That job isn't on hold.");
  return { ok: true };
}

/** You confirm a change you installed works. Only a flag; the card and builds are untouched. */
export function verify(pid: string) {
  const p = improve.getProposal(pid);
  if (!p || p.status !== "applied" || !p.build?.prNumber) throw new Error("Only an installed program change can be marked verified.");
  log.markVerified(pid);
  return { ok: true };
}
