import type { ListedModel } from "./model-list.ts";
import type { Slots } from "./slots.ts";
import { tiers, type Tier } from "./types.ts";

const capable = /\b(most capable|complex|professional|hardest)\b/gi;
const clues = {
  quick: /\b(fast|affordable|easier|simpler|efficient)\b/gi,
  everyday: /\b(everyday|go[- ]to|balanced)\b/gi,
  hard: capable, deep: capable,
};
const levels = ["minimal", "low", "medium", "high", "xhigh"];

export function proposeSlots(models: ListedModel[]) {
  const slots: Slots = {};
  const why = {} as Record<Tier, string>;
  for (const [index, tier] of tiers.entries()) {
    let best = -Infinity;
    why[tier] = "No models are available yet.";
    for (const model of models) {
      const words = model.description.match(clues[tier]) ?? [];
      const preferred = index >= 2 && model.isDefault;
      const legacy = /\blegacy\b|previous[- ]generation/i.test(model.description);
      const levelsBelow = levels.slice(0, index + 2).reverse();
      const effort = levelsBelow.find(level => model.efforts.some(e => e.effort === level));
      const score = 4 * new Set(words.map(w => w.toLowerCase())).size + (preferred ? 3 : 0)
        + (effort === levelsBelow[0] ? 2 : effort ? 1 : 0) - (legacy ? 30 : 0);
      if (score <= best) continue;
      best = score;
      slots[tier] = { model: model.id, effort };
      why[tier] = words.length ? `ChatGPT describes it as “${words.join("”, “")}”.`
        : preferred ? "This is your plan’s default model."
        : effort ? `It supports ${effort} effort.` : "It comes first among equally suitable models.";
    }
  }
  return { slots, why };
}
