import { settings } from "../settings.ts";
import { collection } from "../store.ts";
import { FAMILIES, type Family } from "./router.ts";

/**
 * The expert roles of DanDroid's team (a mixture of agents run by plain code, not one merged model).
 *
 * Each role has a narrow duty, its own instructions, what it may use, the shape of its answer, when it counts as done,
 * how much context it gets and how many tries it has. Which model fills a role starts from the defaults below, can be
 * changed in Settings, and moves to another model only when measured results show that model does the role better.
 *
 * The dispatcher is plain code (orchestrator.ts planTask): classifying a request with rules is instant, free and
 * repeatable, so no model is asked to do it. LFM2 answers the simple requests the dispatcher sends straight through.
 */
export type Role = "dispatcher" | "planner" | "executor" | "inspector" | "synthesiser";
export type ModelRole = Exclude<Role, "dispatcher">;

export interface RoleSpec {
  label: string;
  /** What the role does, in plain words (shown in Settings and the activity). */
  duty: string;
  /** Who fills it until measured results say otherwise. Undefined: plain code. */
  family?: Family;
  /** The role's own instructions. The first line is a stable marker the tests read. */
  prompt: string;
  /** "read": may use the bot's read-only lookups. "none": works only from what it's given. */
  tools: "read" | "none";
  /** Answer shape: free text for people, or JSON that plain code checks. */
  output: "text" | "plan-json" | "verdict-json";
  /** When the role's work counts as done (checked by plain code where it can be). */
  done: string;
  /** Characters of evidence and history it receives: only what its duty needs. */
  contextChars: number;
  /** Tries before the orchestrator changes approach (another model or plain fallback). */
  retries: number;
  maxTokens: number;
}

export const ROLES: Record<Role, RoleSpec> = {
  dispatcher: {
    label: "Dispatcher", duty: "Sorts each request: what kind it is, how hard, which experts and tools it needs.",
    prompt: "", tools: "none", output: "text", done: "A plan with a level, a lead and the facts to fetch.", contextChars: 0, retries: 0, maxTokens: 0,
  },
  planner: {
    label: "Planner", family: "phi",
    duty: "Breaks a goal into small steps with what each needs and how to tell it's done.",
    prompt: [
      "Role: Planner.",
      "Break the objective into at most 5 small steps. Do not answer the objective yourself.",
      'Reply with JSON only: {"steps":[{"id":"s1","do":"...","needs":["evidence or tool"],"after":[],"doneWhen":"..."}],"assumptions":["..."],"missing":["information the person must supply"]}.',
      "Use only the evidence given. Put anything you are unsure of in assumptions.",
    ].join("\n"),
    tools: "none", output: "plan-json", done: "Valid JSON with 1 to 5 steps, each with a done-when check.", contextChars: 3000, retries: 1, maxTokens: 400,
  },
  executor: {
    label: "Builder", family: "qwen",
    duty: "Does the work: looks things up with permitted tools, analyses, drafts and returns the result with its evidence.",
    prompt: [
      "Role: Builder.",
      "Carry out the steps for the objective. Use the evidence and permitted lookups; never invent figures, dates or names.",
      "Say plainly what you could not find. Your work will be checked by someone else, so do not claim it is verified.",
    ].join("\n"),
    tools: "read", output: "text", done: "A non-empty answer; the inspector's check decides whether it is accepted.", contextChars: 6000, retries: 2, maxTokens: 512,
  },
  inspector: {
    label: "Inspector", family: "granite",
    duty: "Checks the work against the evidence and the done-when checks, independently, and asks for corrections.",
    prompt: [
      "Role: Inspector.",
      "First decide from the objective and evidence alone what a correct answer must contain. Then check the draft against that.",
      "Do not accept a claim because the draft says it is correct. Flag anything the evidence doesn't support.",
      'Reply with JSON only: {"verdict":"pass"|"fail","problems":["specific, fixable problem"],"unsupported":["claim not in the evidence"]}.',
    ].join("\n"),
    tools: "none", output: "verdict-json", done: "Valid JSON with a pass or fail verdict.", contextChars: 6000, retries: 1, maxTokens: 300,
  },
  synthesiser: {
    label: "Communicator", family: "gemma",
    duty: "Turns checked results into a clear answer, keeping uncertainties and disagreements visible.",
    prompt: [
      "Role: Communicator.",
      "Rewrite the checked answer clearly and briefly for the person. Keep every figure exactly as given.",
      "Add no new facts, figures or recommendations. Keep any stated uncertainty or disagreement.",
    ].join("\n"),
    tools: "none", output: "text", done: "A clear answer that adds no figures the checked answer lacks (checked by plain code).", contextChars: 4000, retries: 0, maxTokens: 512,
  },
};

// ---------------- Measured performance per role and model ----------------

export interface RoleRecord {
  runs: number;
  ok: number;
  firstTry: number;
  failedChecks: number;
  ms: number;
  lastAt?: string;
}
type Perf = Record<string, RoleRecord>; // key `${role}:${family}`
const perf = collection<Perf>("role-performance", {});

/** Records one piece of role work: whether it was accepted, on the first try, and how long it took. */
export function recordRole(role: ModelRole, family: Family, outcome: { ok: boolean; firstTry?: boolean; failedCheck?: boolean; ms: number }) {
  perf.update((all) => {
    const r = (all[`${role}:${family}`] ??= { runs: 0, ok: 0, firstTry: 0, failedChecks: 0, ms: 0 });
    r.runs++;
    if (outcome.ok) r.ok++;
    if (outcome.ok && outcome.firstTry) r.firstTry++;
    if (outcome.failedCheck) r.failedChecks++;
    r.ms += Math.max(0, Math.round(outcome.ms));
    r.lastAt = new Date().toISOString();
  });
}

export const roleStats = () => perf.get();

const MIN_RUNS = 8;
const rate = (r?: RoleRecord) => (r && r.runs ? r.ok / r.runs : 0);

/**
 * Who fills a role: your choice in Settings, else the model with clearly better measured results (at least 8 runs
 * each and 15 points more accepted work than the default), else the default. Never a model that isn't available.
 */
export function roleFamily(role: ModelRole, available: Family[]): { family?: Family; why: string } {
  const chosen = settings().experts?.roles?.[role];
  if (chosen && available.includes(chosen)) return { family: chosen, why: "your choice for this role" };
  const fallback = ROLES[role].family!;
  const stats = perf.get();
  const base = stats[`${role}:${fallback}`];
  const better = available
    .filter((f) => f !== fallback && (stats[`${role}:${f}`]?.runs ?? 0) >= MIN_RUNS)
    .sort((a, b) => rate(stats[`${role}:${b}`]) - rate(stats[`${role}:${a}`]))[0];
  if (better && (!available.includes(fallback) || (base?.runs ?? 0) >= MIN_RUNS && rate(stats[`${role}:${better}`]) - rate(base) >= 0.15)) {
    return { family: better, why: `does this role best in measured results (${Math.round(rate(stats[`${role}:${better}`]) * 100)}% accepted)` };
  }
  if (available.includes(fallback)) return { family: fallback, why: "default for this role" };
  const stand = available[0];
  return { family: stand, why: stand ? "standing in for the usual model" : "no model available" };
}

/** Roles and their measured records, for Settings. */
export function roleOverview() {
  const stats = perf.get();
  return (Object.keys(ROLES) as Role[]).map((role) => ({
    role, ...ROLES[role], prompt: undefined, defaultModel: ROLES[role].family ? FAMILIES[ROLES[role].family!] : "Plain code",
    records: Object.fromEntries(Object.entries(stats).filter(([k]) => k.startsWith(`${role}:`)).map(([k, v]) => [k.split(":")[1], v])),
  }));
}

// ---------------- Checking structured answers (plain code, not a model) ----------------

export interface PlanStep { id: string; do: string; needs: string[]; after: string[]; doneWhen: string }
export interface Plan { steps: PlanStep[]; assumptions: string[]; missing: string[] }
export interface Verdict { verdict: "pass" | "fail"; problems: string[]; unsupported: string[] }

/** The first JSON object in a model's reply (models often wrap it in prose or code fences). */
export function firstJson(text: string): unknown {
  const start = text.indexOf("{");
  if (start < 0) return undefined;
  let depth = 0;
  let inString = false;
  for (let i = start; i < text.length; i++) {
    const c = text[i];
    if (inString) {
      if (c === "\\") i++;
      else if (c === '"') inString = false;
    } else if (c === '"') inString = true;
    else if (c === "{") depth++;
    else if (c === "}" && --depth === 0) {
      try {
        return JSON.parse(text.slice(start, i + 1));
      } catch {
        return undefined;
      }
    }
  }
  return undefined;
}

const strings = (v: unknown, max = 8) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string" && x.trim() !== "").map((x) => x.slice(0, 300)).slice(0, max) : []);

/** A planner reply, accepted only when it's a usable plan: 1 to 5 steps with something to do and a done-when check. */
export function readPlan(text: string): Plan | undefined {
  const raw = firstJson(text) as { steps?: unknown; assumptions?: unknown; missing?: unknown } | undefined;
  if (!raw || !Array.isArray(raw.steps)) return undefined;
  const steps = raw.steps.slice(0, 5).flatMap((s: Record<string, unknown>, i: number) => {
    const doIt = typeof s?.do === "string" ? s.do.trim().slice(0, 300) : "";
    if (!doIt) return [];
    return [{
      id: typeof s.id === "string" && s.id ? s.id.slice(0, 20) : `s${i + 1}`, do: doIt, needs: strings(s.needs, 5),
      after: strings(s.after, 5), doneWhen: typeof s.doneWhen === "string" && s.doneWhen.trim() ? s.doneWhen.slice(0, 300) : "The step's result is stated.",
    }];
  });
  if (!steps.length) return undefined;
  const ids = new Set(steps.map((s) => s.id));
  for (const s of steps) s.after = s.after.filter((a) => ids.has(a) && a !== s.id);
  return { steps, assumptions: strings(raw.assumptions), missing: strings(raw.missing) };
}

/** An inspector reply. Anything unreadable counts as a failed check, never as a pass. */
export function readVerdict(text: string): Verdict {
  const raw = firstJson(text) as { verdict?: unknown; problems?: unknown; unsupported?: unknown } | undefined;
  if (!raw || (raw.verdict !== "pass" && raw.verdict !== "fail")) {
    return { verdict: "fail", problems: ["The inspector's check couldn't be read, so the work isn't accepted as checked."], unsupported: [] };
  }
  const problems = strings(raw.problems);
  const unsupported = strings(raw.unsupported);
  // A "pass" that lists problems isn't a pass.
  return { verdict: raw.verdict === "pass" && !problems.length && !unsupported.length ? "pass" : "fail", problems, unsupported };
}
