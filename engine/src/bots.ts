import * as recipes from "./recipes/store.ts";
import fs from "node:fs";
import { collection, dataPath } from "./store.ts";
import { id, now } from "./util.ts";
import type { Msg } from "./types.ts";
import type { Attachment } from "./files.ts";
import { LATEST_ACCESS_UPDATE } from "./access-updates.ts";
import { homeOf, isSide, keepOwn, sideState } from "./side-work.ts";

export type ApprovalMode = "ask-risky" | "ask-all" | "auto";

export interface Bot {
  id: string;
  name: string;
  emoji: string;
  color: string;
  persona: string;
  providerId: string | null;
  model: string | null;
  approvalMode: ApprovalMode;
  tools: { web: boolean; browser: boolean; apps: boolean; phone: boolean };
  skills: string[];
  pinned: boolean;
  hidden: boolean;
  createdAt: string;
  lastMessageAt?: string;
  unread: number;
  /** ChatGPT conversation to resume (for the program in `cliSessionSub`; unset = the bot's own AI). */
  cliSession?: string;
  cliSessionSub?: string;
  /** Conversations with the other program (e.g. ChatGPT taking over from Claude), by subscription id. */
  cliSessions?: Record<string, string>;
  alwaysAllow: string[];
  /** Single tools switched off for this bot (bot editor / Apps and skills → Tools). */
  disabledTools?: string[];
  /** The last access-rules update this bot was told about (see access-updates.ts). */
  accessSeen?: string;
  /** A short-lived helper started by the main assistant (helpers.ts). It closes itself; see `HelperInfo`. */
  helper?: HelperInfo;
}

/** A temporary helper: what it's for, who started it, and when it closes. */
export interface HelperInfo {
  /** The job, in a line ("Compare three mini PCs under $400"). */
  job: string;
  /** The bot that started it (the main assistant). */
  startedBy: string;
  startedAt: string;
  /** When it closes: when its job is done, when the main chat starts a new conversation, or on a date. */
  closeWhen: "done" | "chat" | "date";
  /** For "date" (and as a safety net for the others): close at this time. */
  closeAt: string;
  /** The work-list task it's doing, if any. */
  taskId?: string;
}

export interface ChatMessage {
  recipe?: { id: string; title: string };
  route?: Pick<import("./model-router.ts").ModelChoice, "tier" | "effort" | "reason" | "escalatedFrom" | "model"> & { why?: string; /** The free service that answered (free-ai.ts). */ free?: string };
  id: string;
  role: "user" | "assistant" | "tool" | "note";
  text: string;
  at: string;
  tool?: { name: string; input?: unknown; result?: string; isError?: boolean; status: "running" | "done" | "denied" };
  status?: "streaming" | "done" | "error" | "stopped";
  source?: string;
  attachments?: Attachment[];
  /** A card shown in the chat (e.g. a Reply Desk message with its draft), the same in any bot's chat. */
  card?: { kind: "reply"; id: string };
  /** This line says "I'll remember: …" about a saved detail (remembered.ts), with Undo. */
  remembered?: { id: string; undone?: true };
  /** Your request while it waits or is worked on next to others; "stopped" when it was stopped (side-work.ts). */
  run?: "waiting" | "working" | "stopped";
  /** Which request this answers, when it isn't the one right above it. */
  replyTo?: { id: string; text: string };
  /** This line is a step-by-step offer (offers.ts), shown as its card. */
  offer?: { id: string };
  /** This line is a web page a bot has open (live-browser.ts), shown as its card. */
  browser?: { id: string };
  /** This line is a draft design to check (designs.ts), shown as its card. */
  design?: { id: string };
  /** Decision model suggestion on your own message (switch decisions.conversations): save as a loose end / memory. */
  noted?: { kind: "loose-end" | "remember"; status: "suggested" | "saved" | "dismissed" };
}

const botsFile = collection<Bot[]>("bots", []);
/** One-time changes to saved bots (so a later rename by the person is never undone). */
const botMigrations = collection<{ mainRenamed?: boolean }>("bot-migrations", {});
export const MAIN_PERSONA = "You are Main, the user's main personal assistant in DanDroid. You are warm, brief and practical. You plan, use tools, start short-lived helpers for separate jobs, and check in before anything risky.";
/** Claude model names a bot could have saved (Claude Code was removed in 0.17.87). */
export const CLAUDE_MODEL = /^(default|opus|sonnet|haiku|fable|claude[-\w.]*)$/i;
/**
 * Claude Code was removed in 0.17.87: bots set to it use ChatGPT, with Smart
 * model choice instead of a Claude model name (which ChatGPT wouldn't know).
 * Runs on every start, so a restored backup is moved too.
 */
botsFile.update((all) => {
  for (const b of all) {
    // A bot on the default AI with a Claude model name (the default was Claude): Smart choice instead.
    if (!b.providerId && b.model && b.model !== "default" && CLAUDE_MODEL.test(b.model)) b.model = "auto";
    if (b.providerId !== "claude" && b.providerId !== "claude-code" && b.providerId !== "anthropic") continue;
    b.providerId = "chatgpt";
    if (b.model && CLAUDE_MODEL.test(b.model) && b.model !== "default") b.model = "auto";
    b.cliSession = b.cliSessionSub === "chatgpt" ? b.cliSession : undefined;
    if (!b.cliSession) b.cliSessionSub = undefined;
    if (b.cliSessions) delete b.cliSessions.claude;
  }
});
const OLD_MAIN_PERSONA = "You are Maus, the user's main personal assistant. You are warm, brief and practical. You plan, delegate to tools, and check in before anything risky.";
const DEFAULT_TOOLS: Bot["tools"] = { web: true, browser: true, apps: true, phone: false };
const toolGroups = Object.keys(DEFAULT_TOOLS) as (keyof Bot["tools"])[];

export const DEFAULT_BOTS: Partial<Bot>[] = [
  { name: "Main", emoji: "🐭", color: "#1084fe", persona: MAIN_PERSONA },
  { name: "Researcher", emoji: "🔎", color: "#2a9d8f", persona: "You research topics thoroughly using web search and the browser, cite your sources with links, and summarise clearly for a non-technical reader." },
  { name: "Inbox", emoji: "📬", color: "#e76f51", persona: "You look after the user's email, calendar and messages through connected apps. You summarise what matters, draft replies for approval, and never send without approval." },
];

/** The main assistant: the bot named Main (or Maus, its old name), else the pinned bot, else the first. */
export function mainBot(bots = listBots()): Bot | undefined {
  const named = (n: string) => bots.find((b) => b.name.trim().toLowerCase() === n && !b.helper);
  return named("main") ?? named("maus") ?? bots.find((b) => b.pinned && !b.helper) ?? bots.find((b) => !b.helper) ?? bots[0];
}

export function listBots(): Bot[] {
  return botsFile.get();
}

export function getBot(botId: string): Bot | undefined {
  // A worker for one request (side-work.ts): the bot itself, with its own AI conversation.
  if (isSide(botId)) {
    const own = sideState(botId);
    const home = own && botsFile.get().find((b) => b.id === homeOf(botId));
    return home ? { ...home, cliSession: undefined, cliSessionSub: undefined, cliSessions: undefined, ...own, id: botId } : undefined;
  }
  return botsFile.get().find((b) => b.id === botId);
}

/** The bot a worker belongs to (or the bot itself). */
export const homeBot = (bot: Bot): Bot => (isSide(bot.id) ? getBot(homeOf(bot.id)) ?? bot : bot);

export function createBot(input: Partial<Bot>): Bot {
  const bot: Bot = {
    id: id("bot"),
    name: input.name?.trim() || "New bot",
    emoji: input.emoji || "🤖",
    color: input.color || "#6c757d",
    persona: input.persona ?? "",
    providerId: input.providerId ?? null,
    model: input.model ?? null,
    approvalMode: input.approvalMode ?? "ask-risky",
    tools: { ...DEFAULT_TOOLS, ...input.tools },
    skills: input.skills ?? [],
    pinned: input.pinned ?? false,
    hidden: false,
    createdAt: now(),
    unread: 0,
    alwaysAllow: [],
    // A new bot starts with today's rules: nothing to catch up on.
    accessSeen: LATEST_ACCESS_UPDATE,
  };
  botsFile.update((b) => void b.push(bot));
  return bot;
}

export function updateBot(botId: string, patch: Partial<Bot>): Bot {
  if (isSide(botId)) {
    const rest = keepOwn(botId, patch);
    if (Object.keys(rest).length) updateBot(homeOf(botId), rest);
    const worker = getBot(botId);
    if (!worker) throw new Error("No such bot");
    return worker;
  }
  let found: Bot | undefined;
  botsFile.update((all) => {
    found = all.find((b) => b.id === botId);
    if (found) Object.assign(found, patch, { id: found.id, createdAt: found.createdAt });
  });
  if (!found) throw new Error("No such bot");
  return found;
}

export function deleteBot(botId: string) {
  for (const r of recipes.list(botId)) recipes.remove(r.id);
  botsFile.update((all) => {
    const i = all.findIndex((b) => b.id === botId);
    if (i >= 0) all.splice(i, 1);
  });
  removeChatFiles(botId);
}

/** Deletes the chat files of a bot, or a finished worker's private notes. */
export function removeChatFiles(botId: string) {
  for (const f of [`messages-${botId}`, `history-${botId}`, `archives-${botId}`]) {
    const file = collection<unknown>(`chats/${f}`, []);
    file.set([]);
    file.flush();
    fs.rmSync(dataPath("chats", `${f}.json`), { force: true });
  }
}

export function ensureDefaultBots() {
  if (!botsFile.get().length) {
    DEFAULT_BOTS.forEach((b, i) => createBot({ ...b, pinned: i === 0 }));
    return;
  }
  // "Maus" is now "Main" (once; the person can rename it back in the bot's settings).
  if (!botMigrations.get().mainRenamed) {
    const maus = botsFile.get().find((b) => b.name.trim() === "Maus");
    if (maus) updateBot(maus.id, { name: "Main", persona: maus.persona === OLD_MAIN_PERSONA ? MAIN_PERSONA : maus.persona });
    botMigrations.set({ ...botMigrations.get(), mainRenamed: true });
  }
  const legacyBots = botsFile.get().filter((bot) =>
    bot.approvalMode == null || bot.alwaysAllow == null || toolGroups.some((group) => bot.tools?.[group] == null));
  for (const bot of legacyBots) {
    const tools = { ...DEFAULT_TOOLS };
    for (const group of toolGroups) tools[group] = bot.tools?.[group] ?? DEFAULT_TOOLS[group];
    updateBot(bot.id, { approvalMode: bot.approvalMode ?? "ask-risky", alwaysAllow: bot.alwaysAllow ?? [], tools });
  }
}

// Chat display messages and the model's history are kept per bot.
const msgs = (botId: string) => collection<ChatMessage[]>(`chats/messages-${botId}`, []);
const hist = (botId: string) => collection<Msg[]>(`chats/history-${botId}`, []);

export function messages(botId: string, before?: string, limit = 60): ChatMessage[] {
  const all = msgs(botId).get();
  let end = all.length;
  if (before) {
    const i = all.findIndex((m) => m.id === before);
    if (i >= 0) end = i;
  }
  return all.slice(Math.max(0, end - limit), end);
}

export function addMessage(botId: string, m: Omit<ChatMessage, "id" | "at"> & { id?: string }): ChatMessage {
  const full: ChatMessage = { id: m.id ?? id("msg"), at: now(), ...m } as ChatMessage;
  msgs(botId).update((a) => void a.push(full));
  return full;
}

export function patchMessage(botId: string, msgId: string, patch: Partial<ChatMessage>): ChatMessage | undefined {
  let found: ChatMessage | undefined;
  msgs(botId).update((a) => {
    found = a.find((x) => x.id === msgId);
    if (found) Object.assign(found, patch);
  });
  return found;
}

export function history(botId: string): Msg[] {
  return hist(botId).get();
}

export function setHistory(botId: string, h: Msg[]) {
  hist(botId).set(h);
}

export interface ArchivedChat {
  id: string;
  archivedAt: string;
  messages: ChatMessage[];
}
const archives = (botId: string) => collection<ArchivedChat[]>(`chats/archives-${botId}`, []);
export const archivedChats = (botId: string) => archives(botId).get();
export function deleteArchivedChat(botId: string, archiveId: string): boolean {
  const store = archives(botId);
  const index = store.get().findIndex((chat) => chat.id === archiveId);
  if (index < 0) return false;
  store.update((all) => void all.splice(index, 1));
  store.flush();
  return true;
}

/** Save before clearing so an interrupted operation can safely be retried. */
export function archiveChat(botId: string): ArchivedChat | null {
  if (!getBot(botId)) throw new Error("No such bot");
  const current = msgs(botId).get();
  if (!current.length) return null;
  const archiveId = current[0].id;
  let saved = archives(botId).get().find((chat) => chat.id === archiveId);
  if (!saved) {
    saved = { id: archiveId, archivedAt: now(), messages: current };
    archives(botId).update((all) => void all.push(saved!));
    archives(botId).flush();
  }
  if (saved.messages !== current) {
    saved.messages = current;
    archives(botId).flush();
  }
  clearChat(botId);
  msgs(botId).flush();
  hist(botId).flush();
  botsFile.flush();
  return saved;
}

export function clearChat(botId: string) {
  msgs(botId).set([]);
  hist(botId).set([]);
  updateBot(botId, { cliSession: undefined, cliSessionSub: undefined, cliSessions: undefined });
}

export function lastMessage(botId: string): ChatMessage | undefined {
  const a = msgs(botId).get();
  for (let i = a.length - 1; i >= 0; i--) if (a[i].role === "user" || a[i].role === "assistant") return a[i];
  return undefined;
}

/** A chat's name in lists: the first thing the person asked (short), else the first reply. */
export function chatTitle(list: ChatMessage[]): string {
  const first = list.find((m) => m.role === "user" && m.text.trim()) ?? list.find((m) => m.role === "assistant" && m.text.trim());
  const t = (first?.text ?? "").replace(/\[([^\]]+)\]\([^)]+\)/g, "$1").replace(/[*_`#>~]+/g, "").replace(/\s+/g, " ").trim();
  if (!t) return "Chat";
  return t.length > 60 ? `${t.slice(0, 59).trimEnd()}…` : t;
}

/** Earlier chats with a bot, newest first: what each was about and when it was last used. */
export function chatList(botId: string) {
  return archives(botId)
    .get()
    .map((c) => ({ id: c.id, title: chatTitle(c.messages), archivedAt: c.archivedAt, lastAt: c.messages[c.messages.length - 1]?.at ?? c.archivedAt, count: c.messages.length }))
    .sort((a, b) => b.lastAt.localeCompare(a.lastAt));
}

/** The AI's memory of a chat, rebuilt from what was said (text only; turns alternate and start with you). */
export function historyFrom(list: ChatMessage[]): Msg[] {
  const out: Msg[] = [];
  for (const m of list) {
    if ((m.role !== "user" && m.role !== "assistant") || !m.text.trim() || m.status === "error") continue;
    const last = out[out.length - 1];
    if (!last && m.role === "assistant") continue;
    if (last?.role === m.role) {
      const b = last.content[last.content.length - 1] as { type: string; text?: string };
      if (b?.type === "text") b.text = `${b.text}\n\n${m.text}`;
      else last.content.push({ type: "text", text: m.text } as Msg["content"][number]);
    } else out.push({ role: m.role, content: [{ type: "text", text: m.text } as Msg["content"][number]] });
  }
  return out;
}

/** Go back to an earlier chat: the current one is saved to the list first, then the earlier one carries on. */
export function reopenChat(botId: string, archiveId: string): ArchivedChat {
  if (!getBot(botId)) throw new Error("No such bot");
  const target = archives(botId).get().find((c) => c.id === archiveId);
  if (!target) throw new Error("No such saved chat");
  if (msgs(botId).get().length) archiveChat(botId);
  else clearChat(botId);
  archives(botId).update((all) => {
    const i = all.findIndex((c) => c.id === archiveId);
    if (i >= 0) all.splice(i, 1);
  });
  msgs(botId).set(target.messages);
  hist(botId).set(historyFrom(target.messages));
  archives(botId).flush();
  msgs(botId).flush();
  hist(botId).flush();
  return target;
}
