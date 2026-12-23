/**
 * Several requests at once in one chat.
 *
 * When a bot is busy and the person asks for something new, the new request gets its own worker straight away instead
 * of waiting. A worker is the same bot (same memory, tools, approvals and settings) with its own private working
 * notes, so two requests never mix. Its answer goes back into the bot's one chat, marked with what it answers.
 *
 * This file holds only what the rest of the engine needs to tell a worker from its bot. agent.ts runs them.
 *  - A worker's id is "<bot id>-side-<hex>". `homeOf` gives the bot it belongs to.
 *  - While a worker runs, tools see the real bot (so a routine or a reminder belongs to it). `workerFor` says which
 *    worker the code is running for, so live activity, approvals and "did the person ask?" go to the right request.
 */
import { AsyncLocalStorage } from "node:async_hooks";
import { randomBytes } from "node:crypto";

/** The bot's own turn plus this many workers can run together; more wait for a free place. */
export const MAX_SIDE = 3;
const ID = /-side-[0-9a-f]{8}$/;

export const isSide = (id: string) => ID.test(id);
export const homeOf = (id: string) => id.replace(ID, "");

/** What belongs to a worker alone (its own AI conversation). Everything else is the bot's. */
export interface SideState {
  cliSession?: string;
  cliSessionSub?: string;
  cliSessions?: Record<string, string>;
  unread?: number;
  lastMessageAt?: string;
  accessSeen?: string;
}
const OWN = new Set(["cliSession", "cliSessionSub", "cliSessions", "unread", "lastMessageAt", "accessSeen"]);
const open = new Map<string, SideState>();

export function openSide(botId: string, state: SideState): string {
  const id = `${homeOf(botId)}-side-${randomBytes(4).toString("hex")}`;
  open.set(id, state);
  return id;
}
export const closeSide = (id: string) => void open.delete(id);
export const sideState = (id: string) => open.get(id);
export const sidesOf = (botId: string) => [...open.keys()].filter((id) => homeOf(id) === botId);

/** Splits a change to a worker: its own part is kept here, the rest is returned for the bot itself. */
export function keepOwn<T extends object>(id: string, patch: T): Partial<T> {
  const state = open.get(id);
  const rest: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(patch)) {
    if (!OWN.has(k)) rest[k] = v;
    else if (state) (state as Record<string, unknown>)[k] = v;
  }
  return rest as Partial<T>;
}

const context = new AsyncLocalStorage<string>();
/** Runs `fn` as this bot or worker (tools, approvals and activity inside it belong to it). */
export const runAs = <T>(id: string, fn: () => T): T => context.run(id, fn);
/** The worker this code runs for when it belongs to `botId`, else the bot itself. */
export function workerFor(botId: string): string {
  const id = context.getStore();
  return id && id !== botId && open.has(id) && homeOf(id) === botId ? id : botId;
}

// ---------------- Is this new, or about what's already being done? ----------------

/** Openers that change or add to the request before ("actually…", "make it Saturday", "also…"). */
const CARRIES_ON = /^(?:(?:oh|ok|okay|sorry|hey)[\s,]+)*(?:no\b|nope\b|yes\b|yep\b|yeah\b|not that|actually\b|wait\b|i mean|i meant|instead\b|rather\b|also\b|and\b|but\b|plus\b|except\b|only\b|or\b|make (?:it|that|them)\b|change (?:it|that|them)\b|cancel (?:it|that|them)\b|stop\b|never ?mind|forget (?:it|that)|thanks\b|thank you|same (?:for|with)|what about\b|how about\b|how(?:'s| is) (?:it|that)|are you (?:done|finished|still)|any (?:luck|news|update)|use (?:the|that|this) (?:other|first|second|third|last|same)\b)/i;
/** Words that point back at something ("send it to Mum", "is that open today?"). */
const POINTS_BACK = /\b(?:it|that|this|these|those|them|they|he|she|him|her|there|one|ones|same|above|previous)\b/i;

/** True when a message only makes sense with the request that's already running, so it should wait for it. */
export function carriesOn(text: string): boolean {
  const t = text.trim().replace(/\s+/g, " ");
  if (!t) return true;
  if (CARRIES_ON.test(t)) return true;
  // Short and pointing back. A longer message explains itself, even with "it" in it.
  return t.split(" ").length <= 9 && POINTS_BACK.test(t.replace(/\b(?:this|that) (?:morning|afternoon|evening|week|weekend|month|year|term|arvo)\b/gi, "").replace(/\bis there\b|\bare there\b|\bthere(?:'s| is| are)\b/gi, "").replace(/^(?:is|was|will|does|did) it\b/i, ""));
}
