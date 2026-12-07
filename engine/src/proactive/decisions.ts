import { collection } from "../store.ts";
import { clip, id, now } from "../util.ts";

/**
 * The record of every proactive decision: why something fired, what it proposed or did, what the guard rails
 * decided, and what you answered. Always on (it only records). Shown in Automations → Decision log.
 * No message bodies or credentials: titles and short descriptions only.
 */
export type Source = "routine" | "workflow" | "heartbeat" | "webhook" | "file";
export type Outcome =
  | "ran" // done automatically (consent: auto)
  | "asked" // waiting for your approve / reject / edit
  | "deferred-quiet" // held until quiet hours end
  | "blocked-limit" // daily action limit reached
  | "blocked-budget" // daily AI budget reached
  | "blocked-consent" // you set this kind of action to "never"
  | "queued"
  | "suggested"
  | "blocked-decision"
  | "nothing-new"; // a check-in that found nothing (not counted)
export type Response = "approved" | "rejected" | "edited" | "expired";

export interface Decision {
  id: string;
  at: string;
  source: Source;
  /** The automation's name (routine title, workflow name, "Check-in"). */
  name: string;
  /** Why it fired, in plain words ("Scheduled 07:00", "Email from Qantas", "3 failed runs"). */
  why: string;
  /** What it proposed or did ("Send the email to …", "Run the routine"). */
  proposed: string;
  kind: string;
  outcome: Outcome;
  reason?: string;
  response?: Response;
  respondedAt?: string;
  /** Link to the approval item / card it's waiting on. */
  waitingOn?: string;
}

const log = collection<Decision[]>("proactive-decisions", []);

export function recordDecision(d: Omit<Decision, "id" | "at">): Decision {
  const row: Decision = { ...d, id: id("dec"), at: now(), name: clip(d.name, 80), why: clip(d.why, 200), proposed: clip(d.proposed, 200), reason: d.reason ? clip(d.reason, 200) : undefined };
  log.update((all) => {
    all.push(row);
    if (all.length > 2000) all.splice(0, all.length - 2000);
  });
  return row;
}

/** Your answer to something that was waiting on you. */
export function recordResponse(waitingOn: string, response: Response) {
  let hit: Decision | undefined;
  log.update((all) => {
    hit = [...all].reverse().find((d) => d.waitingOn === waitingOn && !d.response);
    if (hit) {
      hit.response = response;
      hit.respondedAt = now();
    }
  });
  return hit;
}

export const listDecisions = (limit = 200) => log.get().slice(-limit).reverse();

/** Proactive actions so far today (local day): things done automatically or put in front of you. */
export function actionsToday(dayStartMs: number) {
  return log.get().filter((d) => Date.parse(d.at) >= dayStartMs && ["ran", "asked", "queued", "suggested"].includes(d.outcome)).length;
}

/** Note which approval item / card a decision is waiting on (so your answer can be recorded against it). */
export function linkDecision(decisionId: string, waitingOn: string) {
  log.update((all) => {
    const d = all.find((x) => x.id === decisionId);
    if (d) d.waitingOn = waitingOn;
  });
}
