/**
 * Phone model first (Dan, 4 Dec 2026): while the on-phone model is running, it answers by default, and the bot's own
 * AI (Claude, ChatGPT…) takes over only when it's needed:
 *  - a big job (coding, research, long writing: the same rule as Smart model choice),
 *  - attachments, automations, or a request too long for the phone model's context window,
 *  - you say the answer was wrong or ask for Claude/ChatGPT,
 *  - the phone model says it can't (it needs a tool, live information, or isn't confident) or doesn't answer.
 * No second AI pass and no extra cost: escalation uses the AIs already set up. Every decision is logged (never the words).
 * Calls use it only when "also for calls" is on (the phone model can be slow to start talking).
 */
import { isRunnerUrl } from "./local-model.ts";
import { classify } from "./model-router.ts";
import { collection } from "./store.ts";
import { settings, type ProviderConfig } from "./settings.ts";

export const LOCAL_ID = "local";

/** The phone model writes exactly this (and nothing else) when the bot's own AI should answer instead. */
export const ESCALATE = "ESCALATE";

/** "That's wrong", "ask ChatGPT", "are you sure?": the bot's own AI should look at it. */
const WANTS_BETTER = /\b(that'?s (?:not right|wrong|incorrect)|(?:that|this) is (?:not right|wrong|incorrect)|not correct|you'?re wrong|are you sure|double.?check|check (?:that|it) (?:again|properly)|ask (?:chatgpt|gpt|online ai)|use (?:chatgpt|gpt|online ai)|(?:better|proper|smarter) (?:answer|model|ai))\b/i;

export interface Route {
  local: boolean;
  /** Plain words: why the phone model is or isn't answering. */
  reason: string;
}

export interface RouteInput {
  text: string;
  attachments: number;
  /** "you", "call", "routine", "assistant"… (sendToBot's source). */
  source: string;
  /** The bot's own AI. */
  own: ProviderConfig | undefined;
  /** The phone model is loaded and answering (from the app). */
  ready: boolean;
  /** Rough size of what would be sent (tokens) and the phone model's window. */
  promptTokens: number;
  contextSize: number;
}

export interface LocalFirstPrefs {
  on: boolean;
  calls: boolean;
}

/** On by default (Dan asked for it); only does anything while the on-phone model is set up and running. */
export const localFirstPrefs = (): LocalFirstPrefs => ({ on: false, calls: false, ...(settings().localFirst ?? {}) });

/** The "Local" provider pointed at the phone's model runner, if it's set up. */
export function phoneProvider(): ProviderConfig | undefined {
  const s = settings();
  const p = s.providers.find((x) => x.id === LOCAL_ID);
  // (Tests point it at a stand-in model.)
  const at = process.env.MAUSDROID_PHONE_MODEL_URL;
  const ours = at ? (p?.baseUrl ?? "").includes(at) : isRunnerUrl(p?.baseUrl);
  return p?.enabled && s.localModel?.model && ours ? p : undefined;
}

/** Decides who answers this request. Pure: the caller supplies readiness and sizes. */
export function route(i: RouteInput): Route {
  const prefs = localFirstPrefs();
  if (!prefs.on) return { local: false, reason: "phone model first is off" };
  if (!i.own || i.own.id === LOCAL_ID) return { local: false, reason: "the bot already uses the phone model" };
  if (i.source === "call" && !prefs.calls) return { local: false, reason: "calls use the bot's own AI" };
  if (i.source === "routine" || /^\[routine\]/.test(i.text)) return { local: false, reason: "automations use the bot's own AI" };
  if (!i.ready) return { local: false, reason: "the phone model isn't running" };
  if (i.attachments > 0) return { local: false, reason: "it has attachments" };
  if (WANTS_BETTER.test(i.text)) return { local: false, reason: "you asked for a better answer" };
  const c = classify(i.text, { attachments: i.attachments });
  if (c.tier === "heavy") return { local: false, reason: c.reason };
  // Leave room for the reply (about a quarter of the window).
  if (i.promptTokens > i.contextSize * 0.75) return { local: false, reason: "too long for the phone model" };
  return { local: true, reason: c.tier === "light" ? "quick request" : "everyday request" };
}

/** What the phone model is told on top of the bot's personality (short: it reads slowly on the phone's CPU). */
export const LOCAL_RULES = `You're answering on the person's phone with a small on-device model and no tools. If answering needs any action or tool (calendar, email, messages, files, reminders, the web, live or current information, looking something up in memory), or you're not confident the answer is accurate, reply with exactly ${ESCALATE} and nothing else — a stronger AI will take over. Otherwise answer directly. Never make up facts, names, numbers or dates.`;

/** True when a reply (so far) is the escalation word. */
export const isEscalation = (text: string) => new RegExp(`^\\W*${ESCALATE}\\b`, "i").test(text.trim());

// ---------------- Decision log (numbers and reasons only, never words) ----------------

interface Decision { at: string; bot: string; local: boolean; reason: string; escalated?: string; ms?: number }
const log = collection<{ recent: Decision[] }>("local-first", { recent: [] });

export function logDecision(d: Omit<Decision, "at">) {
  log.update((s) => {
    s.recent.push({ at: new Date().toISOString(), ...d });
    if (s.recent.length > 100) s.recent.splice(0, s.recent.length - 100);
  });
}

export function localFirstStatus() {
  const recent = log.get().recent;
  const day = recent.filter((d) => Date.now() - Date.parse(d.at) < 86_400_000);
  return {
    ...localFirstPrefs(),
    phoneModel: Boolean(phoneProvider()),
    today: { onPhone: day.filter((d) => d.local && !d.escalated).length, passedOn: day.filter((d) => !d.local || d.escalated).length },
    recent: recent.slice(-15).reverse(),
  };
}

// ---------------- Catching the bot's own AI up ----------------

/**
 * Claude / ChatGPT through a subscription keep their own copy of the chat, so turns the phone model answered are
 * handed to them with the next message they get (kept short; cleared once handed over).
 */
const pending = collection<Record<string, { q: string; a: string }[]>>("local-first-catchup", {});

export function noteLocalTurn(botId: string, q: string, a: string) {
  pending.update((s) => {
    const l = (s[botId] ??= []);
    l.push({ q: q.slice(0, 600), a: a.slice(0, 900) });
    while (l.length > 8 || l.reduce((n, t) => n + t.q.length + t.a.length, 0) > 5000) l.shift();
  });
}

export function takeCatchUp(botId: string): string {
  const l = pending.get()[botId] ?? [];
  if (!l.length) return "";
  pending.update((s) => void delete s[botId]);
  return `[Earlier in this chat, while you weren't involved, the phone's on-device model answered these. Treat them as part of the conversation:\n${l.map((t) => `Person: ${t.q}\nYou (on-device): ${t.a}`).join("\n")}\n]`;
}
