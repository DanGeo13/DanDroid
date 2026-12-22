// DanDroid's own goals: the standing rules and aims everything it does is measured against, set up from the start so
// nobody has to create them. Each goal is checked by plain code against what DanDroid already records (routine runs,
// usage, automations, approvals, benchmark results); a goal that code enforces, rather than measures, says so.
// The Goals screen shows them, and a reviewer can use the same checks to collect what needs fixing.
import { usage } from "./activity.ts";
import { ROLES, type ModelRole } from "./intelligence/roles.ts";
import { benchRanking } from "./intelligence/skills-bench.ts";
import { listRoutines, listRuns } from "./routines.ts";
import { settings } from "./settings.ts";
import { ledgerSummary } from "./usage-ledger.ts";
import { pendingItems } from "./workflow/approvalQueue.ts";
import { listWorkflows, supervisionOf } from "./workflow/registry.ts";

/** "ok": on track. "attention": something to fix (the detail says what). "rule": always kept by code. */
export type GoalState = "ok" | "attention" | "rule";
export interface GoalCheck { state: GoalState; detail: string; items?: string[] }
export interface StandingGoal { id: string; title: string; why: string; check: () => GoalCheck }

const DAY = 86_400_000;
const recentRuns = (days: number, now: number) => listRuns(undefined, 2000).filter((r) => Date.parse(r.finishedAt ?? r.queuedAt) >= now - days * DAY);
const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;
const titleOf = (id: string) => listRoutines().find((r) => r.id === id)?.title ?? "A routine that's been removed";

export function standingGoals(now = Date.now()): StandingGoal[] {
  return [
    {
      id: "secrets",
      title: "Never touch passwords, codes or sign-in secrets",
      why: "Passwords, one-time codes, passkeys, cookies and session tokens are never read, kept, logged or sent to an AI.",
      check: () => ({ state: "rule", detail: "Kept by code: automations can't read passwords or codes, and sign-ins are handed to you to type." }),
    },
    {
      id: "approval",
      title: "Ask before sending, paying, deleting or changing accounts",
      why: "Anything that can't be taken back waits for your OK.",
      check: () => {
        const waiting = pendingItems().length;
        return { state: "rule", detail: waiting ? `Kept by code. ${plural(waiting, "thing")} waiting for your OK.` : "Kept by code. Nothing is waiting for your OK." };
      },
    },
    {
      id: "paid-ai",
      title: "No hidden use of paid AI",
      why: "Automatic work shouldn't quietly use up a paid AI allowance.",
      check: () => {
        const automatic = ledgerSummary(7, now).bySource.find((s) => s.name === "automation");
        const calls = automatic?.calls ?? 0;
        return calls
          ? { state: "attention", detail: `${plural(calls, "automatic AI call")} used an API key this week. Usage shows which.` }
          : { state: "ok", detail: "No automatic AI calls used an API key this week." };
      },
    },
    {
      id: "errors",
      title: "Errors get fixed quickly",
      why: "A routine that fails should work again on its next run, not keep failing.",
      check: () => {
        // Oldest first by when each run ended, so the last one per routine wins.
        const when = (r: { finishedAt?: string; queuedAt: string }) => Date.parse(r.finishedAt ?? r.queuedAt);
        const runs = recentRuns(7, now).sort((a, b) => when(a) - when(b));
        const last = new Map<string, (typeof runs)[number]>();
        for (const r of runs) if (r.status === "succeeded" || r.status === "failed" || r.status === "timed_out") last.set(r.routineId, r);
        const broken = [...last.values()].filter((r) => r.status !== "succeeded");
        return broken.length
          ? { state: "attention", detail: `${plural(broken.length, "routine")} failed on its last run this week.`, items: broken.map((r) => `${titleOf(r.routineId)}: ${(r.error ?? "failed").slice(0, 160)}`) }
          : { state: "ok", detail: "Every routine that ran this week worked on its last run." };
      },
    },
    {
      id: "on-time",
      title: "Routines run when they should",
      why: "A scheduled job that's missed or overdue is a broken promise.",
      check: () => {
        const overdue = listRoutines().filter((r) => r.enabled && r.nextRunAt && Date.parse(r.nextRunAt) < now - 60 * 60_000);
        const missed = recentRuns(7, now).filter((r) => r.status === "missed");
        const items = [...overdue.map((r) => `${r.title}: overdue since ${r.nextRunAt!.slice(0, 16).replace("T", " ")}`),
          ...missed.map((r) => `${titleOf(r.routineId)}: missed ${(r.scheduledFor ?? r.queuedAt).slice(0, 16).replace("T", " ")}`)];
        return items.length
          ? { state: "attention", detail: `${plural(overdue.length, "routine")} overdue and ${plural(missed.length, "missed run")} this week.`, items: items.slice(0, 10) }
          : { state: "ok", detail: "Nothing is overdue and no runs were missed this week." };
      },
    },
    {
      id: "code-for-repeats",
      title: "Repeating jobs run as code",
      why: "A job done again and again should become saved code: faster, free and the same every time.",
      check: () => {
        const counts = new Map<string, number>();
        for (const r of recentRuns(14, now)) if (r.status === "succeeded") counts.set(r.routineId, (counts.get(r.routineId) ?? 0) + 1);
        const routines = listRoutines();
        const needCode = [...counts].filter(([id, n]) => n >= 3 && routines.some((r) => r.id === id && !r.script && r.mode !== "script"));
        return needCode.length
          ? { state: "attention", detail: `${plural(needCode.length, "routine")} ran 3 or more times in two weeks without saved code.`, items: needCode.map(([id, n]) => `${titleOf(id)} (${n} runs)`) }
          : { state: "ok", detail: "Every routine that repeats often has saved code." };
      },
    },
    {
      id: "on-device-work",
      title: "Do the work on the phone where it can",
      why: "On-phone work is private, free and works offline. Online AI is for what the phone can't do well.",
      check: () => {
        const u = usage(7);
        const phone = (u["local-model"] ?? 0) + (u.typescript ?? 0) + (u.native ?? 0);
        const online = u["remote-ai"] ?? 0;
        if (!phone && !online) return { state: "ok", detail: "No work recorded this week." };
        const share = Math.round(100 * phone / (phone + online));
        return { state: share >= 50 ? "ok" : "attention", detail: `${share}% of this week's work was done on the phone (aim: at least half).` };
      },
    },
    {
      id: "tested-team",
      title: "Team jobs go to tested models",
      why: "Each job should go to the model that measured best at it, not a guess.",
      check: () => {
        const chosen = settings().experts?.roles ?? {};
        const roles = (Object.keys(ROLES) as string[]).filter((r) => r !== "dispatcher") as ModelRole[];
        const open = roles.filter((r) => !chosen[r] && !benchRanking(r).length);
        return open.length
          ? { state: "attention", detail: `${plural(open.length, "job")} still use${open.length === 1 ? "s" : ""} the default model: run the skills benchmark, or no model has scored 40 for ${open.length === 1 ? "it" : "them"} yet.`, items: open.map((r) => ROLES[r].label) }
          : { state: "ok", detail: "Every team job has a tested or chosen model." };
      },
    },
    {
      id: "supervised",
      title: "New automations prove themselves first",
      why: "A new automation runs with checks until it has five good reviewed runs, and stops if it goes wrong.",
      check: () => {
        const suspended = listWorkflows().filter((w) => supervisionOf(w)?.suspendedAt);
        return suspended.length
          ? { state: "attention", detail: `${plural(suspended.length, "automation")} stopped after a problem and need${suspended.length === 1 ? "s" : ""} fixing.`, items: suspended.map((w) => w.name) }
          : { state: "ok", detail: "No automation is stopped." };
      },
    },
  ];
}

/** Every goal with its current check (a check that fails to run says so rather than hiding the goal). */
export function goalReport(now = Date.now()) {
  const goals = standingGoals(now).map(({ check, ...g }) => {
    let result: GoalCheck;
    try {
      result = check();
    } catch (e) {
      result = { state: "attention", detail: `This check couldn't run: ${e instanceof Error ? e.message : "unknown problem"}.` };
    }
    return { ...g, ...result };
  });
  return { at: new Date(now).toISOString(), goals, attention: goals.filter((g) => g.state === "attention").length };
}
