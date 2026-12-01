import { collection } from "./store.ts";
import { clip, id, now } from "./util.ts";

/**
 * Jobs ledger: the facts the Jobs view needs that no other record keeps.
 *  - every cloud-build attempt, separately (a replacement never overwrites one);
 *  - "On hold" flags (Jobs-only: a hold never touches a routine or a build);
 *  - "Verified" marks the person tapped;
 *  - when each build was last checked at its source.
 * Nothing here starts, stops, retries, approves or installs anything.
 */
export type AttemptOutcome = "succeeded" | "failed" | "cancelled" | "needed-answers";

export interface Attempt {
  id: string;
  /** The improvement card (proposal) this attempt belongs to. */
  parentId: string;
  /** Round number of that card's build (1, 2 …). */
  number: number;
  agent?: string;
  startedAt: string;
  endedAt?: string;
  /** Only set from something that was recorded (a build result, a dismissal). Never guessed. */
  outcome?: AttemptOutcome;
  detail?: string;
  prUrl?: string;
  runUrl?: string;
}

export interface Hold {
  /** "imp:<proposal id>", "run:<routine run id>" or "routine:<routine id>". */
  key: string;
  reason: string;
  at: string;
}

export interface Check {
  /** Last time the source answered. */
  at?: string;
  /** Last time asking it failed, and why. */
  errorAt?: string;
  error?: string;
}

interface Ledger {
  attempts: Attempt[];
  holds: Hold[];
  /** Proposal ids the person marked as verified after installing. */
  verified: Record<string, string>;
  checks: Record<string, Check>;
  /** The first-run hold flags were put in place. */
  seeded?: boolean;
}

const file = collection<Ledger>("job-ledger", { attempts: [], holds: [], verified: {}, checks: {} });

export const ledger = () => file.get();
export const attemptsOf = (parentId: string) => file.get().attempts.filter((a) => a.parentId === parentId);

/** A build round started: its own attempt record. */
export function startAttempt(parentId: string, number: number, startedAt: string, agent?: string): Attempt {
  const a: Attempt = { id: id("att"), parentId, number, startedAt, ...(agent ? { agent } : {}) };
  file.update((l) => void l.attempts.push(a));
  return a;
}

/** Records how the open attempt of this round ended (only when something recorded it). */
export function endAttempt(parentId: string, number: number | undefined, outcome: AttemptOutcome, detail?: string, links: { prUrl?: string; runUrl?: string } = {}) {
  file.update((l) => {
    const open = l.attempts.filter((a) => a.parentId === parentId && !a.endedAt && (number === undefined || a.number === number));
    const a = open[open.length - 1];
    if (!a) return;
    a.endedAt = now();
    a.outcome = outcome;
    if (detail) a.detail = clip(detail, 500);
    if (links.prUrl) a.prUrl = links.prUrl;
    if (links.runUrl) a.runUrl = links.runUrl;
  });
}

export function markChecked(parentId: string) {
  file.update((l) => void (l.checks[parentId] = { at: now() }));
}
export function markCheckFailed(parentId: string, error: string) {
  file.update((l) => {
    const c = (l.checks[parentId] ??= {});
    c.errorAt = now();
    c.error = clip(error, 200);
  });
}

export const holdFor = (key: string) => file.get().holds.find((h) => h.key === key);

/** Sets the Jobs-only flag. Does nothing else. */
export function setHold(key: string, reason: string): Hold {
  const h: Hold = { key, reason: clip(reason.trim() || "On hold", 300), at: now() };
  file.update((l) => {
    l.holds = l.holds.filter((x) => x.key !== key);
    l.holds.push(h);
  });
  return h;
}

/** Removes the flag. Nothing is started, resumed or changed. */
export function clearHold(key: string): boolean {
  let had = false;
  file.update((l) => {
    had = l.holds.some((x) => x.key === key);
    l.holds = l.holds.filter((x) => x.key !== key);
  });
  return had;
}

export function markVerified(parentId: string) {
  file.update((l) => void (l.verified[parentId] = now()));
}

export const seededHolds = () => !!file.get().seeded;
export function finishSeeding() {
  file.update((l) => void (l.seeded = true));
}
