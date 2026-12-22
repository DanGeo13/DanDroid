/**
 * Ongoing jobs: everything a bot is doing, or will come back to, in one list (Jobs and For you). Jobs from the work
 * list and routine runs, each with the steps the bot listed, what it is doing now, when it checks again, and Stop.
 * Read from the records and live activity each time; a number shows only when it was really counted.
 */
import { currentTask, getTask as activityTask } from "./activity.ts";
import { currentRunTags } from "./agent.ts";
import { getBot } from "./bots.ts";
import { getRoutine, listRuns } from "./routines.ts";
import { stopRun } from "./scheduler.ts";
import { getTask, isOpen, listTasks, stopTask, tagOf, workListOn, type JobStep } from "./work-list.ts";

export interface Ongoing {
  id: string;
  kind: "job" | "routine";
  title: string;
  bot: string;
  status: "running" | "queued" | "waiting";
  needsYou: boolean;
  steps: JobStep[];
  /** What the bot is doing this moment. */
  now?: string;
  /** What it found or did last. */
  note?: string;
  startedAt?: string;
  nextCheckAt?: string;
  /** Why nothing is happening, when a check is held back. */
  held?: string;
  checks: number;
}

/** The newest unfinished step of the live activity for this piece of work. */
const doing = (botId: string, tag: string) =>
  currentRunTags(botId).includes(tag) ? activityTask(currentTask(botId) ?? "")?.steps.filter((s) => !s.endedAt).at(-1)?.summary : undefined;

const RANK = { running: 1, queued: 2, waiting: 3 };
const order = (o: Ongoing) => (o.needsYou ? 0 : RANK[o.status]);

export function ongoing(): Ongoing[] {
  const jobs = listTasks(200).filter(isOpen).map((t): Ongoing => ({
    id: t.id, kind: "job", title: t.request, bot: t.bot, status: t.status as Ongoing["status"], needsYou: t.needsYou, steps: t.steps ?? [],
    now: t.status === "running" ? doing(t.botId, tagOf(t.id)) : undefined,
    note: t.note, startedAt: t.startedAt, nextCheckAt: t.status === "waiting" ? t.nextCheckAt : undefined,
    held: t.status !== "waiting" ? undefined : workListOn() ? t.held : "Paused: the work list is switched off.",
    checks: t.checks ?? 0,
  }));
  const runs = listRuns(undefined, 1000).filter((r) => r.status === "running" || r.status === "queued").map((r): Ongoing => ({
    id: r.id, kind: "routine", title: getRoutine(r.routineId)?.title ?? "Routine", bot: getBot(r.botId)?.name ?? "(deleted bot)",
    status: r.status as Ongoing["status"], needsYou: false, steps: [], now: doing(r.botId, r.id), startedAt: r.startedAt, checks: 0,
  }));
  return [...jobs, ...runs].sort((a, b) => order(a) - order(b) || (a.nextCheckAt ?? "").localeCompare(b.nextCheckAt ?? ""));
}

/** Stops one job or routine run; everything else carries on. */
export function stopOngoing(id: string) {
  if (getTask(id)) stopTask(id);
  else stopRun(id);
  return { ok: true };
}
