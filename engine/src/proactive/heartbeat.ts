import { collection } from "../store.ts";
import { clip, errorText, now } from "../util.ts";
import { feature } from "../features.ts";
import { notifyUser } from "../notify.ts";
import { pendingCards, requestNeed } from "../approvals.ts";
import { listBots } from "../bots.ts";
import { listRuns as routineRuns, getRoutine, failStreak } from "../routines.ts";
import { listRuns as workflowRuns } from "../workflow/runner.ts";
import { pendingItems } from "../workflow/approvalQueue.ts";
import { check, policy } from "./policy.ts";
import { linkDecision, recordResponse } from "./decisions.ts";
import { TASKS } from "../decision/tasks.ts";
import type { Result } from "../decision/decide.ts";

/**
 * Check-ins (features.proactive.heartbeats): every N minutes (default 15). A check-in can also evaluate Decision Intelligence routines.
 * Looks at:
 *   - unread mail (Gmail, if connected): new unread since the last check-in
 *   - your calendar: events starting within the next hour
 *   - failed automations: routine or workflow runs that failed, timed out or were missed
 *   - stale tasks: approvals and questions waiting on you for more than a day
 * Sends ONE summary only when something is new, through the guard rails (quiet hours, daily limit, consent).
 * For a failed routine it proposes "Run it again?", which always asks you first.
 */
export interface Finding {
  key: string;
  kind: "urgent" | "mail" | "calendar" | "failed" | "stale";
  line: string;
  routineId?: string;
}

type Gather = () => Promise<Finding[]>;
const state = collection<{ reported: string[]; lastAt: string; lastSummary: string; lastResult: string }>("heartbeat", { reported: [], lastAt: "", lastSummary: "", lastResult: "" });
const DAY = 86_400_000;
const KEEPS_FAILING = 3;

async function mail(): Promise<Finding[]> {
  const { listConnections, argsFor, executeTool } = await import("../composio.ts");
  const accts = (await listConnections().catch(() => [])).filter((a: any) => a.toolkit === "gmail" && a.status === "ACTIVE");
  const out: Finding[] = [];
  for (const a of accts.slice(0, 2)) {
    const args = await argsFor("GMAIL_FETCH_EMAILS", { q: { names: ["query", "q"], value: "is:unread newer_than:1d -category:promotions -category:social" }, n: { names: ["max_results", "maxResults"], value: 15 } });
    const data = await executeTool("GMAIL_FETCH_EMAILS", args, a.id);
    for (const m of (data?.messages ?? data?.data?.messages ?? data?.emails ?? []) as any[]) {
      const id = String(m.messageId ?? m.message_id ?? m.id ?? "");
      if (id) out.push({ key: `mail:${id}`, kind: "mail", line: `${clip(String(m.sender ?? m.from ?? "?").replace(/<.*>/, "").trim(), 40)}: ${clip(String(m.subject ?? "(no subject)"), 70)}` });
    }
  }
  return out;
}

async function calendar(): Promise<Finding[]> {
  const { lastDiscovery, discoverCalendars, listEvents } = await import("../calendar.ts");
  const found = lastDiscovery() ?? (await discoverCalendars().catch(() => null));
  const out: Finding[] = [];
  for (const c of (found?.calendars ?? []).slice(0, 10)) {
    try {
      for (const ev of await listEvents(c.accountId, c.calendarId, new Date(), new Date(Date.now() + 3600_000))) {
        const start = ev.start?.dateTime;
        if (!start) continue;
        out.push({ key: `cal:${ev.id}:${start}`, kind: "calendar", line: `${new Date(start).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })} ${clip(String(ev.summary ?? "Event"), 60)}${ev.location ? ` (${clip(String(ev.location), 40)})` : ""}` });
      }
    } catch {
      /* one unreadable calendar: keep going */
    }
  }
  return out;
}

async function failures(): Promise<Finding[]> {
  const since = Date.now() - DAY;
  const out: Finding[] = [];
  for (const r of routineRuns(undefined, 200)) {
    if (!["failed", "timed_out", "missed"].includes(r.status)) continue;
    if (Date.parse(r.finishedAt ?? r.queuedAt) < since || r.retryAt) continue;
    // Failing over and over: it was reported once as "keeps failing" (scheduler.ts); don't ask to re-run it each time.
    if (failStreak(r.routineId).count >= KEEPS_FAILING) continue;
    const name = getRoutine(r.routineId)?.title ?? "A routine";
    out.push({ key: `run:${r.id}`, kind: "failed", line: `"${clip(name, 50)}" ${r.status.replace("_", " ")}${r.error ? `: ${clip(r.error, 80)}` : ""}`, routineId: r.routineId });
  }
  for (const w of workflowRuns(100)) {
    if (w.status !== "failed" || Date.parse(w.endedAt ?? w.startedAt) < since) continue;
    out.push({ key: `wf:${w.id}`, kind: "failed", line: `Workflow "${clip(w.workflowId, 50)}" failed${w.error ? `: ${clip(w.error, 80)}` : ""}` });
  }
  return out;
}

async function stale(): Promise<Finding[]> {
  const old = Date.now() - DAY;
  const items = [
    ...pendingItems().filter((q) => Date.parse(q.createdAt) < old).map((q) => ({ id: q.id, title: q.title })),
    ...pendingCards().filter((c) => Date.parse(c.createdAt) < old).map((c) => ({ id: c.id, title: c.title })),
  ];
  return items.map((i) => ({ key: `stale:${i.id}:${new Date().toISOString().slice(0, 10)}`, kind: "stale", line: `Still waiting on you: ${clip(i.title, 80)}` }));
}

type Source = Exclude<Finding["kind"], "urgent">;
let gatherers: Record<Source, Gather> = { mail, calendar, failed: failures, stale };
/** Tests replace the sources. */
export const setGatherersForTests = (g: Partial<Record<Source, Gather>>) => void (gatherers = { ...gatherers, ...g });

const TITLES: Record<Finding["kind"], string> = { urgent: "Needs attention now", mail: "Unread mail", calendar: "Coming up", failed: "Didn't work", stale: "Waiting on you" };

// ---------------- Decision Intelligence: sorting new mail (switch decisions.checkinMail) ----------------

/** The most emails sorted per check-in, and how long the check-in waits for them (the rest stay as before). */
const SORT_MAX = 10;
let sortBudgetMs = 30_000;
type Sorter = (f: Finding) => Promise<Pick<Result, "key" | "fallback">>;
let sorter: Sorter = async (f) => {
  const { decide } = await import("../decision/manager.ts");
  // Only the sender and subject line, as data; the options are the fixed notification ones in tasks.ts.
  return decide(TASKS.notification({ from: "email", item: f.line }), { source: "check-in mail" });
};
/** Tests replace the decision model. */
export const setMailSorterForTests = (f: Sorter, budgetMs = 30_000) => void ((sorter = f), (sortBudgetMs = budgetMs));

/**
 * Advisory: every email still shows, with a label. Assisted/Proactive: "interrupt now" ones go to the top and make the
 * summary normal priority; "log only" ones are left out (counted). No answer, unsure or too slow: shown as before.
 */
async function sortMail(fresh: Finding[]): Promise<{ list: Finding[]; quiet: number; sorted: boolean }> {
  if (!feature("decisions.checkinMail")) return { list: fresh, quiet: 0, sorted: false };
  const { decisionPrefs } = await import("../decision/manager.ts");
  const mode = decisionPrefs().mode;
  if (mode === "disabled") return { list: fresh, quiet: 0, sorted: false };
  const mails = fresh.filter((f) => f.kind === "mail").slice(0, SORT_MAX);
  if (!mails.length) return { list: fresh, quiet: 0, sorted: false };
  const answers = new Map<string, string>();
  const ask = Promise.all(mails.map(async (f) => {
    try {
      const r = await sorter(f);
      if (!r.fallback) answers.set(f.key, r.key);
    } catch {
      /* no answer: shown as before */
    }
  }));
  let timer: NodeJS.Timeout | undefined;
  await Promise.race([ask, new Promise((res) => (timer = setTimeout(res, sortBudgetMs)))]);
  clearTimeout(timer);
  const answered = new Map(answers); // later answers (after the time limit) don't change this summary
  let quiet = 0;
  const list: Finding[] = [];
  for (const f of fresh) {
    const key = answered.get(f.key);
    if (!key || key === "later") list.push(f);
    else if (mode === "advisory") list.push({ ...f, line: key === "interrupt_now" ? `⚡ ${f.line} (looks urgent)` : `${f.line} (looks like it can wait)` });
    else if (key === "interrupt_now") list.push({ ...f, kind: "urgent" });
    else quiet++;
  }
  return { list, quiet, sorted: answered.size > 0 };
}

/** One check-in. Returns what it found and what happened. */
export async function heartbeat(at = new Date()) {
  const { checkDecisionRoutines } = await import("../scheduler.ts");
  // Check-in summaries should not wait for the phone model to load.
  void checkDecisionRoutines().catch((e) => console.error(`[heartbeat] decision routines: ${errorText(e)}`));
  const found: Finding[] = [];
  for (const [kind, g] of Object.entries(gatherers) as [Source, Gather][]) {
    try {
      found.push(...(await g()));
    } catch (e) {
      console.error(`[heartbeat] ${kind}: ${errorText(e)}`);
    }
  }
  const seen = new Set(state.get().reported);
  const fresh = found.filter((f) => !seen.has(f.key));
  const markReported = () =>
    state.update((s) => {
      s.reported.push(...fresh.map((f) => f.key));
      if (s.reported.length > 3000) s.reported.splice(0, s.reported.length - 3000);
    });
  const finish = (result: string, summary = "") => {
    state.update((s) => {
      s.lastAt = now();
      s.lastResult = result;
      if (summary) s.lastSummary = summary;
    });
    return { found: found.length, fresh: fresh.length, result, summary };
  };
  if (!fresh.length) return finish("nothing new");

  const sorted = await sortMail(fresh);
  const shown = sorted.list;
  const quietNote = sorted.quiet ? `${sorted.quiet} quieter email${sorted.quiet === 1 ? "" : "s"} left out of this summary (Decision Intelligence).` : "";
  if (!shown.length) {
    markReported();
    return finish(`kept quiet: ${quietNote}`);
  }
  const groups = (Object.keys(TITLES) as Finding["kind"][]).map((k) => [k, shown.filter((f) => f.kind === k)] as const).filter(([, l]) => l.length);
  const why = groups.map(([k, l]) => `${l.length} ${TITLES[k].toLowerCase()}`).join(", ");
  const body = groups.map(([k, l]) => `${TITLES[k]}:\n${l.slice(0, 5).map((f) => `• ${f.line}`).join("\n")}${l.length > 5 ? `\n• …and ${l.length - 5} more` : ""}`).join("\n\n") + (quietNote ? `\n\n${quietNote}` : "");

  const v = check({ source: "heartbeat", name: "Check-in", why, proposed: "Send you a check-in summary", kind: "notify" }, at);
  if (v.action === "defer") return finish(`held for quiet hours (until ${v.until.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })})`);
  markReported(); // blocked or delivered: these findings aren't repeated
  if (v.action === "block") return finish(`not sent: ${v.reason}`);
  if (v.action === "ask") {
    const owner = (listBots().find((b) => b.pinned && !b.hidden) ?? listBots()[0])?.id ?? "";
    const { cardId, result } = requestNeed(owner, { kind: "question", title: `Check-in: ${why}`, detail: body, options: ["OK"] });
    linkDecision(v.decision.id, cardId);
    void result.then((r) => recordResponse(cardId, r.allow ? "approved" : "rejected"));
  } else {
    await notifyUser({ title: `Check-in: ${why}`, body, type: "heartbeat", source: "Check-in", priority: groups.some(([k]) => k === "failed" || k === "urgent") ? "normal" : "low", eventId: `heartbeat:${at.toISOString().slice(0, 16)}` });
  }

  // Failed routines: propose running them again (always asks first).
  const reruns = [...new Set(fresh.filter((f) => f.kind === "failed" && f.routineId).map((f) => f.routineId!))].slice(0, 3);
  for (const rid of reruns) {
    const r = getRoutine(rid);
    if (!r) continue;
    const p = check({ source: "heartbeat", name: "Check-in", why: `"${r.title}" didn't work`, proposed: `Run "${r.title}" again`, kind: "rerun" }, at);
    if (p.action !== "ask" && p.action !== "run") continue;
    const { cardId, result } = requestNeed(r.botId, { kind: "approval", title: `Run "${r.title}" again?`, detail: "It didn't work last time. Approve to run it now." });
    linkDecision(p.decision.id, cardId);
    void result.then(async (res) => {
      recordResponse(cardId, res.allow ? "approved" : "rejected");
      if (!res.allow) return;
      const { runRoutineNow } = await import("../scheduler.ts");
      try {
        runRoutineNow(rid);
      } catch {
        /* the routine was removed meanwhile */
      }
    });
  }
  return finish("sent", body);
}

export const heartbeatState = () => ({ on: feature("proactive.heartbeats"), everyMinutes: policy().heartbeatMinutes, lastAt: state.get().lastAt, lastResult: state.get().lastResult, lastSummary: state.get().lastSummary });

let timer: NodeJS.Timeout | undefined;
let running = false;
/** Checked every minute; a check-in runs when the interval has passed and the switch is on. */
export function startHeartbeats() {
  if (timer) return;
  timer = setInterval(() => {
    if (running || !feature("proactive.heartbeats")) return;
    const last = Date.parse(state.get().lastAt) || 0;
    if (Date.now() - last < policy().heartbeatMinutes * 60_000) return;
    running = true;
    void heartbeat()
      .catch((e) => console.error(`[heartbeat] ${errorText(e)}`))
      .finally(() => (running = false));
  }, 60_000);
  timer.unref?.();
}
