import { collection } from "./store.ts";
import { listRuns } from "./routines.ts";
import type { ProviderConfig } from "./settings.ts";

/**
 * Smart model choice: a bot set to "auto" gets the right-sized model for each request, so quick things don't pay
 * for the biggest model. No extra AI call is made to decide: it's a fast rule.
 *  - light: short, simple requests, and routines that have already run successfully (repeat jobs)
 *  - standard: everything else
 *  - heavy: coding/building, research and long reports, or a long request
 * Claude: Haiku → Sonnet → Opus 5.5 at medium effort (the maximum). ChatGPT: the models Dan sets (cheapest → best);
 * until he does, ChatGPT keeps its default. Other AIs use their own default model.
 */
export const AUTO = "auto";
export type Tier = "light" | "standard" | "heavy";
export interface ModelChoice { model: string; effort?: string; tier: Tier; reason: string }
export interface Ladder { light?: string; standard?: string; heavy?: string }

export const CLAUDE_LADDER: Record<Tier, { model: string; effort?: string; label: string }> = {
  light: { model: "haiku", label: "Haiku" },
  standard: { model: "sonnet", label: "Sonnet" },
  heavy: { model: "opus", effort: "medium", label: "Opus 5.5 (medium effort)" },
};

const store = collection<{ chatgpt: Ladder; log: { at: string; botId: string; provider: string; tier: Tier; model: string; reason: string }[]; effortUnsupported?: boolean }>("smart-models", { chatgpt: {}, log: [] });
store.update((s) => {
  s.chatgpt ??= {};
  s.log ??= [];
});

export const smartModelSettings = () => ({ chatgpt: store.get().chatgpt, claude: CLAUDE_LADDER, recent: store.get().log.slice(-20).reverse() });

export function saveChatgptLadder(input: any): Ladder {
  const clean = (v: unknown) => {
    const t = String(v ?? "").trim();
    if (!t) return undefined;
    if (!/^[A-Za-z0-9._:-]{1,60}$/.test(t)) throw new Error(`"${t}" doesn't look like a model name.`);
    return t;
  };
  const l: Ladder = { light: clean(input?.light), standard: clean(input?.standard), heavy: clean(input?.heavy) };
  store.update((s) => void (s.chatgpt = l));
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
  if (p.subId === "claude") {
    const l = CLAUDE_LADDER[c.tier];
    choice = { model: l.model, effort: store.get().effortUnsupported ? undefined : l.effort, tier: c.tier, reason: c.reason };
  } else if (p.subId === "chatgpt") {
    const l = store.get().chatgpt;
    // Use the nearest configured model at or below the tier, then above it.
    const order: Tier[] = c.tier === "heavy" ? ["heavy", "standard", "light"] : c.tier === "standard" ? ["standard", "light", "heavy"] : ["light", "standard", "heavy"];
    const m = order.map((t) => l[t]).find(Boolean);
    if (m) choice = { model: m, tier: c.tier, reason: c.reason };
  }
  if (choice) {
    store.update((s) => {
      s.log.push({ at: new Date().toISOString(), botId: ctx.botId ?? "", provider: p.id, tier: choice!.tier, model: choice!.model, reason: choice!.reason });
      if (s.log.length > 100) s.log.splice(0, s.log.length - 100);
    });
  }
  return choice;
}

/** This phone's Claude Code doesn't know --effort: stop passing it. */
export function markEffortUnsupported() {
  store.update((s) => void (s.effortUnsupported = true));
}
