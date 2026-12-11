import { randomBytes } from "node:crypto";
import { collection } from "../store.ts";
import type { ModelRole } from "./roles.ts";

/**
 * Team tasks: the plain-code record of a team's work, saved after every step so it survives DanDroid restarting.
 *
 * A task is a small dependency graph. Each node is one piece of role work (plan, do, check, fix, write up) with the
 * nodes it waits for, its tries, what it produced, its evidence and where it ran. The orchestrator, not a model,
 * decides what runs next, records results and stops at the retry budget. Models never change this state directly.
 *
 * Today every node runs on this phone. `device` is recorded per node so other phones can share the work later.
 */
export type NodeStatus = "waiting" | "running" | "done" | "failed" | "skipped";
export type TaskStatus = "running" | "paused" | "done" | "failed" | "cancelled" | "interrupted";
export type Pattern = "direct" | "sequential" | "parallel" | "adversarial";

export interface TeamNode {
  id: string;
  role: ModelRole;
  title: string;
  after: string[];
  status: NodeStatus;
  attempts: number;
  maxAttempts: number;
  family?: string;
  device?: string;
  output?: string;
  /** A short, plain-code note on why the node was accepted, failed or skipped. */
  note?: string;
  startedAt?: string;
  endedAt?: string;
}

export interface TeamTask {
  id: string;
  botId: string;
  objective: string;
  pattern: Pattern;
  status: TaskStatus;
  createdAt: string;
  updatedAt: string;
  nodes: TeamNode[];
  /** Facts from tools and plain-code checks. */
  verified: string[];
  /** Model conclusions not yet checked; never saved as memories. */
  hypotheses: string[];
  /** What happened, in order (one line each). */
  history: string[];
  /** Corrective attempts made (fix and recheck). */
  corrections: number;
  outcome?: string;
}

const MAX_TASKS = 50;
const store = collection<{ tasks: TeamTask[] }>("team-tasks", { tasks: [] });
const stamp = () => new Date().toISOString();
const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

export function createTask(input: { botId: string; objective: string; pattern: Pattern; nodes: Omit<TeamNode, "status" | "attempts">[] }): TeamTask {
  const task: TeamTask = {
    id: `team_${randomBytes(6).toString("hex")}`, botId: input.botId, objective: clip(input.objective, 2000), pattern: input.pattern,
    status: "running", createdAt: stamp(), updatedAt: stamp(), verified: [], hypotheses: [], history: [], corrections: 0,
    nodes: input.nodes.map((n) => ({ ...n, status: "waiting", attempts: 0 })),
  };
  store.update((s) => {
    s.tasks.push(task);
    if (s.tasks.length > MAX_TASKS) s.tasks.splice(0, s.tasks.length - MAX_TASKS);
  });
  return task;
}

export const getTeamTask = (id: string) => store.get().tasks.find((t) => t.id === id);
export const listTeamTasks = (limit = 20) => store.get().tasks.slice(-limit).reverse();

function change(id: string, fn: (t: TeamTask) => void): TeamTask | undefined {
  let out: TeamTask | undefined;
  store.update((s) => {
    const t = s.tasks.find((x) => x.id === id);
    if (!t) return;
    fn(t);
    t.updatedAt = stamp();
    out = t;
  });
  return out;
}

/** Nodes whose waits are all finished, in order. A failed wait blocks the node (the orchestrator decides what next). */
export function readyNodes(task: TeamTask): TeamNode[] {
  const done = new Set(task.nodes.filter((n) => n.status === "done" || n.status === "skipped").map((n) => n.id));
  return task.nodes.filter((n) => n.status === "waiting" && n.after.every((a) => done.has(a)));
}

/** Adds a step. Resuming adds the same step again: a finished one is kept, an unfinished one gets another try. */
export function addNode(taskId: string, node: Omit<TeamNode, "status" | "attempts">) {
  return change(taskId, (t) => {
    const existing = t.nodes.find((n) => n.id === node.id);
    if (!existing) return void t.nodes.push({ ...node, status: "waiting", attempts: 0 });
    if (existing.status !== "done") Object.assign(existing, { status: "waiting", maxAttempts: existing.attempts + node.maxAttempts });
  });
}

export function startNode(taskId: string, nodeId: string, where: { family?: string; device: string }) {
  return change(taskId, (t) => {
    const n = t.nodes.find((x) => x.id === nodeId);
    if (!n) return;
    n.status = "running";
    n.attempts++;
    n.family = where.family;
    n.device = where.device;
    n.startedAt = stamp();
  });
}

export function finishNode(taskId: string, nodeId: string, result: { ok: boolean; output?: string; note?: string; retry?: boolean }) {
  return change(taskId, (t) => {
    const n = t.nodes.find((x) => x.id === nodeId);
    if (!n) return;
    n.output = result.output !== undefined ? clip(result.output, 4000) : n.output;
    n.note = result.note ? clip(result.note, 400) : n.note;
    n.endedAt = stamp();
    n.status = result.ok ? "done" : result.retry && n.attempts < n.maxAttempts ? "waiting" : "failed";
    t.history.push(clip(`${n.title}: ${result.ok ? "done" : n.status === "waiting" ? "trying again" : "failed"}${result.note ? ` (${result.note})` : ""}`, 300));
    if (t.history.length > 60) t.history.splice(0, t.history.length - 60);
  });
}

/** Another try of a failed step: back to waiting, with one more try allowed (its earlier tries stay counted). */
export function retryNode(taskId: string, nodeId: string) {
  return change(taskId, (t) => {
    const n = t.nodes.find((x) => x.id === nodeId);
    if (!n || n.status !== "failed") return;
    n.status = "waiting";
    n.maxAttempts = Math.max(n.maxAttempts, n.attempts + 1);
    t.history.push(`${n.title}: trying again`);
  });
}

/** An interrupted task picks up again; finished steps stay finished. */
export function reopenTask(taskId: string) {
  return change(taskId, (t) => {
    if (t.status !== "interrupted") return;
    t.status = "running";
    t.history.push("Resumed after a restart.");
  });
}

export function skipNode(taskId: string, nodeId: string, note: string) {
  return change(taskId, (t) => {
    const n = t.nodes.find((x) => x.id === nodeId);
    if (n && n.status === "waiting") Object.assign(n, { status: "skipped", note: clip(note, 400), endedAt: stamp() });
  });
}

export function noteTask(taskId: string, add: { verified?: string[]; hypotheses?: string[]; history?: string; correction?: boolean }) {
  return change(taskId, (t) => {
    for (const v of add.verified ?? []) if (!t.verified.includes(v)) t.verified.push(clip(v, 300));
    for (const h of add.hypotheses ?? []) t.hypotheses.push(clip(h, 300));
    t.verified = t.verified.slice(-20);
    t.hypotheses = t.hypotheses.slice(-20);
    if (add.history) t.history.push(clip(add.history, 300));
    if (add.correction) t.corrections++;
  });
}

export function endTeamTask(taskId: string, status: Exclude<TaskStatus, "running" | "paused">, outcome?: string) {
  return change(taskId, (t) => {
    if (t.status === "cancelled" && status !== "cancelled") return; // a cancel wins over a late finish
    t.status = status;
    t.outcome = outcome ? clip(outcome, 600) : t.outcome;
    for (const n of t.nodes) if (n.status === "running" || n.status === "waiting") Object.assign(n, { status: "skipped", endedAt: stamp(), note: n.note ?? `Not needed: task ${status}.` });
  });
}

/** You can pause, resume or cancel a task. The running step finishes; the next one doesn't start while paused. */
export function controlTeamTask(id: string, action: "pause" | "resume" | "cancel"): TeamTask {
  const t = change(id, (task) => {
    const live = task.status === "running" || task.status === "paused" || task.status === "interrupted";
    if (!live) throw new Error("That task has already finished.");
    if (action === "cancel") {
      task.status = "cancelled";
      task.history.push("Cancelled by you.");
      // The step already running finishes on its own; nothing after it starts.
      for (const n of task.nodes) if (n.status === "waiting") Object.assign(n, { status: "skipped", endedAt: stamp(), note: "Not started: you cancelled the task." });
    } else if (action === "pause") {
      if (task.status !== "running") throw new Error("Only a running task can be paused.");
      task.status = "paused";
      task.history.push("Paused by you.");
    } else {
      task.status = "running";
      task.history.push("Resumed by you.");
    }
  });
  if (!t) throw new Error("That task is no longer kept.");
  return t;
}

/**
 * At startup: a task that was running when DanDroid stopped is marked interrupted, with its finished steps kept.
 * A step that was half-done goes back to waiting (its try still counts), so resuming never repeats finished work.
 */
export function settleInterruptedTasks() {
  store.update((s) => {
    for (const t of s.tasks) {
      if (t.status !== "running" && t.status !== "paused") continue;
      for (const n of t.nodes) if (n.status === "running") Object.assign(n, { status: n.attempts < n.maxAttempts ? "waiting" : "failed", note: "Stopped when DanDroid restarted." });
      t.status = "interrupted";
      t.history.push("DanDroid restarted during this task. Finished steps are kept.");
      t.updatedAt = stamp();
    }
  });
}
