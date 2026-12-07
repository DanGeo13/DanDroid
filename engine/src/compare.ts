/**
 * Personal decisions: compare a few options against a budget and what matters to the person, with every number
 * explained. Plain arithmetic only (no AI in the scoring): money stays in whole cents, each thing that matters is
 * scored 0–100 relative to the options given, and the total is a weighted average the person can check by hand.
 * Behind the "decisions.compare" switch (off by default). It never buys, books or pays for anything.
 */

export interface Criterion {
  name: string;
  /** How much it matters, 0–5 (0 = ignore). Default 3. */
  weight?: number;
  /** Whether a bigger number is better (rating, size) or a smaller one (travel time, noise). */
  better: "higher" | "lower";
  /** Shown after the numbers, e.g. "min", "km", "/5". */
  unit?: string;
}
export interface Option {
  name: string;
  /** Whole cents (e.g. 129900 for $1,299.00). */
  priceCents?: number;
  /** One number per criterion, by criterion name. */
  scores?: Record<string, number>;
}
export interface CompareInput {
  question?: string;
  /** Whole cents. Options above it are left out of the ranking, with how far over. */
  budgetCents?: number;
  /** How much price matters, 0–5 (default 3 when every option has a price). */
  priceWeight?: number;
  criteria?: Criterion[];
  options: Option[];
  /** Where the budget came from, shown with the result (e.g. the Payday working). */
  budgetNote?: string;
  /** Money spare each pay (whole cents): an over-budget option shows how many pays of it would cover the price. */
  sparePerPayCents?: number;
}

export interface Part {
  name: string;
  weight: number;
  value: number;
  /** 0–100: 100 = best of these options on this, 0 = worst. */
  points: number;
}
export interface Ranked {
  name: string;
  /** 0–100, weighted average of the parts, rounded. */
  total: number;
  exact: number;
  priceCents?: number;
  parts: Part[];
}
export interface Comparison {
  question?: string;
  budgetCents?: number;
  ranked: Ranked[];
  overBudget: { name: string; priceCents: number; overCents: number; pays?: number }[];
  budgetNote?: string;
  /** Things that are the same for every option (so they don't change anything). */
  allEqual: string[];
  closeCall: boolean;
  tieBrokenBy?: "price" | "order";
  /** What would put the runner-up first: one criterion's weight raised to a value ≤ 5. */
  wouldFlip: { criterion: string; from: number; to: number }[];
}

const MAX_OPTIONS = 10;
const MAX_CRITERIA = 8;
const PRICE = "Price";

export function money(cents: number): string {
  const sign = cents < 0 ? "-" : "";
  const c = Math.abs(cents);
  const dollars = Math.floor(c / 100).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  return `${sign}$${dollars}.${String(c % 100).padStart(2, "0")}`;
}

function wholeCents(v: unknown, what: string): number {
  if (typeof v !== "number" || !Number.isInteger(v) || v < 0 || v > 1e12) throw new Error(`${what} must be a whole number of cents (e.g. 129900 for $1,299.00).`);
  return v;
}
function weightOf(v: unknown, what: string, dflt: number): number {
  if (v === undefined || v === null) return dflt;
  if (typeof v !== "number" || !Number.isInteger(v) || v < 0 || v > 5) throw new Error(`${what} must be a whole number from 0 (ignore) to 5 (matters most).`);
  return v;
}

/** Compares the options. Throws a plain message when something needed is missing (it never guesses a number). */
export function compareOptions(input: CompareInput): Comparison {
  const options = Array.isArray(input?.options) ? input.options : [];
  if (options.length < 2) throw new Error("Give at least two options to compare.");
  if (options.length > MAX_OPTIONS) throw new Error(`Compare at most ${MAX_OPTIONS} options at once.`);
  const criteria = Array.isArray(input.criteria) ? input.criteria : [];
  if (criteria.length > MAX_CRITERIA) throw new Error(`Use at most ${MAX_CRITERIA} things that matter.`);

  const names = new Set<string>();
  for (const o of options) {
    const n = String(o?.name ?? "").trim();
    if (!n) throw new Error("Every option needs a name.");
    if (names.has(n.toLowerCase())) throw new Error(`Two options are both called "${n}".`);
    names.add(n.toLowerCase());
    if (o.priceCents !== undefined) wholeCents(o.priceCents, `The price of "${n}"`);
  }
  const crit = criteria.map((c) => {
    const name = String(c?.name ?? "").trim();
    if (!name) throw new Error("Every thing that matters needs a name.");
    if (name.toLowerCase() === PRICE.toLowerCase()) throw new Error('Price is handled from each option\'s priceCents; use priceWeight for how much it matters instead of a "Price" criterion.');
    if (c.better !== "higher" && c.better !== "lower") throw new Error(`Say whether higher or lower is better for "${name}".`);
    return { name, weight: weightOf(c.weight, `How much "${name}" matters`, 3), better: c.better, unit: c.unit ? String(c.unit).slice(0, 12) : "" };
  });
  if (new Set(crit.map((c) => c.name.toLowerCase())).size !== crit.length) throw new Error("Two things that matter have the same name.");

  // Every option needs a number for every criterion: a missing one is asked for, never filled in.
  const missing: string[] = [];
  for (const o of options)
    for (const c of crit) {
      const v = o.scores?.[c.name];
      if (typeof v !== "number" || !Number.isFinite(v)) missing.push(`${o.name}: ${c.name}`);
    }
  if (missing.length) throw new Error(`These numbers are missing (ask the person or look them up; don't guess): ${missing.join("; ")}.`);

  const allPriced = options.every((o) => o.priceCents !== undefined);
  const budget = input.budgetCents === undefined || input.budgetCents === null ? undefined : wholeCents(input.budgetCents, "The budget");
  if (budget !== undefined && !allPriced) throw new Error(`To check the budget every option needs a price. Missing: ${options.filter((o) => o.priceCents === undefined).map((o) => o.name).join(", ")}.`);
  const priceWeight = allPriced ? weightOf(input.priceWeight, "How much price matters", 3) : 0;
  if (!allPriced && input.priceWeight) throw new Error(`To weigh price every option needs a price. Missing: ${options.filter((o) => o.priceCents === undefined).map((o) => o.name).join(", ")}.`);

  const spare = input.sparePerPayCents === undefined ? undefined : wholeCents(input.sparePerPayCents, "The money spare each pay");
  // Whole pays of spare money that would cover the price (rounded up: 2.1 pays is 3 paydays away).
  const overBudget = budget === undefined ? [] : options.filter((o) => o.priceCents! > budget).map((o) => ({ name: o.name, priceCents: o.priceCents!, overCents: o.priceCents! - budget, ...(spare ? { pays: Math.ceil(o.priceCents! / spare) } : {}) }));
  const inBudget = options.filter((o) => budget === undefined || o.priceCents! <= budget);

  // The columns: price (if weighed) and each criterion. Points are relative to the options still in the running.
  const cols = [...(priceWeight > 0 ? [{ name: PRICE, weight: priceWeight, better: "lower" as const, get: (o: Option) => o.priceCents! }] : []), ...crit.filter((c) => c.weight > 0).map((c) => ({ ...c, get: (o: Option) => o.scores![c.name] }))];
  if (!cols.length) throw new Error("Nothing to compare on: give at least one thing that matters with a weight above 0 (or prices with priceWeight above 0).");
  const allEqual: string[] = [];
  const pointsFor = cols.map((c) => {
    const vals = inBudget.map(c.get);
    const lo = Math.min(...vals);
    const hi = Math.max(...vals);
    if (inBudget.length > 1 && lo === hi) allEqual.push(c.name);
    return (v: number) => (hi === lo ? 100 : Math.round((100 * (c.better === "higher" ? v - lo : hi - v)) / (hi - lo)));
  });
  const wSum = cols.reduce((s, c) => s + c.weight, 0);
  const ranked: Ranked[] = inBudget.map((o) => {
    const parts = cols.map((c, i) => ({ name: c.name, weight: c.weight, value: c.get(o), points: pointsFor[i](c.get(o)) }));
    const exact = parts.reduce((s, p) => s + p.weight * p.points, 0) / wSum;
    return { name: o.name, total: Math.round(exact), exact, ...(o.priceCents !== undefined ? { priceCents: o.priceCents } : {}), parts };
  });
  const order = new Map(options.map((o, i) => [o.name, i]));
  ranked.sort((a, b) => b.exact - a.exact || (a.priceCents ?? 0) - (b.priceCents ?? 0) || order.get(a.name)! - order.get(b.name)!);

  let tieBrokenBy: Comparison["tieBrokenBy"];
  const wouldFlip: Comparison["wouldFlip"] = [];
  let closeCall = false;
  if (ranked.length >= 2) {
    const [a, b] = ranked;
    if (a.exact === b.exact) tieBrokenBy = a.priceCents !== b.priceCents ? "price" : "order";
    closeCall = a.exact - b.exact < 5;
    // Raising one weight to w' puts b first when (w' − w)(b_k − a_k) > A − B, with A, B the weighted point sums.
    const A = a.exact * wSum;
    const B = b.exact * wSum;
    for (let k = 0; k < cols.length; k++) {
      const gain = b.parts[k].points - a.parts[k].points;
      if (gain <= 0) continue;
      const to = Math.floor(cols[k].weight + (A - B) / gain + 1e-9) + 1;
      if (to <= 5) wouldFlip.push({ criterion: cols[k].name, from: cols[k].weight, to });
    }
  }
  return { ...(input.question ? { question: String(input.question).slice(0, 300) } : {}), ...(budget !== undefined ? { budgetCents: budget } : {}), ...(input.budgetNote ? { budgetNote: input.budgetNote } : {}), ranked, overBudget, allEqual, closeCall, ...(tieBrokenBy ? { tieBrokenBy } : {}), wouldFlip };
}

const show = (p: Part, unit = "") => (p.name === PRICE ? money(p.value) : `${p.value}${unit ? ` ${unit}` : ""}`);

/** The comparison in words, with the working shown. */
export function explain(r: Comparison, units: Record<string, string> = {}): string {
  const out: string[] = [];
  if (r.question) out.push(`Question: ${r.question}`);
  if (r.budgetCents !== undefined) out.push(`Budget: ${money(r.budgetCents)}${r.budgetNote ? ` (${r.budgetNote})` : ""}`);
  const pays = (o: Comparison["overBudget"][number]) => (o.pays ? `; saving this pay's spare money, about ${o.pays} pay${o.pays === 1 ? "" : "s"} to cover it` : "");
  if (!r.ranked.length) {
    const cheapest = [...r.overBudget].sort((x, y) => x.overCents - y.overCents)[0];
    out.push(`None of the options fits the budget. The closest is ${cheapest.name} at ${money(cheapest.priceCents)} (${money(cheapest.overCents)} over${pays(cheapest)}).`);
    return out.join("\n");
  }
  const [a, b] = r.ranked;
  const best = (x: Ranked) => x.parts.filter((p) => p.points === 100 && !r.allEqual.includes(p.name)).map((p) => p.name);
  out.push(`Best fit: ${a.name} (${a.total}/100)${a.priceCents !== undefined && r.budgetCents !== undefined ? `, ${money(r.budgetCents - a.priceCents)} under budget` : ""}.`);
  if (best(a).length) out.push(`It's best of these on: ${best(a).join(", ")}.`);
  if (b) {
    const wins = b.parts.filter((p, i) => p.points > a.parts[i].points).map((p) => p.name);
    out.push(`Runner-up: ${b.name} (${b.total}/100)${wins.length ? `, better on ${wins.join(", ")}` : ""}.`);
    if (r.tieBrokenBy) out.push(`They scored the same; ${a.name} is first because it ${r.tieBrokenBy === "price" ? "costs less" : "was listed first"}.`);
    else if (r.closeCall) out.push("It's a close call: a small change in what matters to you could swap them.");
    if (r.wouldFlip.length) out.push(`What would change it: ${r.wouldFlip.map((f) => `if ${f.criterion} mattered ${f.to}/5 instead of ${f.from}/5`).join(", or ")}, ${b.name} would come first.`);
    else out.push(`No single change in how much one thing matters (up to 5/5) would put ${b.name} first.`);
  }
  out.push("", "Working (points: 100 = best of these options on that, 0 = worst; total = average weighted by how much each matters):");
  for (const x of r.ranked) out.push(`- ${x.name}: ${x.total}/100 — ${x.parts.map((p) => `${p.name} ${show(p, units[p.name])} → ${p.points} pts ×${p.weight}`).join("; ")}`);
  for (const o of r.overBudget) out.push(`- ${o.name}: left out, ${money(o.priceCents)} is ${money(o.overCents)} over budget${pays(o)}`);
  if (r.allEqual.length) out.push(`Same for every option (so it doesn't change the result): ${r.allEqual.join(", ")}.`);
  out.push("", "Only the numbers given were used; scores compare these options with each other, not with everything on the market. Nothing has been bought, booked or paid for; that would need the person's approval.");
  return out.join("\n");
}
