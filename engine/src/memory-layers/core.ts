import { collection } from "../store.ts";
import { feature } from "../features.ts";
import { estimateTokens } from "../request-size.ts";
import { clip, now } from "../util.ts";
import { structured, type Item } from "./layers.ts";

/**
 * Layer 4, persona: the only memory sent with every message.
 *  - memory.lettaCoreBlock: a pinned block with four sections (about you, active projects, open loops, recent
 *    decisions) that you and the bots can edit (core_memory_update).
 *  - memory.eidetic: the rest of the room is filled with the most useful saved notes (open loops, decisions and
 *    projects first, then the newest notes). Everything else is found on demand (memory_recall / memory_deep).
 * HARD CAP: the whole block, heading included, is at most CORE_MAX_TOKENS (DanDroid's 4-characters-a-token estimate).
 */
export const CORE_MAX_TOKENS = 500;
export const SECTIONS = { profile: "About the person", projects: "Active projects", openLoops: "Open loops", decisions: "Recent decisions" } as const;
export type Section = keyof typeof SECTIONS;
const SECTION_MAX = 600;

interface Core {
  sections: Record<Section, string>;
  updatedAt: string;
}
const core = collection<Core>("mem-core", { sections: { profile: "", projects: "", openLoops: "", decisions: "" }, updatedAt: "" });

export const coreSections = () => ({ ...core.get().sections });

/** Change one section. replace = the whole section; append = add a line; remove = drop lines containing the text. */
export function updateCore(section: Section, text: string, mode: "replace" | "append" | "remove" = "replace"): Record<Section, string> {
  if (!(section in SECTIONS)) throw new Error(`Section must be one of: ${Object.keys(SECTIONS).join(", ")}.`);
  const t = String(text ?? "").trim();
  const cur = core.get().sections[section];
  let next = cur;
  if (mode === "replace") next = t;
  else if (mode === "append") next = cur ? `${cur}\n${t}` : t;
  else if (mode === "remove") next = cur.split("\n").filter((l) => !t || !l.toLowerCase().includes(t.toLowerCase())).join("\n");
  else throw new Error("Mode must be replace, append or remove.");
  if (next.length > SECTION_MAX) throw new Error(`That section would be ${next.length} characters; keep each under ${SECTION_MAX} (the whole block must stay small). Move detail to memory_save.`);
  core.update((c) => {
    c.sections[section] = next;
    c.updatedAt = now();
  });
  core.flush();
  return coreSections();
}

const PRIORITY: Record<string, number> = { "open-loop": 0, decision: 1, project: 2, instruction: 3, preference: 4, fact: 5, note: 6, solution: 7 };

export interface CoreBlock {
  text: string;
  tokens: number;
  included: number;
  more: number;
}

/** The per-turn block for a bot. Never more than CORE_MAX_TOKENS. Empty when both flags are off. */
export function coreBlock(botId: string, max = CORE_MAX_TOKENS): CoreBlock {
  const pinned = feature("memory.lettaCoreBlock");
  const layered = feature("memory.eidetic");
  if (!pinned && !layered) return { text: "", tokens: 0, included: 0, more: 0 };
  const head = "\n\n# Memory (core)\n";
  const tail = (n: number) => `\n(${n} more saved: memory_recall finds them; memory_deep searches everything.)`;
  let text = head;
  const fits = (add: string, reserve = 0) => estimateTokens(text + add) + reserve <= max;
  const reserve = estimateTokens(tail(9999));
  let included = 0;
  if (pinned) {
    for (const [k, label] of Object.entries(SECTIONS) as [Section, string][]) {
      const body = core.get().sections[k].trim();
      if (!body) continue;
      const add = `${label}: ${body.replace(/\n+/g, "; ")}\n`;
      if (fits(add, reserve)) text += add;
      else {
        // Cut the section to what still fits (the cap is never exceeded).
        const room = (max - reserve - estimateTokens(text)) * 4 - label.length - 4;
        if (room > 20) text += `${label}: ${clip(body.replace(/\n+/g, "; "), room)}\n`;
        break;
      }
    }
  }
  let candidates: Item[] = [];
  if (layered) {
    candidates = structured(botId)
      .filter((i) => i.scope !== "summary")
      .map((i, n) => ({ i, n }))
      .sort((a, b) => (PRIORITY[a.i.kind] ?? 9) - (PRIORITY[b.i.kind] ?? 9) || a.n - b.n)
      .map((x) => x.i);
    let started = false;
    for (const it of candidates) {
      const line = `${started ? "" : "Saved:\n"}- ${clip(it.text, 200)}\n`;
      if (!fits(line, reserve)) break;
      text += line;
      started = true;
      included++;
    }
  }
  const more = Math.max(0, candidates.length - included);
  if (more) text += tail(more);
  if (text === head) return { text: "", tokens: 0, included: 0, more: 0 };
  // Belt and braces: the cap holds whatever happened above.
  while (estimateTokens(text) > max) text = text.slice(0, -40);
  return { text, tokens: estimateTokens(text), included, more };
}
