import { collection } from "../store.ts";
import { settings } from "../settings.ts";
import { feature } from "../features.ts";
import { ledgerRows } from "../usage-ledger.ts";
import { actionsToday, recordDecision, type Decision, type Source } from "./decisions.ts";

/**
 * Guard rails for everything DanDroid does on its own (features.proactive.codo; check-ins always use them):
 *  - consent per kind of action: auto / ask / never (risky kinds can never be "auto")
 *  - a daily limit on proactive actions (default 20)
 *  - quiet hours (Settings → quiet hours): actions wait until they end
 *  - a daily AI budget for automatic AI runs, read from the usage ledger (API-key runs; default 200,000 tokens)
 * Every decision is written to the decision log.
 */
export const ACTION_KINDS = {
  notify: { label: "Send you a notification", canAuto: true, default: "auto" },
  save: { label: "Save a list or note in DanDroid", canAuto: true, default: "auto" },
  draft: { label: "Write a draft (nothing sent)", canAuto: true, default: "auto" },
  "routine-run": { label: "Start a scheduled or alert routine", canAuto: true, default: "auto" },
  rerun: { label: "Run a failed automation again", canAuto: false, default: "ask" },
  calendar: { label: "Add to your calendar", canAuto: false, default: "ask" },
  send: { label: "Send an email or message", canAuto: false, default: "ask" },
  "sign-in": { label: "Open a site to sign in", canAuto: false, default: "ask" },
  purchase: { label: "Buy something", canAuto: false, default: "never" },
} as const;
export type ActionKind = keyof typeof ACTION_KINDS;
export type Consent = "auto" | "ask" | "never";

export interface Policy {
  dailyActionLimit: number;
  dailyTokenBudget: number;
  heartbeatMinutes: number;
  consent: Partial<Record<ActionKind, Consent>>;
}
export const DEFAULT_POLICY: Policy = { dailyActionLimit: 20, dailyTokenBudget: 200_000, heartbeatMinutes: 15, consent: {} };
const store = collection<Policy>("proactive-policy", DEFAULT_POLICY);

export const policy = (): Policy => ({ ...DEFAULT_POLICY, ...store.get(), consent: { ...store.get().consent } });
export const guardsOn = () => feature("proactive.codo");

export function consentFor(kind: ActionKind): Consent {
  const info = ACTION_KINDS[kind];
  const c = policy().consent[kind] ?? info.default;
  return c === "auto" && !info.canAuto ? "ask" : c;
}

export function savePolicy(input: Partial<Policy>): Policy {
  const p = policy();
  const num = (v: unknown, lo: number, hi: number, name: string) => {
    const n = Math.round(Number(v));
    if (!Number.isFinite(n) || n < lo || n > hi) throw new Error(`${name} must be between ${lo} and ${hi}.`);
    return n;
  };
  if (input.dailyActionLimit !== undefined) p.dailyActionLimit = num(input.dailyActionLimit, 1, 500, "The daily action limit");
  if (input.dailyTokenBudget !== undefined) p.dailyTokenBudget = num(input.dailyTokenBudget, 1000, 50_000_000, "The daily AI budget");
  if (input.heartbeatMinutes !== undefined) p.heartbeatMinutes = num(input.heartbeatMinutes, 5, 240, "The check-in interval (minutes)");
  for (const [k, v] of Object.entries(input.consent ?? {})) {
    if (!(k in ACTION_KINDS)) throw new Error(`Unknown action "${k}".`);
    if (!["auto", "ask", "never"].includes(String(v))) throw new Error("Choose auto, ask or never.");
    if (v === "auto" && !ACTION_KINDS[k as ActionKind].canAuto) throw new Error(`"${ACTION_KINDS[k as ActionKind].label}" always asks you first; it can't be automatic.`);
    p.consent[k as ActionKind] = v as Consent;
  }
  store.set(p);
  return p;
}

// ---------------- Time ----------------

const hm = (d: Date) => `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
export function inQuiet(at: Date, q = settings().quietHours): boolean {
  if (!q) return false;
  const t = hm(at);
  return q.start <= q.end ? t >= q.start && t < q.end : t >= q.start || t < q.end;
}
/** When the current quiet hours end (local time). */
export function quietEnd(at: Date, q = settings().quietHours): Date | null {
  if (!q || !inQuiet(at, q)) return null;
  const [h, m] = q.end.split(":").map(Number);
  const d = new Date(at);
  d.setHours(h, m, 0, 0);
  if (d.getTime() <= at.getTime()) d.setDate(d.getDate() + 1);
  return d;
}
export const dayStart = (at: Date) => new Date(at.getFullYear(), at.getMonth(), at.getDate()).getTime();

/** AI tokens used today by automatic runs (usage ledger; API-key runs only). */
export function automationTokensToday(at = new Date()) {
  const from = dayStart(at);
  return ledgerRows()
    .filter((r) => r.source === "automation" && Date.parse(r.at) >= from)
    .reduce((a, r) => a + r.tokensIn + r.tokensOut, 0);
}

// ---------------- The check ----------------

export interface Check {
  source: Source;
  name: string;
  why: string;
  proposed: string;
  kind: ActionKind;
  /** It would call an AI (counts against the daily AI budget). */
  usesAi?: boolean;
  /** The step's own rules already require asking (e.g. sending). */
  mustAsk?: boolean;
}
export interface RoutineDecision {
  routineId: string;
  eventKey: string;
  expiresAt: number;
  eventExpiresAt: number;
  allowed: boolean;
  advisory: boolean;
}

const routineEvents = collection<Record<string, { routineId: string; at: number; expiresAt: number; action: boolean }>>("decision-routine-events", {});
const ROUTINE_COOLDOWN = 30 * 60_000;
const ROUTINE_RATE_WINDOW = 60 * 60_000;

export function decisionEventSeen(eventKey: string, at: number) {
  return (routineEvents.get()[eventKey]?.expiresAt ?? 0) > at;
}

/** Remember an answer before dispatching anything so a restart cannot replay it. */
export function rememberDecisionEvent(d: RoutineDecision, at: number, action: boolean) {
  routineEvents.update((events) => {
    for (const [key, event] of Object.entries(events)) if (event.expiresAt <= at && event.at <= at - ROUTINE_RATE_WINDOW) delete events[key];
    events[d.eventKey] = { routineId: d.routineId, expiresAt: d.eventExpiresAt, at, action };
  });
  routineEvents.flush();
}

export type Verdict =
  | { action: "run"; decision: Decision }
  | { action: "suggest"; decision: Decision }
  | { action: "ask"; decision: Decision }
  | { action: "defer"; until: Date; decision: Decision }
  | { action: "block"; reason: string; decision: Decision };

/** Decide (and log) one proactive action. `at` is for tests. */
export function check(c: Check & { decision: RoutineDecision }, at?: Date): Verdict;
export function check(c: Check, at?: Date): Exclude<Verdict, { action: "suggest" }>;
export function check(c: Check & { decision?: RoutineDecision }, at = new Date()): Verdict {
  const base = { source: c.source, name: c.name, why: c.why, proposed: c.proposed, kind: c.kind };
  const d = c.decision;
  const clock = at.getTime();
  if (d) {
    const recent = Object.values(routineEvents.get()).filter((x) => x.action && x.at > clock - ROUTINE_RATE_WINDOW);
    const reason = d.expiresAt <= clock ? "The facts are out of date."
      : !d.advisory && !d.allowed ? "This routine has not been allowed for Decision Intelligence."
      : decisionEventSeen(d.eventKey, clock) ? "This event was already handled."
      : recent.some((x) => x.routineId === d.routineId && x.at > clock - ROUTINE_COOLDOWN) ? "This routine already had a decision in the last 30 minutes."
      : recent.length >= 6 ? "Decision Intelligence reached its hourly limit."
      : "";
    if (reason) return { action: "block", reason, decision: recordDecision({ ...base, outcome: "blocked-decision", reason }) };
  }
  const consent = consentFor(c.kind);
  if (consent === "never") {
    const reason = `You set "${ACTION_KINDS[c.kind].label}" to never happen automatically.`;
    return { action: "block", reason, decision: recordDecision({ ...base, outcome: "blocked-consent", reason }) };
  }
  const p = policy();
  if (actionsToday(dayStart(at)) >= p.dailyActionLimit) {
    const reason = `Daily limit of ${p.dailyActionLimit} automatic actions reached. It can run again tomorrow, or raise the limit in Automations.`;
    return { action: "block", reason, decision: recordDecision({ ...base, outcome: "blocked-limit", reason }) };
  }
  if (c.usesAi && automationTokensToday(at) >= p.dailyTokenBudget) {
    const reason = `Daily AI budget for automations (${p.dailyTokenBudget.toLocaleString()} tokens) reached.`;
    return { action: "block", reason, decision: recordDecision({ ...base, outcome: "blocked-budget", reason }) };
  }
  const until = quietEnd(at);
  if (until) {
    const reason = `Quiet hours: waits until ${hm(until)}.`;
    return { action: "defer", until, decision: recordDecision({ ...base, outcome: "deferred-quiet", reason }) };
  }
  if (d) {
    rememberDecisionEvent(d, clock, true);
    if (d.advisory) return { action: "suggest", decision: recordDecision({ ...base, outcome: "suggested" }) };
  }
  if (consent === "ask" || c.mustAsk) return { action: "ask", decision: recordDecision({ ...base, outcome: "asked" }) };
  return { action: "run", decision: recordDecision({ ...base, outcome: d ? "queued" : "ran" }) };
}
