import { collection } from "./store.ts";

/**
 * DanDroid's own record of one chat thread, kept apart from whichever AI answers.
 * Every turn (the person's message, the reply, each tool action as a short summary) is saved with its time, AI and model,
 * together with a small "working memory": the task, the things already found, any draft waiting for approval.
 * The working memory is filled in from what really happened (tool calls and results), never by asking an AI to remember.
 * When the bot changes AI, the new one is sent this same record, so the conversation carries on instead of restarting.
 * Nothing here writes message text to the log, and secrets are removed before anything is saved.
 */

export interface Turn {
  at: string;
  role: "user" | "assistant" | "tool";
  text: string;
  provider?: string;
  model?: string;
  /** Tool turns: the tool's name. */
  tool?: string;
  /** The API chat history (what an API AI is sent as messages) already holds this turn. */
  inHistory?: boolean;
}

export interface MemoryItem {
  /** Email thread id, Reply Desk id or subject: what the item is called. */
  key: string;
  /** One short line: subject, sender, date, thread id and a short excerpt. */
  label: string;
}

export interface MemoryDraft {
  /** The Reply Desk message (or tool) it belongs to. */
  key: string;
  to?: string;
  subject?: string;
  /** Exactly as written. */
  text: string;
  at: string;
}

export interface WorkingMemory {
  task?: string;
  items: MemoryItem[];
  drafts: MemoryDraft[];
}

interface Thread {
  turns: Turn[];
  memory: WorkingMemory;
}

const MAX_TURNS = 1000;
const MAX_ITEMS = 8;
const MAX_DRAFTS = 5;
const EXCERPT = 100;

const thread = (botId: string) => collection<Thread>(`chats/thread-${botId}`, { turns: [], memory: { items: [], drafts: [] } });
const data = (botId: string): Thread => {
  const t = thread(botId).get();
  t.turns ??= [];
  t.memory ??= { items: [], drafts: [] };
  t.memory.items ??= [];
  t.memory.drafts ??= [];
  return t;
};

const flat = (s: string) => s.replace(/\s+/g, " ").trim();
const cut = (s: string, n: number) => (s.length <= n ? s : `${s.slice(0, n - 1).trimEnd()}…`);

/** Takes out anything that looks like a key, token, password, card number, link with a query or a long account id. */
export function redact(text: string): string {
  return String(text ?? "")
    .replace(/\bBearer\s+\S+/gi, "[removed]")
    .replace(/\beyJ[A-Za-z0-9_-]{10,}(?:\.[A-Za-z0-9_-]+){0,2}/g, "[removed]")
    .replace(/\b(?:sk|pk|or|rk|ghp|gho|xox[a-z]?)[-_][A-Za-z0-9_-]{6,}/g, "[removed]")
    .replace(/\bya29\.[A-Za-z0-9._-]+/g, "[removed]")
    .replace(/\b(api[_ -]?key|access[_ -]?token|refresh[_ -]?token|token|secret|password|passcode|authorization|account[_ -]?id|auth)(["']?\s*[:=]\s*["']?)[^\s"',;}]{4,}/gi, "$1$2[removed]")
    .replace(/(https?:\/\/[^\s?"')]+)\?\S*/gi, "$1")
    .replace(/\b(?:\d[ -]?){13,19}\b/g, "[removed]")
    .replace(/\b(?=[A-Za-z0-9_-]*\d)[A-Za-z0-9_-]{28,}\b/g, "[removed]");
}

const safe = (s: unknown, n: number) => cut(redact(flat(typeof s === "string" ? s : s == null ? "" : JSON.stringify(s))), n);

// ---------------- Saving turns ----------------

function push(botId: string, t: Omit<Turn, "at">) {
  thread(botId).update((d) => {
    d.turns ??= [];
    d.turns.push({ at: new Date().toISOString(), ...t });
    if (d.turns.length > MAX_TURNS) d.turns.splice(0, d.turns.length - MAX_TURNS);
  });
}

/** Words that end a task on the person's say-so: the working memory is cleared. */
const CANCEL = /^\s*(?:ok(?:ay)?[, ]+|please\s+)?(cancel(?:led)?\b|never\s?mind\b|forget (?:it|that|about)\b|scrap (?:that|it)\b|drop (?:it|that)\b|stop (?:that|this)\b|don'?t (?:send|bother|worry)\b)/i;
/** A short follow-up points at the current task; it doesn't replace it. */
const FOLLOW_UP = /\b(previous|that|this|it|those|them|above|earlier|same|last)\b|^\s*(yes|yeah|yep|ok|okay|sure|go ahead|do it|please|thanks|thank you|no)\b/i;

export function recordUser(botId: string, text: string) {
  const clean = safe(text, 4000);
  push(botId, { role: "user", text: clean });
  const mem = data(botId).memory;
  if (CANCEL.test(text)) {
    thread(botId).update((d) => void (d.memory = { items: [], drafts: [] }));
    return;
  }
  const words = flat(text).split(" ").length;
  if (!mem.task || !(words <= 10 && FOLLOW_UP.test(text))) thread(botId).update((d) => void (d.memory.task = cut(clean, 160)));
}

/** The person's newest `n` messages went into the API chat history (an API AI holds them itself). */
export function markInHistory(botId: string, n: number) {
  thread(botId).update((d) => {
    for (let i = d.turns.length - 1; i >= 0 && n > 0; i--) {
      if (d.turns[i].role !== "user") continue;
      d.turns[i].inHistory = true;
      n--;
    }
  });
}

export function recordAssistant(botId: string, text: string, o: { provider?: string; model?: string; inHistory?: boolean } = {}) {
  if (!text.trim()) return;
  push(botId, { role: "assistant", text: safe(text, 4000), ...o });
}

// ---------------- Tool results: short summaries and facts ----------------

interface Found {
  key: string;
  subject?: string;
  from?: string;
  date?: string;
  thread?: string;
  excerpt?: string;
}

const pick = (o: Record<string, unknown>, names: string[]): unknown => {
  for (const n of names) if (o[n] != null && o[n] !== "") return o[n];
  for (const k of Object.keys(o)) if (names.includes(k.toLowerCase())) return o[k];
  return undefined;
};
const asText = (v: unknown): string => {
  if (v == null) return "";
  if (typeof v === "string") return v;
  if (typeof v === "number") return v > 1e11 ? new Date(v).toISOString().slice(0, 16).replace("T", " ") : String(v);
  if (typeof v === "object") {
    const o = v as Record<string, unknown>;
    return asText(o.name ?? o.email ?? o.address ?? "");
  }
  return "";
};

/** Finds email-like or Reply Desk-like records anywhere in a tool's JSON result. */
function findRecords(v: unknown, out: Found[], depth = 0) {
  if (depth > 6 || out.length >= 10 || v == null || typeof v !== "object") return;
  if (Array.isArray(v)) {
    for (const x of v.slice(0, 10)) findRecords(x, out, depth + 1);
    return;
  }
  const o = v as Record<string, unknown>;
  const thread = asText(pick(o, ["threadId", "thread_id", "threadid"]));
  const subject = asText(pick(o, ["subject", "title"]));
  const from = asText(pick(o, ["from", "sender", "fromAddress", "from_email", "sender_name"]));
  const id = asText(pick(o, ["id"]));
  if (thread || (subject && (from || id)) || (id && from)) {
    out.push({
      key: thread || id || subject,
      subject,
      from,
      date: asText(pick(o, ["date", "messageTimestamp", "internalDate", "receivedAt", "at", "timestamp"])),
      thread,
      excerpt: asText(pick(o, ["snippet", "preview", "messageText", "text", "excerpt", "body"])),
    });
    return;
  }
  for (const x of Object.values(o)) findRecords(x, out, depth + 1);
}

const labelOf = (f: Found) =>
  [
    f.subject && `subject "${safe(f.subject, 80)}"`,
    f.from && `from ${safe(f.from, 60)}`,
    f.date && `date ${safe(f.date, 30)}`,
    f.thread && `thread ${safe(f.thread, 30)}`,
    f.excerpt && `excerpt "${safe(f.excerpt, EXCERPT)}"`,
  ].filter(Boolean).join(", ");

/** What is saved about a tool result: a few fields and a short excerpt, never the whole body. */
export function summariseResult(result: string): { summary: string; found: Found[] } {
  let json: unknown;
  try {
    json = JSON.parse(result);
  } catch {
    /* plain text */
  }
  const found: Found[] = [];
  if (json !== undefined) findRecords(json, found);
  if (found.length) {
    const shown = found.slice(0, 3).map(labelOf).join(" | ");
    return { summary: cut(`${found.length} item${found.length === 1 ? "" : "s"}: ${shown}`, 400), found };
  }
  return { summary: safe(result, 160), found };
}

const WRITES_DRAFT = /draft/i;
const SENDS = /(^|[_.\- ])(send|reply|forward)([_.\- ]|$)/i;
const text = (v: unknown) => (typeof v === "string" ? v : "");

export function recordTool(botId: string, name: string, input: unknown, result: string, o: { isError?: boolean; denied?: boolean; provider?: string; model?: string; inHistory?: boolean } = {}) {
  const inp = (input ?? {}) as Record<string, unknown>;
  const { summary, found } = summariseResult(result);
  const status = o.denied ? " (the person said no)" : o.isError ? " (failed)" : "";
  const about = [inp.id, inp.threadId, inp.thread_id, inp.query].map((x) => (typeof x === "string" ? safe(x, 40) : "")).find(Boolean);
  push(botId, { role: "tool", tool: name, text: `${name}${about ? ` ${about}` : ""}${status}: ${summary}`, provider: o.provider, model: o.model, inHistory: o.inHistory });
  if (o.isError || o.denied) return;

  thread(botId).update((d) => {
    const m = d.memory;
    // Things the tool showed: kept as short lines, newest last.
    for (const f of found) {
      const label = labelOf(f);
      m.items = m.items.filter((i) => i.key !== f.key);
      m.items.push({ key: f.key, label });
    }
    m.items = m.items.slice(-MAX_ITEMS);
    // A draft is kept exactly as written.
    const body = text(inp.text) || text(inp.body) || text(inp.message_body) || text(inp.message);
    if (WRITES_DRAFT.test(name) && body) {
      const key = String(inp.id ?? inp.draft_id ?? inp.threadId ?? inp.thread_id ?? name);
      const to = text(inp.to) || text(inp.recipient_email) || text(inp.recipient);
      m.drafts = m.drafts.filter((x) => x.key !== key);
      m.drafts.push({ key, ...(to ? { to: safe(to, 120) } : {}), ...(text(inp.subject) ? { subject: safe(inp.subject, 120) } : {}), text: redact(body), at: new Date().toISOString() });
      m.drafts = m.drafts.slice(-MAX_DRAFTS);
    }
    // Handled or no-reply: that message's items and draft are done with.
    if (name === "reply_desk_mark" && (inp.status === "handled" || inp.status === "no-reply")) {
      const key = String(inp.id ?? "");
      m.items = m.items.filter((i) => i.key !== key);
      m.drafts = m.drafts.filter((x) => x.key !== key);
      if (!m.items.length && !m.drafts.length) m.task = undefined;
    }
    // A send that went through finishes the task.
    else if (SENDS.test(name) && !WRITES_DRAFT.test(name) && !/^reply_desk_/.test(name)) d.memory = { items: [], drafts: [] };
  });
}

// ---------------- Reading it back ----------------

export const workingMemory = (botId: string): WorkingMemory => data(botId).memory;
export const turns = (botId: string): Turn[] => data(botId).turns;
/** The AI that gave the latest reply in this thread. */
export const lastAnswerer = (botId: string): string | undefined => [...data(botId).turns].reverse().find((t) => t.role === "assistant")?.provider;

/** Clears the whole thread record (a cleared or deleted chat). */
export function clearThread(botId: string) {
  thread(botId).set({ turns: [], memory: { items: [], drafts: [] } });
}

/** Ends the task from outside the chat (e.g. a draft was sent or discarded in its card). */
export function clearMemory(botId: string, key?: string) {
  thread(botId).update((d) => {
    if (!key) d.memory = { items: [], drafts: [] };
    else {
      d.memory.items = d.memory.items.filter((i) => i.key !== key);
      d.memory.drafts = d.memory.drafts.filter((x) => x.key !== key);
    }
  });
}

const stamp = (at: string) => `${at.slice(0, 16).replace("T", " ")}Z`;
const who = (t: Turn) => (t.provider ? ` via ${t.provider}${t.model ? `/${t.model}` : ""}` : "");

export interface PendingCard {
  title: string;
  detail: string;
}

/** The working memory as text. Pending approvals come live from the approval cards, exactly as the person was shown them. */
export function memoryText(botId: string, pending: PendingCard[] = []): string {
  const m = data(botId).memory;
  const lines: string[] = [];
  if (m.task) lines.push(`- Current task: ${m.task}`);
  for (const i of m.items) lines.push(`- Already identified: ${i.label}`);
  for (const dr of m.drafts) lines.push(`- Draft awaiting approval (NOT sent)${dr.to ? `, to ${dr.to}` : ""}${dr.subject ? `, subject "${dr.subject}"` : ""}, exact text:\n"""\n${dr.text}\n"""`);
  for (const p of pending) lines.push(`- Pending approval, waiting for the person: ${redact(p.title)}\n"""\n${redact(p.detail)}\n"""`);
  return lines.length ? `Working memory (facts DanDroid saved):\n${lines.join("\n")}` : "";
}

const LATEST_FULL = 3;

/** A turn is the person's message and everything that followed until their next one. */
function groupTurns(all: Turn[]): Turn[][] {
  const out: Turn[][] = [];
  for (const t of all) {
    if (t.role === "user" || !out.length) out.push([t]);
    else out[out.length - 1].push(t);
  }
  return out;
}

const full = (t: Turn) => `[${stamp(t.at)}${who(t)}] ${t.role === "user" ? "Person" : t.role === "assistant" ? "You" : "Tool"}: ${t.text}`;
const condensed = (g: Turn[]) => {
  const asked = g.find((t) => t.role === "user");
  const said = g.filter((t) => t.role === "assistant").map((t) => t.text).join(" ");
  const ran = [...new Set(g.filter((t) => t.role === "tool").map((t) => t.tool))].slice(0, 5);
  return `- [${stamp(g[0].at)}] ${asked ? `Person: ${cut(flat(asked.text), 120)}` : "(no message)"}${said ? ` You: ${cut(flat(said), 160)}` : ""}${ran.length ? ` Tools: ${ran.join(", ")}.` : ""}`;
};

export interface ContextOptions {
  /** "all": every saved turn (a program AI that keeps no history of ours). "outside-history": only turns the API chat history lacks. "none": working memory only. */
  turns: "all" | "outside-history" | "none";
  pending?: PendingCard[];
  /** The person's newest messages are sent on their own with the request: leave them out of the list. */
  omitLatestUsers?: number;
  /** Most characters for the older turns (the working memory and the latest three turns are always kept). */
  maxChars?: number;
}

/**
 * The saved context for one request: the working memory, then the earlier turns.
 * The latest three turns stay in full; older turns shrink to one line each, oldest dropped first when it is too long.
 */
export function contextBlock(botId: string, o: ContextOptions): string {
  const memory = memoryText(botId, o.pending);
  let list = o.turns === "none" ? [] : turns(botId).filter((t) => o.turns === "all" || !t.inHistory);
  for (let n = o.omitLatestUsers ?? 0; n > 0; n--) {
    const i = list.map((t) => t.role).lastIndexOf("user");
    if (i < 0) break;
    list = [...list.slice(0, i), ...list.slice(i + 1)];
  }
  const groups = groupTurns(list);
  const keep = groups.slice(-LATEST_FULL);
  const older = groups.slice(0, groups.length - keep.length);
  const recent = keep.flat().map(full);
  const budget = (o.maxChars ?? 12_000) - recent.reduce((a, s) => a + s.length, 0);
  // Newest older turns first, as many as fit.
  const lines: string[] = [];
  let used = 0;
  for (let i = older.length - 1; i >= 0; i--) {
    const l = condensed(older[i]);
    if (used + l.length > budget) break;
    used += l.length;
    lines.unshift(l);
  }
  const left = older.length - lines.length;
  const parts: string[] = [];
  if (memory) parts.push(memory);
  if (lines.length || left) parts.push(`Earlier in this chat (shortened):\n${left ? `- (${left} older turn${left === 1 ? "" : "s"} left out to save space)\n` : ""}${lines.join("\n")}`.trimEnd());
  if (recent.length) parts.push(`Latest turns:\n${recent.join("\n")}`);
  if (!parts.length) return "";
  return `[DanDroid's saved record of this chat. It carries on across AI changes: use it, and don't ask the person for anything listed here. A draft above has NOT been sent: never send, resend or change it unless the person approves its exact text.\n${parts.join("\n\n")}]`;
}
