import { createHash } from "node:crypto";
import { collection } from "../store.ts";
import { now } from "../util.ts";
import { listBots } from "../bots.ts";

/**
 * The ONE door to an AI for workflows. Used only while authoring (writing or changing a workflow),
 * never while a workflow runs. Results are cached by a hash of the exact prompt, so asking for the
 * same thing again costs nothing. Each call is counted.
 */
export interface Prompt {
  system: string;
  user: string;
}

const cache = collection<{ entries: { hash: string; purpose: string; text: string; at: string }[]; calls: number; cacheHits: number }>("wf-llm", { entries: [], calls: 0, cacheHits: 0 });

/** Tests can swap the AI for a fake; production uses the person's chosen AI for their main bot. */
type Caller = (p: Prompt) => Promise<string>;
let caller: Caller = async (p) => {
  const bots = listBots();
  const bot = bots.find((b) => b.pinned && !b.hidden) ?? bots.find((b) => !b.hidden) ?? bots[0];
  if (!bot) throw new Error("No bot to ask.");
  const { writeDraft } = await import("../agent.ts");
  return writeDraft(bot.id, p.user, p.system);
};
export const setCallerForTests = (fn: Caller) => {
  if (process.env.MAUSDROID_DATA_DIR?.includes("md-wf-")) caller = fn;
};

export const promptHash = (purpose: string, p: Prompt) => createHash("sha256").update(`${purpose}\n${p.system}\n${p.user}`).digest("hex");

export async function complete(purpose: "author" | "edit", p: Prompt): Promise<{ text: string; cached: boolean }> {
  const hash = promptHash(purpose, p);
  const hit = cache.get().entries.find((e) => e.hash === hash);
  if (hit) {
    cache.update((c) => void c.cacheHits++);
    return { text: hit.text, cached: true };
  }
  const text = await caller(p);
  cache.update((c) => {
    c.calls++;
    c.entries.push({ hash, purpose, text, at: now() });
    if (c.entries.length > 200) c.entries.splice(0, c.entries.length - 200);
  });
  return { text, cached: false };
}

export const llmStats = () => ({ calls: cache.get().calls, cacheHits: cache.get().cacheHits });
