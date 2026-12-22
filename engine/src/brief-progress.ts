import { pendingCards } from "./approvals.ts";
import { getBot } from "./bots.ts";
import { listProposals } from "./improve.ts";
import { getRoutine, listRuns } from "./routines.ts";
import { clip } from "./util.ts";
import { listTasks } from "./work-list.ts";

/**
 * Two lists for today's Morning Brief (its "progress" setting, off by default): what is waiting on Dan's OK, and
 * what DanDroid is working on for him. Read from the records each time the brief is opened, so an answered card or
 * a finished job is never shown as still open. Plain code, no AI, and nothing here is sent to one.
 */
export interface ProgressItem {
  title: string;
  detail: string;
  at?: string;
}
export interface BriefProgress {
  waiting: ProgressItem[];
  working: ProgressItem[];
  /** How many there are in all; the lists hold the first few. */
  waitingCount: number;
  workingCount: number;
  /** Which buttons lead to an answer: cards on For you, ideas on Improvements. Calendar events are answered in the brief. */
  cards: boolean;
  improvements: boolean;
}

const SHOW = 4;
const DAY = 86_400_000;
const botName = (id: string) => getBot(id)?.name ?? "A bot";

function waitingItems(proposedEvents: number, ideas: number): ProgressItem[] {
  // Oldest first: it has waited longest.
  const out: ProgressItem[] = pendingCards().sort((a, b) => a.createdAt.localeCompare(b.createdAt))
    .map((c) => ({ title: clip(c.title, 140), detail: `${botName(c.botId)} ${c.kind === "approval" ? "needs your OK" : "has a question"}`, at: c.createdAt }));
  if (proposedEvents) out.push({ title: proposedEvents === 1 ? "1 event to add to your calendar" : `${proposedEvents} events to add to your calendar`, detail: "Choose further down this brief" });
  if (ideas) out.push({ title: ideas === 1 ? "1 improvement to review" : `${ideas} improvements to review`, detail: "In Improvements" });
  return out;
}

function workingItems(now: number): ProgressItem[] {
  const tasks = listTasks(200);
  // A task stopped at a question is already under "waiting on your OK".
  const open = tasks.filter((t) => (t.status === "running" || t.status === "queued") && !t.needsYou);
  const running: ProgressItem[] = [
    ...open.filter((t) => t.status === "running").map((t) => ({ title: clip(t.request, 140), detail: `${t.bot} is working on it`, at: t.startedAt ?? t.createdAt })),
    // The brief's own routine is what is writing this brief, so it isn't listed.
    ...listRuns(undefined, 1000).filter((r) => r.status === "running").flatMap((r) => {
      const routine = getRoutine(r.routineId);
      return routine && !routine.system && !/^morning brief$/i.test(routine.title.trim()) ? [{ title: clip(routine.title, 140), detail: "This routine is running", at: r.startedAt ?? r.queuedAt }] : [];
    }),
    ...listProposals().filter((p) => p.status === "building" || p.status === "applying")
      .map((p) => ({ title: clip(p.title, 140), detail: p.status === "building" ? "Being built" : "Being put in place" })),
  ];
  const queued = open.filter((t) => t.status === "queued").map((t) => ({ title: clip(t.request, 140), detail: `Waiting to start, with ${t.bot}` }));
  const later = tasks.filter((t) => t.status === "waiting").map((t) => ({ title: clip(t.request, 140), detail: `${t.bot} will check again`, at: t.nextCheckAt }));
  const done = tasks.filter((t) => t.status === "done" && now - Date.parse(t.endedAt ?? "") < DAY)
    .map((t) => ({ title: clip(t.request, 140), detail: `${t.bot} finished this`, at: t.endedAt }));
  return [...running, ...queued, ...later, ...done];
}

export function briefProgress(proposedEvents = 0, now = Date.now()): BriefProgress {
  const ideas = listProposals().filter((p) => p.status === "shown").length;
  const waiting = waitingItems(proposedEvents, ideas);
  const working = workingItems(now);
  return { waiting: waiting.slice(0, SHOW), working: working.slice(0, SHOW), waitingCount: waiting.length, workingCount: working.length, cards: pendingCards().length > 0, improvements: ideas > 0 };
}
