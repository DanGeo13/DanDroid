import { pendingCards } from "../approvals.ts";
import { getRoutine, listRuns } from "../routines.ts";
import type { DecisionSource } from "../schedule.ts";

export const CONTEXT_MAX_AGE = 24 * 60 * 60_000;
const SNAPSHOT_MAX_AGE = 15 * 60_000;

export interface ContextFact {
  id: string;
  source: DecisionSource;
  at: number;
  status: "failed" | "timed_out" | "missed" | "pending";
}

export function routineFacts(source: DecisionSource, routineId: string, at: number): ContextFact[] {
  const facts: ContextFact[] = [];
  if (source === "routine-failure") {
    for (const run of listRuns(undefined, 200)) {
      if (run.routineId === routineId || run.retryAt || run.trigger === "decision" || run.trigger === "context") continue;
      if (run.status !== "failed" && run.status !== "timed_out" && run.status !== "missed") continue;
      if (getRoutine(run.routineId)?.lastResult?.status === "succeeded") continue;
      facts.push({ id: run.id, source, at: Date.parse(run.finishedAt ?? run.queuedAt), status: run.status });
    }
  } else {
    for (const card of pendingCards()) {
      if (card.kind !== "approval" || card.toolLabel === "Decision Intelligence") continue;
      facts.push({ id: card.id, source, at: Date.parse(card.createdAt), status: "pending" });
    }
  }
  return facts.filter((fact) => fact.at <= at && fact.at + CONTEXT_MAX_AGE > at).sort((a, b) => a.at - b.at);
}

export function decisionContext(fact: ContextFact, observedAt: number) {
  return {
    state: { source: fact.source, status: fact.status, timestamp: new Date(fact.at).toISOString(), ageMinutes: Math.floor((observedAt - fact.at) / 60_000) },
    expiresAt: Math.min(fact.at + CONTEXT_MAX_AGE, observedAt + SNAPSHOT_MAX_AGE),
  };
}
