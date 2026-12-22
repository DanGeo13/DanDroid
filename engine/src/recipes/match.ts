import { localParts } from "../time.ts";
import { parseDate, parseNumber, parsePlace } from "./slots.ts";
import type { Recipe, Slots } from "./types.ts";

export function parts(input: string, at?: number) {
  const text = input
    .trim()
    .toLowerCase()
    .replace(/’/g, "'")
    .replace(/[?!.]+$/, "")
    .replace(/\s+/g, " ");
  const date = parseDate(text, at === undefined ? undefined : localParts(new Date(at)));
  if (date === false) return;
  const rest = date
    ? text
        .replace(date.words, " ")
        .trim()
        .replace(/\s+/g, " ")
        .replace(/ (?:on|for)$/, "")
    : text;
  const number = parseNumber(rest);
  if (number === false) return;
  const place = parsePlace(rest);
  if (place === false) return;
  return { text, date, number, place };
}

type Parts = NonNullable<ReturnType<typeof parts>>;
function template(p: Parts, recipe: Pick<Recipe, "slots">, slots?: Slots) {
  let text = p.text;
  const seen = new Set<string>();
  for (const { name, kind, required } of recipe.slots) {
    const part = kind === "text" || kind === "person" ? null : p[kind];
    if (!part) {
      if (slots && required) return;
      continue;
    }
    if (seen.has(kind)) return;
    seen.add(kind);
    if (slots) slots[name] = part.value;
    text = (" " + text + " ").replace(" " + part.words + " ", required ? " #" + kind + " " : " ").trim();
  }
  return text
    .trim()
    .split(/\s+/)
    .filter((w) => w && !/^(please|can|could|you|the|a|an)$/.test(w));
}

// Keep the order and all qualifiers of one example. Only explicitly declared slots vary.
export function findRecipe(text: string, recipes: Recipe[], attachments?: readonly unknown[]) {
  if (text.length > 200 || attachments?.length) return null;
  if (!recipes.length || text.includes("#")) return null;
  const request = parts(text);
  if (!request) return null;
  const parsed = new Map<string, ReturnType<typeof parts>>();
  let best: { recipe: Recipe; slots: Slots } | null = null;
  let top = -1,
    second = -1;
  for (const recipe of recipes) {
    if (recipe.disabled || recipe.stats.failsInARow >= 3) continue;
    const { examples, keywords, minScore } = recipe.match;
    if (!keywords.every((k) => (" " + request.text + " ").includes(" " + k.toLowerCase() + " "))) continue;
    const slots: Slots = {};
    const words = template(request, recipe, slots);
    if (!words?.some((w) => !w.startsWith("#"))) continue;
    let score = -1;
    for (const example of examples) {
      if (!parsed.has(example)) parsed.set(example, parts(example));
      const p = parsed.get(example);
      if (!p || (request.text.split(" ").length === 1 && p.text.split(" ").length > 2)) continue;
      if (
        (["date", "place", "number"] as const).some(
          (kind) =>
            request[kind] && !recipe.slots.some((s) => s.kind === kind) && request[kind].words !== (p[kind] || null)?.words,
        )
      )
        continue;
      const other = template(p, recipe);
      if (!other || words.join(" ") !== other.join(" ")) continue;
      const a = new Set(request.text.split(" "));
      const b = new Set(p.text.split(" "));
      // Compare both sets after replacing variable phrases with their slot kinds.
      for (const { kind } of recipe.slots) {
        if (kind === "person" || kind === "text") continue;
        for (const [part, set] of [
          [request[kind], a],
          [p[kind], b],
        ] as const) {
          if (!part) continue;
          for (const word of part.words.split(" ")) set.delete(word);
          set.add("#" + kind);
        }
      }
      score = Math.max(score, (2 * [...a].filter((w) => b.has(w)).length) / (a.size + b.size));
    }
    if (score < minScore || score < 0) continue;
    if (score > top) {
      second = top;
      top = score;
      best = { recipe, slots };
    } else second = Math.max(second, score);
  }
  return top - second <= 0.06 ? null : best;
}

export function requestTemplate(text: string, at?: number) {
  const p = parts(text, at);
  if (p && !text.includes("#"))
    return template(p, {
      slots: (["date", "place", "number"] as const).map((kind) => ({ name: kind, kind, required: true })),
    })?.join(" ");
}
