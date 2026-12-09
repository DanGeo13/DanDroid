/**
 * The lead of the specialist team: plain TypeScript, no model call. It decides how much intelligence a request needs
 * (levels 0–5), which specialist leads, who supports or reviews, and which facts plain code should fetch first.
 *
 * This is a mixture of agents built from separately trained models (Qwen, Granite, Phi, Gemma, LFM2). It gives some of
 * the practical benefits of a mixture-of-experts model (the right specialist per task, only one large model in memory
 * at a time) but it is not one; the routing is deterministic and visible.
 */
import { classifyExpert, EXTERNAL_REQUEST, FAMILIES, reviewRequired, ROUTES, type Family, type Intent } from "./router.ts";

export type Level = 0 | 1 | 2 | 3 | 4 | 5;

export const LEVELS: Record<Level, { name: string; help: string }> = {
  0: { name: "Plain code", help: "DanDroid's own TypeScript answers from your data. No AI model." },
  1: { name: "Fast", help: "The quickest specialist answers on its own." },
  2: { name: "One specialist", help: "The best specialist for the job answers." },
  3: { name: "Team", help: "A lead specialist drafts; a second, different one checks and corrects it; plain code compares the figures with the evidence." },
  4: { name: "Independent check", help: "A specialist from another family assesses the evidence on its own before seeing the first answer." },
  5: { name: "Coding agent", help: "Claude Code or Codex: only for building or repairing DanDroid's code, or when you ask for them." },
};

/** Facts plain code fetches before any model answers (tools with no required inputs). */
const PREFETCH: Partial<Record<Intent, (text: string) => string[]>> = {
  finance: () => ["upcoming_bills"],
  calendar: (t) => (/\bduplicate/i.test(t) ? ["calendar_duplicates_today"] : []),
  monitor: (t) => [...(/\b(weather|rain|storm|warning)/i.test(t) ? ["weather_warnings"] : []), ...(/\b(transport|train|bus|traffic|disruption|journey|commute)/i.test(t) ? ["journeys_status"] : [])],
};

/** Things only the bot's usual AI can do today: act in your apps. Specialists give advice and look things up. */
const ACTS = /\b(send|reply to|email (?:him|her|them)|text (?:him|her|them)|delete|cancel|transfer|buy|purchase|order|pay|book|reschedule|move (?:my|the)|approve|publish|create|add (?:an? )?(?:event|reminder|task|appointment)|remind me|set (?:an? )?(?:alarm|reminder)|install|update (?:my|the)|submit|sign)\b/i;

export interface TaskPlan {
  level: Level;
  intent: Intent;
  /** The family that should lead (a configured responsibility wins over the default). */
  lead: Family;
  /** The family that checks at level 3, or reviews independently at level 4. */
  support?: Family;
  /** Plain-code lookups to run first. */
  prefetch: string[];
  /** The request asks DanDroid to do something in your apps, not just to answer. */
  acts: boolean;
  /** One plain sentence for the live activity. */
  reason: string;
}

export function planTask(input: {
  text: string;
  images: boolean;
  deterministic?: string;
  responsibilities?: Partial<Record<Intent, Family>>;
}): TaskPlan {
  const { text, images } = input;
  const intent = classifyExpert(text, images);
  const route = ROUTES[intent];
  const lead = input.responsibilities?.[intent] ?? route.families[0];
  const support = route.families.find((f) => f !== lead);
  const acts = ACTS.test(text);
  const prefetch = PREFETCH[intent]?.(text) ?? [];
  const name = (f?: Family) => (f ? FAMILIES[f].split(" ")[0] : "");
  if (EXTERNAL_REQUEST.test(text)) return { level: 5, intent, lead, prefetch: [], acts, reason: "You asked for Claude Code or Codex" };
  if (input.deterministic) return { level: 0, intent, lead, prefetch: [], acts: false, reason: "Plain code can answer this from your data" };
  // Consequential or a check you asked for: an independent reviewer from another family.
  if (intent === "verify" || reviewRequired(text, intent) && acts) {
    const reviewer = intent === "verify" ? support : route.families.find((f) => f !== lead) ?? support;
    return { level: 4, intent, lead, support: reviewer, prefetch, acts, reason: `${route.label}: ${name(lead)} assesses it, ${name(reviewer)} checks it independently` };
  }
  const level: Level = route.level >= 3 || (intent === "finance" && /\b(compare|scenario|afford|what if|options|plan)\b/i.test(text)) ? 3 : route.level <= 1 ? 1 : 2;
  if (level === 3) return { level, intent, lead, support, prefetch, acts, reason: `${route.label}: ${name(lead)} leads, ${name(support)} checks` };
  return { level, intent, lead, prefetch, acts, reason: `${route.label}: ${name(lead)} is ${level === 1 ? "fastest for this" : "the specialist for this"}` };
}

// ---------------- Deterministic evidence checks (resolving disagreements without another model) ----------------

const FIGURE = /(?:\$\s?)?\d+(?:[.,:]\d+)*(?:\s?%|\s?(?:am|pm))?/gi;
const norm = (s: string) => s.toLowerCase().replace(/[$\s,]/g, "");

/**
 * Figures (amounts, times, dates, counts) in an answer that appear nowhere in the evidence or the request. A model
 * that invents a number shows up here; one that only rephrases doesn't.
 */
export function unsupportedFigures(answer: string, evidence: string, request: string): string[] {
  const known = norm(`${evidence} ${request}`);
  const out = new Set<string>();
  for (const m of answer.match(FIGURE) ?? []) {
    const n = norm(m);
    if (n.length < 2 || /^\d$/.test(n)) continue; // single digits ("1 option", "step 2") prove nothing either way
    if (!known.includes(n) && !known.includes(n.replace(/(am|pm)$/, ""))) out.add(m.trim());
  }
  return [...out].slice(0, 6);
}

export type Resolution = { text: string; outcome: "agreed" | "revised" | "kept" ; note?: string };

/** Level 3: combine the lead's draft and the supporting specialist's check. */
export function resolveTeam(draft: string, check: string | undefined, evidence: string, request: string): Resolution {
  const reply = (check ?? "").trim();
  if (!reply || /^agree[.!]?$/i.test(reply)) return { text: draft, outcome: reply ? "agreed" : "kept", note: reply ? undefined : "The check didn't return a usable answer." };
  const a = unsupportedFigures(draft, evidence, request);
  const b = unsupportedFigures(reply, evidence, request);
  // The correction wins unless it brings figures the evidence doesn't contain that the draft didn't.
  if (b.length <= a.length) return { text: reply, outcome: "revised", note: a.length ? `The first draft had figures not in the evidence (${a.join(", ")}).` : undefined };
  return { text: draft, outcome: "kept", note: `The suggested correction had figures not in the evidence (${b.join(", ")}), so the first draft was kept.` };
}
