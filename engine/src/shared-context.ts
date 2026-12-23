/**
 * One conversation, whoever answers it.
 *
 * The chat you see (each bot's display messages) is the single record of what was said. Several AIs can answer in
 * the same chat: the phone's own model, AIs with a key (OpenRouter, OpenAI…) and the Claude / ChatGPT subscription
 * programs. Each keeps its own memory of the chat (the key AIs share DanDroid's history; each program keeps its own
 * conversation). This module keeps them all up to date:
 *
 *  - a "seen up to" mark per bot and per AI family ("api", "cli:claude", "cli:chatgpt"); before an AI answers, the
 *    messages it hasn't seen (answered by someone else, notes, cards, shares) are put in front of the new message;
 *  - an AI that starts with no memory of the chat at all (first time, switched program, lost conversation) gets the
 *    conversation so far;
 *  - every bot also sees a short view of the person's recent chats with the other bots, and can search or read any
 *    chat in full (chat_search / chat_read).
 */
import { addMessage, archivedChats, getBot, listBots, messages as chatMessages, type Bot, type ChatMessage } from "./bots.ts";
import { collection } from "./store.ts";
import { settings } from "./settings.ts";
import { clip } from "./util.ts";

/** Which AI family's memory: "api" (DanDroid's shared history) or "cli:<subscription id>". */
export type Consumer = "api" | `cli:${string}`;

/** Seen up to message `at`, except `waiting` (messages still queued then, not yet answered). Older saves: just the id. */
type Mark = string | { at: string; waiting?: string[] };
const marks = collection<Record<string, Record<string, Mark>>>("chat-sync", {});

export const allMessages = (botId: string): ChatMessage[] => chatMessages(botId, undefined, Number.MAX_SAFE_INTEGER);
const usable = (m: ChatMessage) => m.status !== "streaming";

/** Whether bots see each other's chats (Settings → AI; on unless switched off). */
export const acrossBots = () => settings().sharedContext?.acrossBots !== false;

function ago(at: string, now = Date.now()): string {
  const min = Math.max(0, Math.round((now - new Date(at).getTime()) / 60_000));
  if (min < 1) return "just now";
  if (min < 60) return `${min} min ago`;
  const h = Math.round(min / 60);
  if (h < 36) return `${h} h ago`;
  return `${Math.round(h / 24)} days ago`;
}

/** One chat message as a line of plain text (null = nothing worth passing on). */
export function lineFor(m: ChatMessage, botName: string, max = 1500): string | null {
  const files = m.attachments?.length ? ` [attached: ${m.attachments.map((a) => `${a.name} (file id ${a.id})`).join(", ")}]` : "";
  const text = (m.text ?? "").trim();
  switch (m.role) {
    case "user": {
      const via = m.source && m.source !== "you" ? ` (via ${m.source})` : "";
      // A request that was stopped: context only, never something to do now.
      const cancelled = m.status === "stopped" || m.run === "stopped" ? " [stopped before it was done; don't act on it unless asked again]" : "";
      return text || files ? `Person${via}${cancelled}: ${clip(text, max)}${files}` : null;
    }
    case "assistant":
      if (!text) return null;
      if (m.replyTo && m.status !== "error") return `${botName} (answering "${clip(m.replyTo.text, 80)}"): ${clip(text, max)}${files}`;
      return m.status === "error" ? `[${botName} couldn't answer: ${clip(text.replace(/^⚠️\s*/, ""), 200)}]` : `${botName}: ${clip(text, max)}${files}`;
    case "note":
      if (m.card) return `[Shown in the chat: ${m.card.kind === "reply" ? "Reply Desk message" : m.card.kind} ${m.card.id}${text ? ` — ${clip(text, 200)}` : ""}]`;
      return text && m.status !== "stopped" ? `[Note: ${clip(text, 300)}]` : null;
    case "tool": {
      const t = m.tool;
      if (!t) return null;
      const how = t.status === "denied" ? " (declined)" : t.isError ? " (failed)" : "";
      return `[${botName} used ${t.name}${how}${t.result ? `: ${clip(t.result.replace(/\s+/g, " "), 300)}` : ""}]`;
    }
  }
  return null;
}

/** Messages as a transcript, newest kept first when it doesn't all fit. */
export function transcript(botName: string, list: ChatMessage[], maxChars: number, perMessage = 1500): string {
  const lines: string[] = [];
  let used = 0;
  let skipped = 0;
  for (let i = list.length - 1; i >= 0; i--) {
    const l = lineFor(list[i], botName, perMessage);
    if (!l) continue;
    if (used + l.length + 1 > maxChars) {
      skipped = list.slice(0, i + 1).filter((m) => lineFor(m, botName)).length;
      break;
    }
    lines.unshift(l);
    used += l.length + 1;
  }
  if (skipped) lines.unshift(`(${skipped} earlier message${skipped === 1 ? "" : "s"} not shown: chat_search or chat_read can find them.)`);
  return lines.join("\n");
}

/**
 * What this AI family hasn't seen in this chat yet, as a block to put in front of the new message ("" = nothing).
 * `fresh`: it has no memory of the chat at all (gets the conversation so far). `exclude`: the messages being answered
 * now (sent as the new message itself).
 */
export function catchUp(botId: string, consumer: Consumer, o: { fresh: boolean; exclude?: Iterable<string>; maxChars?: number }): string {
  const bot = getBot(botId);
  const name = bot?.name ?? "Bot";
  const all = allMessages(botId);
  const skip = new Set(o.exclude ?? []);
  let from = 0;
  let waiting = new Set<string>();
  if (!o.fresh) {
    const mark = marks.get()[botId]?.[consumer];
    if (!mark) return "";
    const at = typeof mark === "string" ? mark : mark.at;
    waiting = new Set(typeof mark === "string" ? [] : mark.waiting ?? []);
    const i = all.findIndex((m) => m.id === at);
    if (i < 0) return "";
    from = i + 1;
  }
  // Messages that were still waiting when it last caught up come back in, in their place in the chat.
  const list = all.filter((m, i) => (i >= from || waiting.has(m.id)) && usable(m) && !skip.has(m.id));
  const text = transcript(name, list, o.maxChars ?? (o.fresh ? 16_000 : 10_000));
  if (!text.trim()) return "";
  return o.fresh
    ? `[The conversation so far in this chat with ${name}. Earlier replies may have come from a different AI (the phone's model, Claude, ChatGPT or another): they are all you, ${name}. Continue it as one conversation:\n${text}\n]`
    : `[Since you last replied in this chat, these happened (answered by another AI as ${name}, or added by DanDroid). Treat them as part of the conversation:\n${text}\n]`;
}

/** Keep one snapshot across all saves of a turn. Only its own output joins the messages it started with. */
export function beginChatTurn(botId: string, extra: (m: { role: string }) => Partial<ChatMessage> = () => ({})) {
  const seen = new Set(allMessages(botId).map(m => m.id));
  const add: typeof addMessage = (id, message) => {
    const saved = addMessage(id, { ...message, ...extra(message) });
    seen.add(saved.id);
    return saved;
  };
  const pending = (queued: string[]) => {
    const waiting = new Set(queued);
    for (const m of allMessages(botId)) if (!seen.has(m.id)) waiting.add(m.id);
    return [...waiting];
  };
  return { add, pending, mark: (consumer: Consumer, queued: string[]) => markSeen(botId, consumer, pending(queued)) };
}

/** This AI family has now seen everything in the chat, except `waiting` (still queued, answered in a later turn). */
export function markSeen(botId: string, consumer: Consumer, waiting: string[] = []) {
  const last = allMessages(botId).filter(usable).at(-1);
  marks.update((s) => {
    const b = (s[botId] ??= {});
    if (last) b[consumer] = waiting.length ? { at: last.id, waiting } : last.id;
    else delete b[consumer];
  });
}
export const hasMark = (botId: string, consumer: Consumer) => Boolean(marks.get()[botId]?.[consumer]);
export function clearMarks(botId: string) {
  marks.update((s) => void delete s[botId]);
}

// ---------------- Across bots ----------------

/** Sources that are the person (not routines or DanDroid's own background jobs). */
const PERSON = /^(you|voice|call|assistant|share|notifications)$/;

interface Exchange { bot: Bot; at: string; q: string; a: string }

function exchanges(bot: Bot, since: number): Exchange[] {
  const out: Exchange[] = [];
  const all = allMessages(bot.id);
  for (let i = 0; i < all.length; i++) {
    const m = all[i];
    if (m.role !== "user" || !PERSON.test(m.source ?? "you") || new Date(m.at).getTime() < since) continue;
    let a = "";
    for (let j = i + 1; j < all.length && all[j].role !== "user"; j++) if (all[j].role === "assistant" && all[j].text?.trim() && all[j].status !== "error") a = all[j].text;
    out.push({ bot, at: m.at, q: m.text ?? "", a });
  }
  return out;
}

/**
 * The person's recent chats with the other bots, newest last, as a short block for the system prompt ("" = none).
 * Clipped to `maxChars`; older ones drop first.
 */
export function otherChats(botId: string, o: { maxChars?: number; hours?: number; perItem?: number; now?: number } = {}): string {
  if (!acrossBots()) return "";
  const now = o.now ?? Date.now();
  const since = now - (o.hours ?? 72) * 3600_000;
  const max = o.maxChars ?? 3500;
  const per = o.perItem ?? 400;
  const all = listBots()
    .filter((b) => b.id !== botId)
    .flatMap((b) => exchanges(b, since))
    .sort((x, y) => x.at.localeCompare(y.at));
  const lines: string[] = [];
  let used = 0;
  for (let i = all.length - 1; i >= 0; i--) {
    const e = all[i];
    const l = `- With ${e.bot.name}, ${ago(e.at, now)}: Person: ${clip(e.q.replace(/\s+/g, " "), per)}${e.a ? ` / ${e.bot.name}: ${clip(e.a.replace(/\s+/g, " "), per)}` : ""}`;
    if (used + l.length > max) break;
    lines.unshift(l);
    used += l.length + 1;
  }
  if (!lines.length) return "";
  return `\n\n# The person's recent chats with their other bots\nSame person, same DanDroid: use these when they're relevant (e.g. "what did Researcher find?", "like I told Inbox"). chat_read or chat_search show more.\n${lines.join("\n")}`;
}

// ---------------- Tools: search and read any chat ----------------

function findBot(name: unknown): Bot | undefined {
  const n = String(name ?? "").trim().toLowerCase();
  if (!n) return undefined;
  return listBots().find((b) => b.id === n || b.name.toLowerCase() === n) ?? listBots().find((b) => b.name.toLowerCase().includes(n));
}

/** Words-based search through every bot's chat (or one bot's). */
export function searchChats(query: string, o: { bot?: string; limit?: number; callerId?: string } = {}): string {
  const words = query.toLowerCase().split(/\W+/).filter((w) => w.length > 1);
  if (!words.length) return "Give some words to look for.";
  const only = o.bot ? findBot(o.bot) : undefined;
  if (o.bot && !only) return `No bot called "${o.bot}". Bots: ${listBots().map((b) => b.name).join(", ")}.`;
  if (!acrossBots() && (!only || only.id !== o.callerId)) return "Searching other bots' chats is switched off (Settings → AI).";
  const hits: { score: number; at: string; line: string }[] = [];
  for (const b of only ? [only] : listBots()) {
    const conversations = [
      { label: "current", messages: allMessages(b.id) },
      ...archivedChats(b.id).map((chat) => ({ label: `saved ${chat.id}`, messages: chat.messages })),
    ];
    for (const conversation of conversations) for (const m of conversation.messages) {
      if (!usable(m)) continue;
      const full = lineFor(m, b.name, Number.MAX_SAFE_INTEGER);
      if (!full) continue;
      const low = full.toLowerCase();
      const matched = words.filter((word) => low.includes(word));
      const score = matched.length;
      if (!score) continue;
      const offset = Math.max(0, low.indexOf(matched[0]) - 150);
      const excerpt = `${offset ? "…" : ""}${full.slice(offset, offset + 500)}${offset + 500 < full.length ? "…" : ""}`;
      hits.push({ score, at: m.at, line: `${m.at.slice(0, 16).replace("T", " ")} · ${b.name} chat · ${excerpt} [${conversation.label}, message ${m.id}]` });
    }
  }
  hits.sort((a, b) => b.score - a.score || b.at.localeCompare(a.at));
  const top = hits.slice(0, o.limit ?? 15);
  return top.length ? top.map((h) => h.line).join("\n") : `Nothing found for "${query}".`;
}

/** The last messages of one bot's chat. */
export function readChat(botName: string, count = 30, callerId?: string, archiveId?: string, messageId?: string): string {
  const b = findBot(botName);
  if (!b) return `No bot called "${botName}". Bots: ${listBots().map((x) => x.name).join(", ")}.`;
  if (b.id !== callerId && !acrossBots()) return "Reading other bots' chats is switched off (Settings → AI).";
  const archive = archiveId ? archivedChats(b.id).find((chat) => chat.id === archiveId) : undefined;
  if (archiveId && !archive) return "No saved chat with that id.";
  const messages = (archive ? archive.messages : allMessages(b.id)).filter(usable);
  const size = Math.max(1, Math.min(200, count));
  const found = messageId ? messages.findIndex((m) => m.id === messageId) : -1;
  if (messageId && found < 0) return "No message with that id in this chat.";
  const from = found < 0 ? Math.max(0, messages.length - size) : Math.max(0, found - Math.floor(size / 2));
  const list = messages.slice(from, from + size);
  const lines = list.map((message) => {
    const line = lineFor(message, b.name, 1200);
    return line ? `${message.at} · ${message.id} · ${line}` : "";
  }).filter(Boolean);
  return lines.length ? `${b.name}'s ${archive ? `saved chat ${archive.id}` : "current chat"}:\n${clip(lines.join("\n"), 20_000)}` : `${b.name}'s chat is empty.`;
}
