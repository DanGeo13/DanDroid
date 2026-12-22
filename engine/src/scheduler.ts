import { countSaved } from "./usage-ledger.ts";
import { advance, failStreak, getRoutine, getRun, listRoutines, listRuns, addRun, patchRun, changeScript, markRoutineRan, updateRoutine, type Routine, type Run } from "./routines.ts";
import { logAction } from "./process-log.ts";
import { currentRunTags, onTurnEnd, onTurnStart, sendToBot, stopBot, stopCurrentTurn, stopQueued } from "./agent.ts";
import { getBot } from "./bots.ts";
import { notifyUser, onAlert, type Alert } from "./notify.ts";
import { describeSchedule, inWindow, withTimeZone } from "./schedule.ts";
import { clip } from "./util.ts";
import { shortenInstructions } from "./request-size.ts";
import { afterAiRun, checkPending, outageLasted, runScript, safeAlert, scriptFailed, scriptSucceeded, usesScript } from "./routine-scripts.ts";
import { OUTAGE_WAITS, TemporaryFailure } from "./task-code/failure.ts";
import { automationTokensToday, check, consentFor, decisionEventSeen, guardsOn, inQuiet, policy, rememberDecisionEvent } from "./proactive/policy.ts";
import { linkDecision, recordDecision, recordResponse } from "./proactive/decisions.ts";
import { requestBoundApproval, requestNeed, settle } from "./approvals.ts";
import { decide, decisionPrefs, type Mode } from "./decision/manager.ts";
import { CONTEXT_MAX_AGE, decisionContext, routineFacts } from "./decision/context.ts";
import { feature } from "./features.ts";
import { createHash } from "node:crypto";

/**
 * Runs routines reliably:
 *  - one run at a time per routine (locking), never the same occurrence twice;
 *  - a run is "queued" until the bot starts it, "running" while it works, and
 *    only "succeeded" when the bot actually finished without an error;
 *  - timeouts and hard deadlines, retries after failures;
 *  - missed runs (phone off, app closed) are caught up once or skipped;
 *  - after a restart, interrupted runs are marked failed and retried.
 */
const GRACE_MS = 3 * 60_000;
/** Failures in a row after which a routine is reported once as "keeps failing" and then quietly. */
export const KEEPS_FAILING = 3;
const timers = new Map<string, NodeJS.Timeout>();
const active = new Map<string, string>(); // routineId -> runId
const recentAlertKeys = new Map<string, number>();

function lockedBy(routineId: string) {
  const runId = active.get(routineId);
  if (!runId) return null;
  const run = getRun(runId);
  if (!run || !["queued", "running"].includes(run.status)) {
    active.delete(routineId);
    return null;
  }
  return run;
}

/** Local time today at "HH:MM" in the routine's zone. */
function deadlineFor(r: Routine, from: Date): Date | null {
  if (!r.deadline) return null;
  const [h, m] = r.deadline.split(":").map(Number);
  return withTimeZone(r.schedule.timeZone, () => new Date(from.getFullYear(), from.getMonth(), from.getDate(), h, m));
}

function promptFor(r: Routine, run: Run, extra = "") {
  const bits = [
    shortenInstructions(r.prompt),
    r.schedule.conditions ? `\nOnly act if this condition holds: ${r.schedule.conditions}. If it doesn't, reply "Condition not met" and stop.` : "",
    extra,
    `\n(This is your routine "${r.title}" — ${describeSchedule(r.schedule)}. Run ${run.id}, attempt ${run.attempt}. The person is probably not watching: if there's something they should know, use notify_user; otherwise reply briefly with what you did.)`,
  ];
  return bits.join("\n");
}

export function execute(r: Routine, key: string, trigger: Run["trigger"], opts: { attempt?: number; scheduledFor?: string; extra?: string; again?: boolean; scriptRetry?: number } = {}): Run | null {
  if (!getBot(r.botId)) return null;
  const bySavedScript = usesScript(r, trigger, opts.again);
  // An alert's text stays with its run, so a retry still knows what happened.
  const extra = r.schedule.kind === "alert" && opts.extra ? safeAlert(opts.extra) : undefined;
  // Never the same occurrence twice (retries reuse the key on purpose).
  if (trigger !== "retry" && listRuns(r.id, 200).some((x) => x.key === key && ["queued", "running", "succeeded"].includes(x.status))) return null;
  // Guard rails for automatic starts (features.proactive.codo): consent, daily limit, AI budget, quiet hours.
  if (trigger !== "manual" && !okToStart.delete(key) && guardsOn()) {
    const why = trigger === "alert" ? "An alert matched" : trigger === "retry" ? "Retry / held run" : `Scheduled${opts.scheduledFor ? ` for ${new Date(opts.scheduledFor).toLocaleString()}` : ""}`;
    const v = check({ source: "routine", name: r.title, why, proposed: `Run the routine "${r.title}"`, kind: "routine-run", usesAi: !bySavedScript });
    const held = { routineId: r.id, botId: r.botId, key, trigger, revision: r.scriptInfo?.revision, attempt: opts.attempt ?? 1, scheduledFor: opts.scheduledFor };
    if (v.action === "block") return addRun({ ...held, status: "skipped", error: v.reason });
    if (v.action === "defer") return addRun({ ...held, status: "skipped", error: v.decision.reason, retryAt: v.until.toISOString(), extra: opts.extra });
    if (v.action === "ask") {
      const { cardId, result } = requestNeed(r.botId, { kind: "approval", title: `Run "${r.title}" now?`, detail: `${why}. You asked to approve this routine's automatic runs.` });
      linkDecision(v.decision.id, cardId);
      void result.then((res) => {
        recordResponse(cardId, res.allow ? "approved" : "rejected");
        if (!res.allow) return;
        okToStart.add(key);
        execute(r, key, trigger, opts);
      });
      return addRun({ ...held, status: "skipped", error: "Waiting for your OK." });
    }
  }
  const busy = lockedBy(r.id);
  if (busy) {
    return addRun({ routineId: r.id, botId: r.botId, key, trigger, status: "skipped", attempt: opts.attempt ?? 1, scheduledFor: opts.scheduledFor, error: `Previous run ${busy.id} was still ${busy.status}.` });
  }
  if (trigger === "alert" && extra && !r.system) changeScript(r.id, (x) => void (x.scriptInfo!.alertText = extra));
  const run = addRun({ routineId: r.id, botId: r.botId, key, trigger, status: "queued", attempt: opts.attempt ?? 1, scheduledFor: opts.scheduledFor, via: bySavedScript ? "script" : "ai",
    revision: r.scriptInfo?.revision, ...(extra ? { extra } : {}), ...(opts.scriptRetry ? { scriptRetry: opts.scriptRetry } : {}) });
  active.set(r.id, run.id);
  markRoutineRan(r.id);
  // Timeout: the routine's limit or its hard deadline, whichever comes first.
  const started = new Date();
  let limit = started.getTime() + (r.timeoutMinutes ?? 15) * 60_000;
  const dl = deadlineFor(r, started);
  if (dl && dl.getTime() > started.getTime()) limit = Math.min(limit, dl.getTime());
  timers.set(
    run.id,
    setTimeout(() => timedOut(run.id), Math.max(1000, limit - started.getTime())),
  );
  if (bySavedScript) {
    void runBySavedScript(r, run, opts.extra);
    return run;
  }
  sendToBot(r.botId, promptFor(r, run, opts.extra), `routine: ${r.title}`, [], run.id);
  return run;
}

/** Occurrences you approved (or that already passed the guard rails): they start without asking again. */
const okToStart = new Set<string>();

/**
 * Runs the saved script (no AI). A service being down is not the script's fault: the same script is tried again a little
 * later. Only when the script itself is broken does this run fall back to the AI, once.
 */
async function runBySavedScript(r: Routine, run: Run, extra?: string) {
  patchRun(run.id, { status: "running", startedAt: new Date().toISOString() });
  try {
    const text = await runScript(r, undefined, r.schedule.kind === "alert" ? extra : undefined, () => getRun(run.id)?.status === "running", nextTryAt(r, run) === null);
    if (getRun(run.id)?.status !== "running") return; // stopped meanwhile (e.g. timed out)
    scriptSucceeded(r.id);
    finish(run.id, "succeeded", text);
  } catch (e) {
    if (getRun(run.id)?.status !== "running") return;
    if (e instanceof TemporaryFailure && (tryAgainLater(r, run) || !outageLasted(r.id)))
      return finish(run.id, "failed", "A website or service it needs wasn't available.", true);
    const note = scriptFailed(r.id, (e as Error).message);
    patchRun(run.id, { via: "ai", note, status: "queued", startedAt: undefined });
    try {
      sendToBot(r.botId, promptFor(r, run, extra), `routine: ${r.title}`, [], run.id);
    } catch (err) {
      finish(run.id, "failed", `${note}. ${(err as Error).message}`);
    }
  }
}

/** When the same saved script may run again after an outage: in 1, 5, then 15 minutes. Null when there are no tries left. */
function nextTryAt(r: Routine, run: Run): number | null {
  const wait = OUTAGE_WAITS[run.scriptRetry ?? 0];
  if (!wait) return null;
  const at = Date.now() + wait * 60_000;
  return (deadlineFor(r, new Date(run.queuedAt))?.getTime() ?? Infinity) <= at ? null : at;
}

function tryAgainLater(r: Routine, run: Run): boolean {
  const at = nextTryAt(r, run);
  if (at === null) return false;
  patchRun(run.id, { retryAt: new Date(at).toISOString(), scriptRetry: (run.scriptRetry ?? 0) + 1, note: "Trying the saved code again soon (no AI)." });
  return true;
}

/** Built-in routines can say a "successful" run didn't actually do its job. */
const validators = new Map<string, (run: Run) => string | null>();
export const addRunValidator = (system: string, fn: (run: Run) => string | null) => validators.set(system, fn);

function finish(runId: string, status: Run["status"], text: string, outage = false) {
  if (status === "succeeded") {
    const cur = getRun(runId);
    const rt = cur ? getRoutine(cur.routineId) : undefined;
    const problem = rt?.system ? validators.get(rt.system)?.(cur!) : null;
    if (problem) {
      status = "failed";
      text = `${problem}${text ? `\n\nBot said: ${text}` : ""}`;
    }
  }
  clearTimeout(timers.get(runId));
  timers.delete(runId);
  const run = patchRun(runId, { status, finishedAt: new Date().toISOString(), ...(status === "succeeded" ? { result: clip(text, 2000) } : { error: clip(text || status, 2000) }) });
  if (!run) return;
  if (active.get(run.routineId) === runId) active.delete(run.routineId);
  const r = getRoutine(run.routineId);
  if (!r) return;
  if (run.via === "script" && status === "succeeded" && text.trim()) countSaved("routine");
  if (outage && run.retryAt) return; // the same code runs again soon, so nothing to report yet
  const fromDecision = run.trigger === "decision" || run.trigger === "context";
  if (["succeeded", "failed", "timed_out"].includes(status)) {
    try {
      logAction({ who: run.trigger === "manual" ? "you" : "routine", by: r.title, what: `Ran the routine "${r.title}"`, why: run.trigger === "manual" ? "You ran it" : run.trigger === "alert" ? "An alert matched" : run.trigger === "retry" ? "Retry after a failure" : "Scheduled", tools: [run.via === "script" ? "Saved code (no AI)" : "AI"], outcome: status === "succeeded" ? "done" : "failed", ...(status !== "succeeded" ? { detail: clip(text || status, 200) } : {}), ...(run.startedAt ? { ms: Date.now() - Date.parse(run.startedAt) } : {}) });
    } catch {
      /* the log never breaks a run */
    }
  }
  if (!fromDecision && run.via !== "script" && ["succeeded", "failed", "timed_out"].includes(status)) void afterAiRun(r.id, status === "succeeded").catch(() => {});
  if (status === "failed" || status === "timed_out") {
    const retry = r.retry ?? { max: 1, delayMinutes: 5 };
    const late = r.deadline ? (deadlineFor(r, new Date())?.getTime() ?? Infinity) <= Date.now() + retry.delayMinutes * 60_000 : false;
    if (!fromDecision && !outage && run.attempt <= retry.max && !late) {
      patchRun(runId, { retryAt: new Date(Date.now() + retry.delayMinutes * 60_000).toISOString() });
    } else {
      const bot = getBot(r.botId);
      // Failing over and over: say so ONCE, plainly, with the reason, then stop repeating it (the routine keeps
      // running on its schedule, and a success ends the streak).
      const streak = failStreak(r.id).count;
      if (streak > KEEPS_FAILING) return;
      if (streak === KEEPS_FAILING) {
        void notifyUser({
          title: `${bot?.emoji ?? "⚠️"} "${r.title}" keeps failing`,
          body: clip(`It has failed ${streak} times in a row. Last reason: ${text || "no details"}. I'll keep it on its schedule but stop telling you about each failure; ask me to look into it.`, 380),
          botId: r.botId,
          priority: "normal",
          type: "routine-result",
          source: r.title,
          routineId: r.id,
        });
        logAction({ who: "dandroid", by: bot?.name ?? "DanDroid", what: `Flagged "${r.title}" as failing repeatedly`, why: `${streak} failures in a row`, tools: [], outcome: "done", detail: clip(text, 200) });
        return;
      }
      void notifyUser({
        title: `${bot?.emoji ?? "⚠️"} Routine "${r.title}" ${status === "timed_out" ? "ran out of time" : "failed"}`,
        body: clip(text || "No details.", 280),
        botId: r.botId,
        priority: "normal",
        type: "routine-result",
        source: r.title,
        routineId: r.id,
      });
    }
  }
}

function timedOut(runId: string) {
  const run = getRun(runId);
  if (!run || !["queued", "running"].includes(run.status)) return;
  if (currentRunTags(run.botId).includes(runId)) stopBot(run.botId);
  finish(runId, "timed_out", "The run took too long and was stopped.");
}

/** Stop, tapped by the person: only this run. It isn't retried or reported as a failure; the routine keeps its schedule. */
export function stopRun(runId: string) {
  const run = getRun(runId);
  if (!run) throw new Error("No such run.");
  if (!["queued", "running"].includes(run.status)) return run;
  const working = currentRunTags(run.botId).includes(runId);
  finish(runId, "skipped", "Stopped by you.");
  if (!stopQueued(run.botId, runId) && working) stopCurrentTurn(run.botId);
  return getRun(runId)!;
}

/** Upon Alert routines: run when a matching alert arrives (once per event). */
const RANK = { low: 0, normal: 1, high: 2 } as const;
export function matchesAlert(r: Routine, a: Alert): boolean {
  const t = r.schedule.alert;
  if (r.schedule.kind !== "alert" || !t || !r.enabled) return false;
  if (a.routineId === r.id) return false; // never trigger itself
  if (t.type && t.type !== a.type) return false;
  if (t.source && !(a.source ?? "").toLowerCase().includes(t.source.toLowerCase())) return false;
  if (t.minPriority && RANK[a.priority] < RANK[t.minPriority]) return false;
  if (t.contains && !`${a.title}\n${a.body}`.toLowerCase().includes(t.contains.toLowerCase())) return false;
  return true;
}

export function handleAlert(a: Alert) {
  for (const r of listRoutines()) {
    if (!matchesAlert(r, a)) continue;
    const eventKey = a.eventId ?? `${a.type}|${a.source}|${a.title}|${a.body}`.slice(0, 500);
    const k = `${r.id}|${eventKey}`;
    const ttl = (r.schedule.alert?.dedupeMinutes ?? 60) * 60_000;
    const seen = recentAlertKeys.get(k);
    if (seen && Date.now() - seen < ttl) continue;
    recentAlertKeys.set(k, Date.now());
    execute(r, `alert@${eventKey}`, "alert", { extra: `\nThe alert that started this:\nType: ${a.type}\nFrom: ${a.source ?? "?"}\nPriority: ${a.priority}\nTitle: ${a.title}\n${a.body}` });
  }
  for (const [k, t] of recentAlertKeys) if (Date.now() - t > 24 * 3600_000) recentAlertKeys.delete(k);
}

export function runRoutineNow(rid: string, extra?: string): Run {
  const r = getRoutine(rid);
  if (!r) throw new Error("No such routine");
  const run = execute(r, `manual@${new Date().toISOString()}`, "manual", extra ? { extra } : {});
  if (!run) throw new Error("Couldn't start it (its bot is missing).");
  return run;
}

function decisionEligible(r: Routine, mode: Mode, at: Date) {
  const { schedule: s } = r;
  if (!r.enabled || !s.decision || mode === "disabled" || !getBot(r.botId) || lockedBy(r.id)) return false;
  if (s.kind !== "decision" && s.kind !== "context") return false;
  if (s.kind === "context" && mode === "assisted") return false;
  if (mode !== "advisory" && s.decision.allowed !== true) return false;
  return withTimeZone(s.timeZone, () => inWindow(at, s.window));
}

let checkingDecisions = false;
let lastDecisionCheck = -Infinity;
let nextDecisionRoutine = 0;

/** Evaluate opted-in routines on the existing check-in cadence, including manual check-ins. */
export async function checkDecisionRoutines() {
  const clock = Date.now();
  const prefs = decisionPrefs();
  if (checkingDecisions || !feature("proactive.heartbeats") || prefs.mode === "disabled" || clock - lastDecisionCheck < 15 * 60_000) return;
  lastDecisionCheck = clock;
  checkingDecisions = true;
  try {
    const candidates = listRoutines().filter((r) => decisionEligible(r, prefs.mode, new Date(clock)));
    let asked = 0;
    for (let i = 0; i < candidates.length && asked < 4; i++) {
      const r = candidates[(nextDecisionRoutine + i) % candidates.length];
      const { kind, decision: trigger } = r.schedule;
      if ((kind !== "decision" && kind !== "context") || !trigger) continue;
      const revision = r.updatedAt;
      const eventKey = (id: string) => `decision@${createHash("sha256").update(JSON.stringify([r.id, trigger.source, id])).digest("hex")}`;
      const observedAt = Date.now();
      const fact = routineFacts(trigger.source, r.id, observedAt).find((item) => {
        const oldEnough = kind !== "context" || observedAt - item.at >= (trigger.minAgeMinutes ?? 0) * 60_000;
        return oldEnough && !decisionEventSeen(eventKey(item.id), observedAt);
      });
      if (!fact) continue;
      asked++;
      const context = decisionContext(fact, observedAt);
      const answer = await decide({
        kind: "routine-trigger",
        state: context.state,
        question: trigger.question,
        options: [
          { key: "skip", description: "This fact does not call for the routine." },
          { key: "start", description: "This fact calls for the routine." },
        ],
        fallback: "skip",
      }, { source: "routine-check-in" });
      const at = new Date();
      const key = eventKey(fact.id);
      const mode = decisionPrefs().mode;
      const current = () => {
        const latest = getRoutine(r.id);
        const now = new Date();
        return latest && latest.updatedAt === revision && decisionPrefs().mode === mode && feature("proactive.heartbeats")
          && decisionEligible(latest, mode, now) && routineFacts(trigger.source, r.id, now.getTime()).some((item) => item.id === fact.id)
          ? latest : undefined;
      };
      const latest = current();
      if (!latest || mode !== prefs.mode || answer.fallback) continue;
      const decision = { routineId: r.id, eventKey: key, expiresAt: context.expiresAt, eventExpiresAt: fact.at + CONTEXT_MAX_AGE, allowed: trigger.allowed === true, advisory: mode === "advisory" };
      if (answer.key !== "start") {
        rememberDecisionEvent(decision, at.getTime(), false);
        continue;
      }
      const verdict = check({
        source: "routine", name: latest.title,
        why: fact.source === "routine-failure" ? "A routine did not finish successfully" : "An approval is waiting",
        proposed: `Start "${latest.title}"`, kind: "routine-run", usesAi: true, decision,
      }, at);
      if (verdict.action === "block" || verdict.action === "defer") continue;
      if (verdict.action === "suggest") {
        if (consentFor("notify") === "auto") await notifyUser({
          title: `Suggested routine: ${latest.title}`, body: verdict.decision.why, type: "decision-suggestion",
          source: "Decision Intelligence", eventId: key, skipRoutineTriggers: true,
        });
        continue;
      }

      const start = () => {
        const eligible = current();
        const now = new Date();
        if (!eligible || context.expiresAt <= now.getTime() || consentFor("routine-run") === "never" || inQuiet(now) || automationTokensToday(now) >= policy().dailyTokenBudget) return false;
        okToStart.add(key);
        try {
          const run = execute(eligible, key, kind);
          return Boolean(run && run.status !== "skipped");
        } finally {
          okToStart.delete(key);
        }
      };
      if (verdict.action === "run") {
        start();
        continue;
      }
      const { cardId, result } = requestBoundApproval(latest.botId, `Start "${latest.title}"?`,
        "Decision Intelligence suggested this routine during a check-in. This request expires when the facts age out.",
        { toolLabel: "Decision Intelligence", skipRoutineTriggers: true });
      let expired = false;
      const expiry = setTimeout(() => {
        expired = true;
        settle(cardId, { allow: false });
      }, Math.max(0, context.expiresAt - Date.now()));
      expiry.unref?.();
      linkDecision(verdict.decision.id, cardId);
      void result.then((response) => {
        clearTimeout(expiry);
        recordResponse(cardId, expired ? "expired" : response.allow ? "approved" : "rejected");
        if (response.allow && !start()) recordDecision({
          source: "routine", name: latest.title, why: "The routine or its facts changed before approval.",
          proposed: `Start "${latest.title}"`, kind: "routine-run", outcome: "blocked-decision",
        });
      });
    }
    if (candidates.length) nextDecisionRoutine = (nextDecisionRoutine + Math.max(asked, 1)) % candidates.length;
  } finally {
    checkingDecisions = false;
  }
}

/** Called every 30 s and when the phone wakes the engine. */
export function tick(at = new Date()) {
  // Watches with an end date stop by themselves (paused, not deleted), with one note to say so.
  for (const r of listRoutines()) {
    if (!r.enabled || !r.endsAt || Date.parse(r.endsAt) > at.getTime()) continue;
    updateRoutine(r.id, { enabled: false });
    void notifyUser({ title: `"${r.title}" has ended`, body: `It was set to stop on ${new Date(r.endsAt).toLocaleDateString()}. It's paused, not deleted: ask to start it again if you still need it.`, botId: r.botId, type: "routine-result", source: r.title, routineId: r.id });
    logAction({ who: "routine", by: r.title, what: `Stopped "${r.title}" on its end date`, why: "Its end date was reached", tools: [], outcome: "done" });
  }
  for (const r of listRoutines()) {
    if (!r.enabled || !r.nextRunAt || !r.nextKey) continue;
    const due = new Date(r.nextRunAt);
    if (due > at) continue;
    const late = at.getTime() - due.getTime();
    if (late <= GRACE_MS) {
      execute(r, r.nextKey, "schedule", { scheduledFor: r.nextRunAt });
    } else {
      // Missed (phone asleep, app closed, restart). Catch up once if allowed and not too late.
      const policy = r.schedule.missedPolicy ?? "run-once";
      const tooLate = late > (r.schedule.catchUpHours ?? 12) * 3600_000 || (r.deadline && (deadlineFor(r, at)?.getTime() ?? Infinity) <= at.getTime());
      if (policy === "run-once" && !tooLate) execute(r, r.nextKey, "catch-up", { scheduledFor: r.nextRunAt, extra: `\n(This run was due at ${due.toLocaleString()} but the phone missed it; it's running late.)` });
      else {
        addRun({ routineId: r.id, botId: r.botId, key: r.nextKey, trigger: "schedule", status: "missed", attempt: 1, scheduledFor: r.nextRunAt, error: tooLate ? "Missed and too late to catch up." : "Missed (set to skip missed runs)." });
        if (r.deadline) void notifyUser({ title: `Routine "${r.title}" was missed`, body: `It was due ${due.toLocaleString()} and couldn't run before its deadline.`, botId: r.botId, type: "routine-result", source: r.title, routineId: r.id });
      }
    }
    advance(r.id, at);
  }
  // Retries that are due.
  for (const run of listRuns(undefined, 300)) {
    if (!run.retryAt || run.retried || new Date(run.retryAt) > at) continue;
    patchRun(run.id, { retried: true });
    const r = getRoutine(run.routineId);
    if (!r?.enabled) continue;
    const held = run.status === "skipped"; // quiet hours: it hasn't run yet
    const again = held || run.via === "script";
    // The job was changed, or a newer run has already taken over: don't repeat the old one.
    if (again && (run.revision !== r.scriptInfo?.revision || (!held && listRuns(r.id, 50).some((x) => x.key !== run.key && x.queuedAt > run.queuedAt && x.status !== "skipped" && r.schedule.kind !== "alert")))) continue;
    execute(r, run.key, "retry", { attempt: run.attempt + 1, scheduledFor: run.scheduledFor, again, scriptRetry: run.scriptRetry, ...(run.extra ? { extra: run.extra } : {}) });
  }
  void checkPending().catch(() => {});
}

/** After a restart: runs that were in progress are marked failed (and retried if allowed). */
export function recoverAfterRestart() {
  for (const run of listRuns(undefined, 300)) {
    if (run.status === "queued" || run.status === "running") finish(run.id, "failed", "DanDroid restarted during this run.");
  }
}

/** Follows each run: "running" when the bot starts it, a final status when it ends. */
function listen() {
  onTurnStart((_botId, tags) => {
    for (const t of tags) {
      const run = getRun(t);
      if (run?.status === "queued") patchRun(t, { status: "running", startedAt: new Date().toISOString() });
    }
  });
  onTurnEnd((_botId, reply, info) => {
    for (const t of info?.tags ?? []) {
      const run = getRun(t);
      if (!run || !["queued", "running"].includes(run.status)) continue;
      if (info?.provider) patchRun(t, { provider: info.provider });
      finish(t, info.aborted || info.failed ? "failed" : "succeeded", info.aborted ? "Stopped before it finished." : reply);
    }
  });
}

let started = false;
export function startScheduler() {
  if (started) return;
  started = true;
  listen();
  recoverAfterRestart();
  onAlert(handleAlert);
  setInterval(() => tick(), 30_000);
  tick();
}
