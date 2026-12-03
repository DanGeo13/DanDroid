import type { Block, Msg, ToolSpec } from "./types.ts";

/**
 * Keeps what is sent to the AI small: only the tools a routine needs, shorter tool
 * descriptions, shorter routine instructions, older chat history summarised.
 * Never drops the latest message, the work of the current turn (tool calls and the
 * results of actions that already ran) or anything waiting for approval.
 * Nothing here logs or stores message text.
 */

/** A rough count (about 4 characters per token). It is an estimate, labelled as one wherever it is shown. */
export const estimateTokens = (text: string) => Math.ceil(text.length / 4);
const jsonTokens = (v: unknown) => estimateTokens(JSON.stringify(v) ?? "");

// ---------------- Tools ----------------

/** Tools a built-in or known routine needs. "x*" matches every tool starting with x. Approvals are not affected. */
const READ_AND_TELL = ["web_search", "web_fetch", "browser_*", "notify_user", "ask_user", "memory_save", "skill_read", "file_read", "calendar_list", "composio__*"];
const ALLOW_BY_SYSTEM: Record<string, string[]> = {
  "morning-brief": ["morning_brief_prepare", "morning_brief_publish", "web_fetch", "notify_user", "ask_user", "memory_save", "skill_read", "file_read", "calendar_list", "calendar_create_event", "composio__*"],
};
/** School and clinic monitors (by title): reading and telling the person, never the full catalogue. */
const ALLOW_BY_TITLE: [RegExp, string[]][] = [
  [/school|compass|staff update/i, [...READ_AND_TELL, "calendar_create_event", "reply_desk_list", "reply_desk_show", "reply_desk_draft", "reply_desk_mark", "resource_save", "resource_search", "resource_tag"]],
  [/clinic|referral|appointment/i, [...READ_AND_TELL, "calendar_create_event", "reply_desk_list", "reply_desk_show", "reply_desk_draft", "reply_desk_mark", "resource_save", "resource_search", "resource_tag"]],
];

/** The tools a routine may be given: its own list, else the built-in one for its kind, else null (all of the bot's tools). */
export function routineAllowlist(r: { allowedTools?: string[]; system?: string; title?: string } | undefined): string[] | null {
  if (!r) return null;
  if (r.allowedTools?.length) return r.allowedTools;
  if (r.system && ALLOW_BY_SYSTEM[r.system]) return ALLOW_BY_SYSTEM[r.system];
  return ALLOW_BY_TITLE.find(([re]) => re.test(r.title ?? ""))?.[1] ?? null;
}

const matches = (list: string[], name: string) => list.some((a) => (a.endsWith("*") ? name.startsWith(a.slice(0, -1)) : a === name));

/** Only the allowed tools (no allowlist: unchanged). This never grants a tool the bot didn't already have. */
export function filterTools<T extends { spec: ToolSpec }>(tools: T[], allow: string[] | null): T[] {
  return allow ? tools.filter((t) => matches(allow, t.spec.name)) : tools;
}

const clipAt = (s: string, n: number) => (s.length <= n ? s : `${s.slice(0, n - 1).trimEnd()}…`);

/** Keeps the first sentence of a tool's description and shortens parameter notes. Names and types never change. */
export function slimSpec(spec: ToolSpec): ToolSpec {
  const first = spec.description.match(/^[\s\S]*?[.!?](?=\s|$)/)?.[0] ?? spec.description;
  const short = (v: unknown): unknown => {
    if (Array.isArray(v)) return v.map(short);
    if (!v || typeof v !== "object") return v;
    const o: Record<string, unknown> = {};
    for (const [k, x] of Object.entries(v)) o[k] = k === "description" && typeof x === "string" ? clipAt(x, 90) : short(x);
    return o;
  };
  return { ...spec, description: clipAt(first.length > 12 ? first : spec.description, 220), inputSchema: short(spec.inputSchema) as ToolSpec["inputSchema"] };
}

// ---------------- Routine instructions ----------------

/**
 * Shortens long routine instructions: removes repeated lines and example blocks and cuts
 * long bullet lists. The numbered steps and the sentences that say what to do stay.
 */
export function shortenInstructions(text: string, max = 2500): string {
  if (text.length <= max) return text;
  const out: string[] = [];
  const seen = new Set<string>();
  let bullets = 0;
  let cut = 0;
  let inExample = false;
  for (const line of text.split("\n")) {
    const t = line.trim();
    if (!t) {
      inExample = false;
      bullets = 0;
      out.push(line);
      continue;
    }
    if (/^(examples?|for example|e\.g\.|sample|reference)\b.*:$/i.test(t)) {
      inExample = true;
      cut++;
      continue;
    }
    if (inExample) {
      cut++;
      continue;
    }
    if (seen.has(t.toLowerCase()) && t.length > 12) {
      cut++;
      continue;
    }
    seen.add(t.toLowerCase());
    if (/^([-*•]|\(?[a-z]\))\s/.test(t) && ++bullets > 8) {
      cut++;
      continue;
    }
    out.push(line);
  }
  let s = out.join("\n").replace(/\n{3,}/g, "\n\n").trim();
  if (s.length > max) {
    cut++;
    s = `${s.slice(0, max).trimEnd()}…`;
  }
  return cut ? `${s}\n[Some repeated lists, examples and reference text were left out to keep this short.]` : s;
}

// ---------------- Chat history ----------------

export const HISTORY_TOKENS = 30_000;

const isTyped = (m: Msg) => m.role === "user" && m.content.some((b) => b.type === "text");
const msgTokens = (m: Msg) => jsonTokens(m.content.map((b) => (b.type === "image" ? { ...b, data: "" } : b))) + (m.content.some((b) => b.type === "image") ? 800 : 0);

/** One short line per older turn: what was asked, what was answered and which tools ran. No raw tool output. */
function summarise(turn: Msg[]): string {
  const asked = turn[0].content.filter((b) => b.type === "text").map((b: any) => b.text).join(" ").replace(/\s+/g, " ");
  const said = turn.filter((m) => m.role === "assistant").flatMap((m) => m.content.filter((b) => b.type === "text").map((b: any) => b.text)).join(" ").replace(/\s+/g, " ");
  const names = new Map<string, string>();
  for (const m of turn) for (const b of m.content) if (b.type === "tool_use") names.set(b.id, b.name);
  const ran = turn.flatMap((m) => m.content.flatMap((b) => (b.type === "tool_result" ? [`${names.get(b.toolUseId) ?? "tool"}${b.isError ? " (failed)" : " (done)"}`] : [])));
  return `- Asked: ${clipAt(asked, 140)}${said ? ` Answered: ${clipAt(said, 180)}` : ""}${ran.length ? ` Tools: ${[...new Set(ran)].slice(0, 6).join(", ")}.` : ""}`;
}

/**
 * Keeps the history under `maxTokens`, cutting only before a typed user message so a tool call is never separated
 * from its result. The latest typed message and everything after it (this turn's tool calls and results) are always kept.
 * Older turns that don't fit become a short summary at the start instead of disappearing.
 * `keepTurns` (default 1) is how many of the newest turns are kept in full.
 */
export function trimHistory(h: Msg[], maxTokens = HISTORY_TOKENS, keepTurns = 1): { messages: Msg[]; summarised: number; protectedTokens: number } {
  const starts = h.flatMap((m, i) => (isTyped(m) ? [i] : []));
  const last = starts.length ? starts[starts.length - 1] : 0;
  const tokens = h.map(msgTokens);
  const protectedTokens = tokens.slice(last).reduce((a, n) => a + n, 0);
  let total = tokens.reduce((a, n) => a + n, 0);
  if (total <= maxTokens) return { messages: h, summarised: 0, protectedTokens };
  // Turns, oldest first; drop from the oldest until it fits (the latest turn is never dropped).
  // The latest `keepTurns` turns (default: just the newest) are never dropped.
  const turns: [number, number][] = [];
  for (let i = 0; i < starts.length - Math.max(1, keepTurns); i++) turns.push([starts[i], starts[i + 1]]);
  let drop = 0;
  const budget = maxTokens - 400; // room for the summary
  while (drop < turns.length && total > budget) {
    const [a, b] = turns[drop];
    total -= tokens.slice(a, b).reduce((x, n) => x + n, 0);
    drop++;
  }
  if (!drop) return { messages: h, summarised: 0, protectedTokens };
  const cutTo = turns[drop - 1][1];
  const note = `[Earlier in this chat, shortened to save space:\n${turns.slice(0, drop).map(([a, b]) => summarise(h.slice(a, b))).slice(-12).join("\n")}]`;
  const rest = h.slice(cutTo);
  const first: Msg = { role: "user", content: [{ type: "text", text: note } as Block, ...rest[0].content] };
  return { messages: [first, ...rest.slice(1)], summarised: drop, protectedTokens };
}

// ---------------- One request ----------------

export interface Prepared {
  messages: Msg[];
  tools: ToolSpec[];
  tokens: { instructions: number; tools: number; history: number; toolResults: number; total: number };
  outcome: "sent" | "trimmed" | "too-large";
  summarised: number;
}

const toolResultTokens = (h: Msg[]) => h.reduce((a, m) => a + m.content.reduce((b, x) => b + (x.type === "tool_result" ? estimateTokens(x.content) : 0), 0), 0);

/**
 * Builds the smaller request and counts it before it is sent. With a model limit
 * (`limitTokens`) an over-limit request is trimmed first; if what must be kept still
 * doesn't fit, the outcome says so ("too-large") and nothing is dropped silently.
 */
export function prepareRequest(o: { system: string; history: Msg[]; tools: { spec: ToolSpec }[]; limitTokens?: number; slim?: boolean; keepTurns?: number }): Prepared {
  const specs = o.tools.map((t) => (o.slim === false ? t.spec : slimSpec(t.spec)));
  const instructions = estimateTokens(o.system);
  const toolTokens = jsonTokens(specs);
  const room = o.limitTokens ? Math.max(1000, Math.floor(o.limitTokens * 0.9) - instructions - toolTokens) : Infinity;
  const t = trimHistory(o.history, Math.min(HISTORY_TOKENS, room), o.keepTurns);
  const history = t.messages.reduce((a, m) => a + msgTokens(m), 0);
  const total = instructions + toolTokens + history;
  const tooLarge = Boolean(o.limitTokens) && total > o.limitTokens!;
  return {
    messages: t.messages,
    tools: specs,
    tokens: { instructions, tools: toolTokens, history, toolResults: toolResultTokens(t.messages), total },
    outcome: tooLarge ? "too-large" : t.summarised ? "trimmed" : "sent",
    summarised: t.summarised,
  };
}

// ---------------- Log ----------------

export interface RequestLog {
  at: string;
  bot: string;
  provider: string;
  model: string;
  routineId?: string;
  tokens: Prepared["tokens"];
  outcome: Prepared["outcome"] | "failed";
  estimated: true;
}
const recent: RequestLog[] = [];
export const recentRequests = () => recent.slice();

/** Writes one line of numbers: names and ids only, never message text, tool input or output, credentials or provider error bodies. */
export function logRequest(e: Omit<RequestLog, "at" | "estimated">) {
  const entry: RequestLog = { at: new Date().toISOString(), estimated: true, ...e };
  recent.push(entry);
  if (recent.length > 100) recent.shift();
  const t = e.tokens;
  console.log(`[request] bot="${e.bot}" provider=${e.provider} model=${e.model} routine=${e.routineId ?? "-"} outcome=${e.outcome} estimated_tokens: instructions=${t.instructions} tools=${t.tools} history=${t.history} tool_results=${t.toolResults} total=${t.total}`);
  return entry;
}
