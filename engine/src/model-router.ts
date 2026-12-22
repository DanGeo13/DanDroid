import { clean, fromLadder, store, type Ladder, type Tier } from "./routing/slots.ts";
import { classify, route } from "./routing/route.ts";
import type { RequestSignals, Tier as SlotTier } from "./routing/types.ts";
export type { Ladder, Tier };
import type { ProviderConfig } from "./settings.ts";

export const AUTO = "auto";
export interface ModelChoice { model: string; effort?: string; tier: Tier | SlotTier; score: number; escalateTo?: Tier | SlotTier; escalatedFrom?: Tier | SlotTier; reason: string; free?: boolean; fallback?: string }
/** Free models in an AI's model list (OpenRouter marks them ":free"). Never invented: only what the service listed. */
export const freeModels = (p: { models?: string[]; customModels?: string[] }) => [...(p.models ?? []), ...(p.customModels ?? [])].filter((m) => /:free$/i.test(m));

/** ChatGPT's thinking effort for each size of job (no model names are guessed: its default model, or Dan's ladder). */
export const CHATGPT_EFFORT: Record<Tier, { effort: string; label: string }> = {
  light: { effort: "low", label: "Low effort (fast)" },
  standard: { effort: "medium", label: "Medium effort" },
  heavy: { effort: "high", label: "High effort (most careful)" },
};

export const smartModelSettings = () => ({ ladders: store.get().ladders, chatgpt: store.get().ladders.chatgpt ?? {}, chatgptEffort: CHATGPT_EFFORT, recent: store.get().log.slice(-20).reverse() });

export const saveChatgptLadder = (input: any) => saveLadder("chatgpt", input);

export function saveLadder(providerId: string, input: any): Ladder {
  if (!/^[A-Za-z0-9_-]{1,60}$/.test(providerId) || providerId === "claude") throw new Error("Unknown AI.");
  const l: Ladder = { light: clean(input?.light), standard: clean(input?.standard), heavy: clean(input?.heavy), preferFree: input?.preferFree === true };
  store.update(s => {
    s.ladders[providerId] = l;
    if (providerId === "chatgpt") s.slots = fromLadder(l, s.slots);
  });
  return l;
}


type Context = Partial<Omit<RequestSignals, "text" | "attachments">> & {
  target?: Tier | SlotTier; escalatedFrom?: Tier | SlotTier; why?: string;
  botId?: string;
  attachments?: number;
  attachmentKinds?: (string | RequestSignals["attachments"][number])[];
};

export function pickModel(p: ProviderConfig, text: string, ctx: Context = {}): ModelChoice | null {
  const signals: RequestSignals = {
    text, surface: ctx.surface ?? "chat", promptTokens: ctx.promptTokens ?? Math.ceil(text.length / 4),
    requestTokens: ctx.requestTokens,
    tools: ctx.tools ?? [], routineId: ctx.routineId, retries: ctx.retries ?? 0, userHint: ctx.userHint,
    attachments: ctx.attachmentKinds?.map(a => typeof a === "string" ? { kind: a, bytes: 0 } : a)
      ?? (ctx.attachments ? [{ kind: "unknown", bytes: 0 }] : []),
  };
  let choice: ModelChoice | null = null;
  if (p.subId === "chatgpt") {
    choice = route(signals, p.defaultModel, ctx.target as SlotTier | undefined);
  } else {
    const result = classify(signals, false);
    const tier: Tier = result.tier === "quick" ? "light" : result.tier === "everyday" ? "standard" : "heavy";
    const c = { ...result, tier: (ctx.target ?? tier) as Tier };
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
      choice = { escalateTo: c.tier === "light" ? "standard" : c.tier === "standard" ? "heavy" : undefined, score: c.score, model: m, tier: c.tier, reason: isFree ? `${c.reason}, free model` : c.reason, ...(isFree ? { free: true, fallback: paid ?? p.defaultModel } : {}) };
    }
  }
  if (choice) {
    if (ctx.escalatedFrom) choice.escalatedFrom = ctx.escalatedFrom;
    store.update((s) => {
      s.log.push({ escalatedFrom: ctx.escalatedFrom, why: ctx.why, at: new Date().toISOString(), botId: ctx.botId ?? "", provider: p.id, score: choice!.score, tier: choice!.tier, model: choice!.model, ...(choice!.effort ? { effort: choice!.effort } : {}), reason: choice!.reason });
      if (s.log.length > 100) s.log.splice(0, s.log.length - 100);
    });
  }
  return choice;
}

/** ChatGPT refused the thinking-effort setting (older program or model): stop passing it. */
export function markEffortUnsupported(model: string, effort: string) {
  store.update(s => {
    const refused = s.refused ??= [];
    if (!refused.some(r => r.model === model && r.effort === effort)) refused.push({ model, effort });
  });
}
