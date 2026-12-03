import { collection } from "../store.ts";
import { clip, id, now } from "../util.ts";

/**
 * Memory in three cheap tiers, never a transcript dump:
 *  - facts: short structured notes ("diet: Sam is vegetarian"), loaded only when relevant to a task;
 *  - summaries: one or two lines per finished workflow run (the run's details are dropped);
 *  - search: plain local keyword search over both (no paid embeddings).
 * Every item can be forgotten.
 */
export interface Fact {
  id: string;
  category: string;
  text: string;
  createdAt: string;
}
export interface Summary {
  id: string;
  at: string;
  workflowId: string;
  text: string;
}

const facts = collection<Fact[]>("wf-facts", []);
const summaries = collection<Summary[]>("wf-summaries", []);

const CATEGORY = /^[a-z][a-z0-9 -]{0,30}$/;

export function addFact(category: string, text: string): Fact {
  const cat = String(category ?? "").trim().toLowerCase() || "general";
  const t = String(text ?? "").replace(/\s+/g, " ").trim();
  if (!CATEGORY.test(cat)) throw new Error("A category is a short word, like diet, friends or stores.");
  if (!t) throw new Error("A fact needs some text.");
  const dup = facts.get().find((f) => f.category === cat && f.text.toLowerCase() === t.toLowerCase());
  if (dup) return dup;
  const f: Fact = { id: id("fact"), category: cat, text: clip(t, 300), createdAt: now() };
  facts.update((all) => {
    all.push(f);
    if (all.length > 1000) all.splice(0, all.length - 1000);
  });
  return f;
}

export const listFacts = (category?: string) => facts.get().filter((f) => !category || f.category === category.toLowerCase());

export function addSummary(workflowId: string, text: string): Summary {
  const s: Summary = { id: id("sum"), at: now(), workflowId, text: clip(text.replace(/\s+/g, " ").trim(), 300) };
  summaries.update((all) => {
    all.push(s);
    if (all.length > 500) all.splice(0, all.length - 500);
  });
  return s;
}
export const listSummaries = () => summaries.get().slice().reverse();

/** Forget one fact or summary. True if something was removed. */
export function forget(itemId: string): boolean {
  let gone = false;
  facts.update((all) => {
    const i = all.findIndex((f) => f.id === itemId);
    if (i >= 0) (all.splice(i, 1), (gone = true));
  });
  summaries.update((all) => {
    const i = all.findIndex((s) => s.id === itemId);
    if (i >= 0) (all.splice(i, 1), (gone = true));
  });
  return gone;
}

const STOP = new Set("a an and the to for of on in at my me i is are be when with from this that it get build make".split(" "));
const words = (s: string) => (s.toLowerCase().match(/[a-z0-9']+/g) ?? []).filter((w) => w.length > 2 && !STOP.has(w));

/** Local keyword search: facts and summaries that share words with the text, best first. */
export function search(text: string, limit = 10): { kind: "fact" | "summary"; id: string; text: string }[] {
  const want = new Set(words(text));
  if (!want.size) return [];
  const score = (t: string) => words(t).filter((w) => want.has(w)).length;
  return [
    ...facts.get().map((f) => ({ kind: "fact" as const, id: f.id, text: `${f.category}: ${f.text}`, s: score(`${f.category} ${f.text}`) })),
    ...summaries.get().map((s) => ({ kind: "summary" as const, id: s.id, text: s.text, s: score(s.text) })),
  ]
    .filter((x) => x.s > 0)
    .sort((a, b) => b.s - a.s)
    .slice(0, limit)
    .map(({ s: _s, ...rest }) => rest);
}

/** Only the facts that matter for this task (for the one authoring prompt). */
export const relevantFacts = (text: string, limit = 8) => search(text, limit * 2).filter((x) => x.kind === "fact").slice(0, limit).map((x) => x.text);
