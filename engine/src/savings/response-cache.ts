import { createHash } from "node:crypto";
import type { ModelTurn, Msg, ToolSpec } from "../types.ts";

/**
 * mastra.responseCache (built natively; DanDroid doesn't use Mastra): an identical request within the time limit
 * reuses the earlier answer. Only finished answers that asked for no actions are kept, in memory only
 * (gone on restart), at most 50. Nothing is written to disk.
 */
const MAX = 50;
const entries = new Map<string, { at: number; turn: ModelTurn; tokensIn: number }>();

export function cacheKey(o: { provider: string; model: string; system: string; messages: Msg[]; tools: ToolSpec[] }): string {
  return createHash("sha256").update(JSON.stringify([o.provider, o.model, o.system, o.messages, o.tools])).digest("hex");
}

export function cachedTurn(key: string, ttlSeconds: number, now = Date.now()) {
  const e = entries.get(key);
  if (!e) return null;
  if (now - e.at > ttlSeconds * 1000) {
    entries.delete(key);
    return null;
  }
  return e;
}

export function rememberTurn(key: string, turn: ModelTurn, now = Date.now()) {
  if (turn.stopReason !== "end" || turn.blocks.some((b) => b.type !== "text")) return false;
  entries.delete(key);
  entries.set(key, { at: now, turn: { ...turn, blocks: turn.blocks.map((b) => ({ ...b })) }, tokensIn: turn.usage?.input ?? 0 });
  while (entries.size > MAX) entries.delete(entries.keys().next().value!);
  return true;
}

export const clearResponseCache = () => entries.clear();
