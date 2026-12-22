/**
 * Decision Intelligence in chats (switch decisions.conversations): after you send a chat message, the on-phone
 * Decision model checks whether it sounds like something you plan to do (a loose end) or something worth
 * remembering. If so, a small suggestion appears under your message. Nothing is saved unless you tap Save.
 *
 * Plain code decides first: only your own typed messages, of a sensible length, never anything that looks like a
 * password, code, card or account number (those are never passed to any model), and never something already saved.
 */
import { getBot, patchMessage, messages, type ChatMessage } from "./bots.ts";
import { emit } from "./events.ts";
import { feature } from "./features.ts";
import { readMemory } from "./memory.ts";
import { dropLine, keyOf, remember, savedFrom, undoRemembered } from "./remembered.ts";
import { setKind, itemId } from "./memory-layers/layers.ts";
import { TASKS } from "./decision/tasks.ts";
import type { Result } from "./decision/decide.ts";
import { decisionPrefs } from "./decision/manager.ts";

export type NoteKind = "loose-end" | "remember";
export interface Noted {
  kind: NoteKind;
  status: "suggested" | "saved" | "dismissed";
}

type Decider = (kind: "commitment" | "memory", state: Record<string, unknown>) => Promise<Pick<Result, "key" | "fallback">>;
let decider: Decider = async (kind, state) => {
  const { decide } = await import("./decision/manager.ts");
  // Your message as data; the options are the fixed commitment / memory ones in tasks.ts.
  return decide(TASKS[kind](state), { source: "chat" });
};
let budgetMs = 30_000;
/** Tests replace the decision model and the time limit. */
export const setConversationDeciderForTests = (f: Decider, ms = 30_000) => void ((decider = f), (budgetMs = ms));

const tidy = (s: string) => s.replace(/\s+/g, " ").trim();

/**
 * Anything that might be a secret or a private number: passwords, PINs, one-time / verification codes, card,
 * account or BSB numbers, keys and tokens. Such messages are skipped entirely; they never reach any model.
 */
export function looksPrivate(text: string): boolean {
  if (/\b(pass ?words?|passcodes?|pins?|otps?|one[- ]time|verification|security code|2fa|mfa|cvv|cvc|bsb|account (no|number)|card (no|number)|api[- ]?key|tokens?|secret|login code|sign[- ]in code|recovery code|seed phrase|private key)\b/i.test(text)) return true;
  if (/\d[\d\s-]{4,}\d/.test(text) && /\d{4,}|\d{3}[\s-]\d{3}/.test(text)) return true; // long digit runs (codes, cards, accounts, phone numbers)
  if (/[A-Za-z0-9_\-+/=]{24,}/.test(text) && !/^https?:\/\//i.test(text)) return true; // token-like strings
  if (/\bhttps?:\/\//i.test(text)) return true; // links can carry session tokens
  return false;
}

const alreadySaved = (text: string) => {
  const id = itemId("me", text);
  return readMemory("about-me").split("\n").some((l) => {
    const m = /^[-*]\s*(?:\d{4}-\d{2}-\d{2}:\s*)?(.+)$/.exec(l.trim());
    return m ? itemId("me", m[1]) === id : false;
  });
};

/** Plain-code checks: is this message one the Decision model may look at? */
export function eligible(m: Pick<ChatMessage, "role" | "source" | "text" | "attachments">): boolean {
  if (m.role !== "user" || (m.source ?? "you") !== "you" || m.attachments?.length) return false;
  const t = tidy(m.text);
  if (t.length < 12 || t.length > 400 || t.split(" ").length < 3) return false;
  if (looksPrivate(t)) return false;
  return !alreadySaved(t);
}

function setNoted(botId: string, msgId: string, noted: Noted) {
  if (patchMessage(botId, msgId, { noted } as Partial<ChatMessage>)) emit("message.updated", { botId, messageId: msgId });
}

/**
 * Ask the Decision model about one message you sent. Loose end first ("commitment": yes), then worth remembering
 * ("memory": keep). Anything else (no, unsure, no answer, error, slow): no suggestion, as before.
 */
export async function checkMessage(botId: string, m: ChatMessage): Promise<NoteKind | null> {
  if (!feature("decisions.conversations") || decisionPrefs().mode === "disabled" || !eligible(m)) return null;
  const message = tidy(m.text);
  const ask = (async (): Promise<NoteKind | null> => {
    try {
      const c = await decider("commitment", { message });
      if (!c.fallback && c.key === "yes") return "loose-end";
      const r = await decider("memory", { message });
      if (!r.fallback && r.key === "keep") return "remember";
    } catch {
      /* no answer: no suggestion */
    }
    return null;
  })();
  let timer: NodeJS.Timeout | undefined;
  const kind = await Promise.race([ask, new Promise<null>((res) => (timer = setTimeout(() => res(null), budgetMs)))]);
  clearTimeout(timer);
  if (kind) setNoted(botId, m.id, { kind, status: "suggested" });
  return kind;
}

/** Your answer to a suggestion: Undo takes a saved one out again; Save puts the message in your shared memory ("about me"); Not now hides it. */
export function answerNote(botId: string, msgId: string, action: unknown): Noted {
  if (action !== "save" && action !== "dismiss" && action !== "undo") throw new NoteError("Choose save or dismiss.");
  if (!getBot(botId)) throw new NoteError("No such bot.");
  const m = messages(botId, undefined, 100_000).find((x) => x.id === msgId) as (ChatMessage & { noted?: Noted }) | undefined;
  if (!m?.noted) throw new NoteError("There's no suggestion on this message.");
  if (action === "undo") {
    if (m.noted.status !== "saved") return m.noted;
    const rec = savedFrom(msgId);
    if (rec) undoRemembered(rec.id);
    else dropLine("about-me", keyOf(m.text)); // saved before Undo existed
    const noted: Noted = { ...m.noted, status: "dismissed" };
    setNoted(botId, msgId, noted);
    return noted;
  }
  if (m.noted.status !== "suggested") return m.noted;
  if (action === "dismiss") {
    const noted: Noted = { ...m.noted, status: "dismissed" };
    setNoted(botId, msgId, noted);
    return noted;
  }
  const text = tidy(m.text);
  remember({ text, where: "me", botId, messageId: msgId });
  setKind("me", text, m.noted.kind === "loose-end" ? "open-loop" : "note");
  const noted: Noted = { ...m.noted, status: "saved" };
  setNoted(botId, msgId, noted);
  return noted;
}

export class NoteError extends Error {}
