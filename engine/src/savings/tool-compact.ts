import type { Block, Msg } from "../types.ts";
import { estimateTokens } from "../request-size.ts";

/**
 * compress.contextGuru: smaller tool output in EARLIER turns (before the latest typed message).
 *  - A result whose call (same tool, same input) was made again later is replaced by a pointer: the later one is the current answer.
 *  - A very long result is shortened to its start, with a note saying how much was left out.
 * This turn's tool work is never touched. Returns a new list; the saved chat is unchanged.
 */
export const LONG_RESULT = 2000;
export const KEEP_CHARS = 1200;

const isTyped = (m: Msg) => m.role === "user" && m.content.some((b) => b.type === "text");

export function compactToolResults(messages: Msg[]): { messages: Msg[]; savedTokens: number } {
  let lastTyped = -1;
  messages.forEach((m, i) => isTyped(m) && (lastTyped = i));
  if (lastTyped <= 0) return { messages, savedTokens: 0 };

  // Which call each result answers, and where the LAST call with the same tool + input is.
  const callOf = new Map<string, { key: string; at: number }>();
  const lastAt = new Map<string, number>();
  messages.forEach((m, i) => {
    for (const b of m.content) {
      if (b.type !== "tool_use") continue;
      const key = `${b.name}:${JSON.stringify(b.input)}`;
      callOf.set(b.id, { key, at: i });
      lastAt.set(key, i);
    }
  });

  let saved = 0;
  const out = messages.map((m, i) => {
    if (i >= lastTyped || !m.content.some((b) => b.type === "tool_result")) return m;
    const content = m.content.map((b): Block => {
      if (b.type !== "tool_result" || b.images?.length) return b;
      const call = callOf.get(b.toolUseId);
      let text = b.content;
      if (call && (lastAt.get(call.key) ?? -1) > call.at && !b.isError) text = "[Same call made again later; see the later result.]";
      else if (text.length > LONG_RESULT) text = `${text.slice(0, KEEP_CHARS).trimEnd()}\n[… ${text.length - KEEP_CHARS} more characters left out to save space. Run the tool again if you need all of it.]`;
      if (text === b.content) return b;
      saved += estimateTokens(b.content) - estimateTokens(text);
      return { ...b, content: text };
    });
    return { ...m, content };
  });
  return { messages: saved > 0 ? out : messages, savedTokens: Math.max(0, saved) };
}
