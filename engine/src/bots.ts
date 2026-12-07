import fs from "node:fs";
import { collection, dataPath } from "./store.ts";
import { id, now } from "./util.ts";
import type { Msg } from "./types.ts";
import type { Attachment } from "./files.ts";
import { LATEST_ACCESS_UPDATE } from "./access-updates.ts";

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
  /** Claude Code / Codex conversation to resume (for the program in `cliSessionSub`; unset = the bot's own AI). */
  cliSession?: string;
  cliSessionSub?: string;
  /** Conversations with the other program (e.g. ChatGPT taking over from Claude), by subscription id. */
  cliSessions?: Record<string, string>;
  alwaysAllow: string[];
  /** Single tools switched off for this bot (bot editor / Settings → Tools). */
  disabledTools?: string[];
  /** The last access-rules update this bot was told about (see access-updates.ts). */
  accessSeen?: string;
}

export interface ChatMessage {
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
  /** Decision model suggestion on your own message (switch decisions.conversations): save as a loose end / memory. */
  noted?: { kind: "loose-end" | "remember"; status: "suggested" | "saved" | "dismissed" };
}

const botsFile = collection<Bot[]>("bots", []);
const DEFAULT_TOOLS: Bot["tools"] = { web: true, browser: true, apps: true, phone: false };
const toolGroups = Object.keys(DEFAULT_TOOLS) as (keyof Bot["tools"])[];

export const DEFAULT_BOTS: Partial<Bot>[] = [
  { name: "Maus", emoji: "🐭", color: "#1084fe", persona: "You are Maus, the user's main personal assistant. You are warm, brief and practical. You plan, delegate to tools, and check in before anything risky." },
  { name: "Researcher", emoji: "🔎", color: "#2a9d8f", persona: "You research topics thoroughly using web search and the browser, cite your sources with links, and summarise clearly for a non-technical reader." },
  { name: "Inbox", emoji: "📬", color: "#e76f51", persona: "You look after the user's email, calendar and messages through connected apps. You summarise what matters, draft replies for approval, and never send without approval." },
];

export function listBots(): Bot[] {
  return botsFile.get();
}

export function getBot(botId: string): Bot | undefined {
  return botsFile.get().find((b) => b.id === botId);
}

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
  let found: Bot | undefined;
  botsFile.update((all) => {
    found = all.find((b) => b.id === botId);
    if (found) Object.assign(found, patch, { id: found.id, createdAt: found.createdAt });
  });
  if (!found) throw new Error("No such bot");
  return found;
}

export function deleteBot(botId: string) {
  botsFile.update((all) => {
    const i = all.findIndex((b) => b.id === botId);
    if (i >= 0) all.splice(i, 1);
  });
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
