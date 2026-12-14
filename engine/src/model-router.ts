import { collection } from "./store.ts";
import { listRuns } from "./routines.ts";
import type { ProviderConfig } from "./settings.ts";

/**
 * Smart model choice: a bot set to "auto" gets the right-sized model for each request, so quick things don't pay
 * for the biggest model. No extra AI call is made to decide: it's a fast rule.
 *  - light: short, simple requests, and routines that have already run successfully (repeat jobs)
 *  - standard: everything else
 *  - heavy: coding/building, research and long reports, or a long request
 * ChatGPT: how hard it thinks follows the request (low → medium → high effort), on the models Dan sets for quick,
 * everyday and hardest jobs (or its default model until he sets any). Every other AI (OpenRouter, Groq, local…):
 * the models Dan sets (cheapest → best), optionally free models for quick and everyday requests (with a paid fallback
 * when a free model is busy). Until he sets any, that AI keeps its default model.
 */
export const AUTO = "auto";
export type Tier = "light" | "standard" | "heavy";
export interface ModelChoice { model: string; effort?: string; tier: Tier; reason: string; free?: boolean; fallback?: string }
export interface Ladder { light?: string; standard?: string; heavy?: string; preferFree?: boolean }

/** Free models in an AI's model list (OpenRouter marks them ":free"). Never invented: only what the service listed. */
export const freeModels = (p: { models?: string[]; customModels?: string[] }) => [...(p.models ?? []), ...(p.customModels ?? [])].filter((m) => /:free$/i.test(m));

/** ChatGPT's thinking effort for each size of job (no model names are guessed: its default model, or Dan's ladder). */
export const CHATGPT_EFFORT: Record<Tier, { effort: string; label: string }> = {
  light: { effort: "low", label: "Low effort (fast)" },
  standard: { effort: "medium", label: "Medium effort" },
  heavy: { effort: "high", label: "High effort (most careful)" },
};

const store = collection<{ chatgpt?: Ladder; ladders: Record<string, Ladder>; log: { at: string; botId: string; provider: string; tier: Tier; model: string; effort?: string; reason: string }[]; effortUnsupported?: boolean; chatgptEffortOff?: boolean }>("smart-models", { ladders: {}, log: [] });
store.update((s) => {
  // The old flag was about Claude Code (removed in 0.17.87); ChatGPT's effort setting is tracked on its own.
  delete s.effortUnsupported;
  delete s.ladders.claude;
  s.ladders ??= {};
  if (s.chatgpt && !s.ladders.chatgpt) s.ladders.chatgpt = s.chatgpt;
  delete s.chatgpt;
  s.log ??= [];
});

export const smartModelSettings = () => ({ ladders: store.get().ladders, chatgpt: store.get().ladders.chatgpt ?? {}, chatgptEffort: CHATGPT_EFFORT, recent: store.get().log.slice(-20).reverse() });

export const saveChatgptLadder = (input: any) => saveLadder("chatgpt", input);

export function saveLadder(providerId: string, input: any): Ladder {
  if (!/^[A-Za-z0-9_-]{1,60}$/.test(providerId) || providerId === "claude") throw new Error("Unknown AI.");
  const clean = (v: unknown) => {
    const t = String(v ?? "").trim();
    if (!t) return undefined;
    if (!/^[A-Za-z0-9._:/@-]{1,100}$/.test(t)) throw new Error(`"${t}" doesn't look like a model name.`);
    return t;
  };
  const l: Ladder = { light: clean(input?.light), standard: clean(input?.standard), heavy: clean(input?.heavy), preferFree: input?.preferFree === true };
  store.update((s) => void (s.ladders[providerId] = l));
  return l;
}

const HEAVY = new RegExp([
  String.raw`\b(code|coding|programming|script|function|debug|bug|refactor|deploy|regex|sql|algorithm|architecture)\b`,
  String.raw`\b(build|make|create|design|develop|code|write)\s+(?:me\s+)?(?:an?|the|my|this|that)?\s*(?:new\s+|simple\s+|small\s+)?(app|website|web page|page|tool|program|bot|extension|spreadsheet|database|api|game|feature)\b`,
  String.raw`\b(write|draft|prepare|put together)\s+(?:me\s+)?(?:an?|the|my)?\s*(?:full\s+|detailed\s+|formal\s+)?(report|essay|proposal|policy|business case|strategy|lesson plan|unit plan)\b`,
  String.raw`\b(research|analy[sz]e|analysis|evaluate|compare the|in-depth|step[- ]by[- ]step plan)\b`,
].join("|"), "i");
const LIGHT = /^(hi|hey|hello|thanks|thank you|ok|okay|yes|no|cheers|good (?:morning|night|afternoon))\b|^(what(?:'s| is) the (?:time|date|weather)|remind me|set (?:a |an )?(?:reminder|timer|alarm)|add .{0,40} to (?:my )?(?:list|calendar)|turn (?:on|off)|how many|convert|spell|define)\b/i;
const tierUp = (t: Tier): Tier => (t === "light" ? "standard" : "heavy");

/** How big a job this is. `routineId` lets repeat jobs step down (and a failed repeat step back up). */
export function classify(text: string, ctx: { routineId?: string; attachments?: number } = {}): { tier: Tier; reason: string } {
  const t = text.trim();
  let tier: Tier = "standard";
  let reason = "everyday request";
  if (HEAVY.test(t) || t.length > 1500) {
    tier = "heavy";
    reason = t.length > 1500 ? "long, detailed request" : "coding, research or a long piece of writing";
  } else if (t.length <= 160 && !ctx.attachments && (LIGHT.test(t) || t.split(/\s+/).length <= 8)) {
    tier = "light";
    reason = "quick request";
  }
  if (ctx.routineId) {
    const runs = listRuns(ctx.routineId, 10).filter((r) => ["succeeded", "failed", "timed_out"].includes(r.status));
    const ok = runs.filter((r) => r.status === "succeeded").length;
    const last = runs[0];
    if (last && last.status !== "succeeded") return { tier: tierUp(tier), reason: "the last run of this routine didn't work, so a stronger model" };
    if (ok >= 2) return { tier: "light", reason: "a routine that has worked before" };
  }
  return { tier, reason };
}

/** The model for this request, or null to use the bot's provider default (unsupported AI or no ladder set). */
export function pickModel(p: ProviderConfig, text: string, ctx: { routineId?: string; attachments?: number; botId?: string } = {}): ModelChoice | null {
  const c = classify(text, ctx);
  let choice: ModelChoice | null = null;
  if (p.subId === "chatgpt") {
    // ChatGPT: thinking effort by the size of the job, on Dan's model for that size if he set one.
    const l = store.get().ladders[p.id] ?? {};
    const order: Tier[] = c.tier === "heavy" ? ["heavy", "standard", "light"] : c.tier === "standard" ? ["standard", "light", "heavy"] : ["light", "standard", "heavy"];
    const m = order.map((t) => l[t]).find(Boolean) ?? p.defaultModel;
    choice = { model: m, effort: store.get().chatgptEffortOff ? undefined : CHATGPT_EFFORT[c.tier].effort, tier: c.tier, reason: c.reason };
  } else {
    const l = store.get().ladders[p.id] ?? {};
    const free = l.preferFree ? freeModels(p) : [];
    // Free models for quick and everyday requests when asked for; hard jobs keep the paid maximum.
    const at = (t: Tier) => (t !== "heavy" && free.length ? free[0] : l[t]);
    // Use the nearest configured model at or below the tier, then above it.
    const order: Tier[] = c.tier === "heavy" ? ["heavy", "standard", "light"] : c.tier === "standard" ? ["standard", "light", "heavy"] : ["light", "standard", "heavy"];
    const m = order.map(at).find(Boolean);
    if (m) {
      const isFree = /:free$/i.test(m);
      const paid = order.map((t) => l[t]).find((x) => x && !/:free$/i.test(x)) ?? (l.heavy && !/:free$/i.test(l.heavy) ? l.heavy : undefined);
      choice = { model: m, tier: c.tier, reason: isFree ? `${c.reason}, free model` : c.reason, ...(isFree ? { free: true, fallback: paid ?? p.defaultModel } : {}) };
    }
  }
  if (choice) {
    store.update((s) => {
      s.log.push({ at: new Date().toISOString(), botId: ctx.botId ?? "", provider: p.id, tier: choice!.tier, model: choice!.model, ...(choice!.effort ? { effort: choice!.effort } : {}), reason: choice!.reason });
      if (s.log.length > 100) s.log.splice(0, s.log.length - 100);
    });
  }
  return choice;
}

/** ChatGPT refused the thinking-effort setting (older program or model): stop passing it. */
export function markEffortUnsupported() {
  store.update((s) => void (s.chatgptEffortOff = true));
}
