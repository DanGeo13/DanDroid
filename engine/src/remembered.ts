import * as activity from "./activity.ts";
import { looksLikeCode, looksSecret } from "./audit.ts";
import { addMessage, getBot, messages, patchMessage, type ChatMessage } from "./bots.ts";
import { emit } from "./events.ts";
import { itemId } from "./memory-layers/layers.ts";
import { appendMemory, readMemory, writeMemory } from "./memory.ts";
import { collection } from "./store.ts";
import { clip, id, lastIndex, lastOf, now } from "./util.ts";
import { addFact, forget, listFacts } from "./workflow/facts.ts";

/**
 * "I'll remember: …": every detail a bot saves about the person shows as a line in its chat with an Undo, and keeps
 * where it came from. The detail itself stays where it always was (the notes files and the facts list); a record here
 * only points at it, so an undone detail leaves no copy behind (just a fingerprint, so it isn't saved straight back).
 */
export interface Remembered {
  id: string;
  /** Fingerprint of the detail (see itemId); the words are looked up. */
  key: string;
  where: "me" | "bot" | "fact";
  factId?: string;
  botId?: string;
  at: string;
  /** What the person had just said, by message; or the routine (or paired app) that saved it. */
  messageId?: string;
  via?: string;
  /** The "I'll remember" line in the chat. */
  noteId?: string;
  undone?: true;
}
const store = collection<Remembered[]>("remembered", []);

const tidy = (s: string) => s.replace(/\s+/g, " ").trim();
const DATED = /^[-*]\s*(?:(\d{4}-\d{2}-\d{2}):\s*)?(.+)$/;
const lineText = (l: string) => tidy(DATED.exec(l.trim())?.[2] ?? l);
const fileOf = (r: Pick<Remembered, "where" | "botId">) => (r.where === "bot" ? r.botId ?? "" : "about-me");
export const keyOf = (text: string) => itemId("remembered", text);

/** Passwords, codes, keys and card numbers are never kept. */
const SECRET = /\b(password|passcode|passwd|pin|cvv|cvc)\b(\s+(number|code))?\s*(is|=|:)\s*\S/i;
export const mustNotKeep = (text: string) => looksSecret(text) || looksLikeCode(text) || SECRET.test(text);

/** The saved words, if they're still there (he can edit his notes by hand). */
function textOf(r: Remembered): string | undefined {
  if (r.undone) return undefined;
  if (r.where === "fact") return listFacts().find((f) => f.id === r.factId)?.text;
  return readMemory(fileOf(r)).split("\n").map(lineText).find((t) => t && keyOf(t) === r.key);
}

/** Takes out one line (the newest that says this) and leaves every other line exactly as it was. */
export function dropLine(file: string, key: string): boolean {
  const lines = readMemory(file).split("\n");
  const i = lastIndex(lines, (l) => l.trim() && keyOf(lineText(l)) === key);
  if (i < 0) return false;
  lines.splice(i, 1);
  writeMemory(file, lines.join("\n"));
  return true;
}

/** What the bot is working on now: the person's own message, or the routine's name. */
function origin(botId: string): Pick<Remembered, "messageId" | "via"> {
  const src = activity.getTask(activity.currentTask(botId) ?? "")?.source;
  if (src && !["you", "voice", "call", "assistant"].includes(src)) return { via: src };
  const m = lastOf(messages(botId, undefined, 200), (x) => x.role === "user");
  return m ? { messageId: m.id } : {};
}

export interface Saving { text: string; where: Remembered["where"]; category?: string; botId?: string; via?: string; /** His own message, when he tapped Save under it: it shows the Undo itself. */ messageId?: string }
export type Saved = { status: "saved" | "already"; text: string; factId?: string } | { status: "refused"; reason: string };

/** Saves one detail, and shows "I'll remember: …" with Undo in the bot's chat. */
export function remember(s: Saving): Saved {
  const text = tidy(s.text ?? "");
  if (!text) return { status: "refused", reason: "There's nothing to remember in that." };
  if (mustNotKeep(text)) return { status: "refused", reason: "That looks like a password, code or card number. DanDroid never keeps those." };
  const key = keyOf(text);
  const from: Pick<Remembered, "messageId" | "via"> = s.messageId ? { messageId: s.messageId } : s.via ? { via: s.via } : s.botId ? origin(s.botId) : {};
  // Undone, and nothing new has been said since: don't bring it back.
  const before = !s.messageId && lastOf(store.get(), (r) => r.key === key && r.undone);
  if (before && (from.via || (from.messageId && from.messageId === before.messageId))) return { status: "refused", reason: "The person undid this. Don't save it again, in these or other words, unless they ask." };
  let factId: string | undefined;
  if (s.where === "fact") {
    const n = listFacts().length;
    const f = addFact(s.category ?? "", text);
    factId = f.id;
    if (listFacts().length === n && store.get().some((r) => r.factId === f.id)) return { status: "already", text: f.text, factId };
  } else {
    const file = s.where === "bot" ? s.botId! : "about-me";
    if (readMemory(file).split("\n").some((l) => l.trim() && keyOf(lineText(l)) === key)) return { status: "already", text };
    const old = readMemory(file);
    if (old && !old.endsWith("\n")) writeMemory(file, `${old}\n`); // typed by hand without a last line break
    appendMemory(file, text);
  }
  const rec: Remembered = { id: id("rem"), key, where: s.where, factId, botId: s.botId, at: now(), ...from };
  // A bot's own working notes during a routine aren't about him: kept quietly, as before.
  if (s.messageId) rec.noteId = s.messageId;
  else if (s.botId && getBot(s.botId) && !(s.where === "bot" && from.via)) {
    const m = addMessage(s.botId, { role: "note", text: `I'll remember: ${clip(text, 300)}`, status: "done", source: from.via, remembered: { id: rec.id } });
    rec.noteId = m.id;
    emit("message", { botId: s.botId, message: m });
  }
  store.update((all) => {
    all.push(rec);
    if (all.length > 1000) all.splice(0, all.length - 1000);
  });
  return { status: "saved", text, factId };
}

/** The record behind a message he saved himself. */
export const savedFrom = (messageId: string) => lastOf(store.get(), (r) => r.noteId === messageId && !r.undone);
const find = (rid: string) => store.get().find((r) => r.id === rid);

/** Undo: takes out exactly that detail. The words go from the chat line too. */
export function undoRemembered(rid: string): { ok: true; wasThere: boolean } {
  const r = find(rid);
  if (!r) throw new Error("That's no longer in the list. You can remove it in Memory.");
  if (r.undone) return { ok: true, wasThere: false };
  const wasThere = r.where === "fact" ? forget(r.factId ?? "") : dropLine(fileOf(r), r.key);
  markUndone([r.id]);
  return { ok: true, wasThere };
}
function markUndone(ids: string[]) {
  const gone = store.get().filter((r) => ids.includes(r.id) && !r.undone);
  if (!gone.length) return;
  store.update((all) => all.forEach((r) => ids.includes(r.id) && (r.undone = true)));
  for (const r of gone) {
    if (!r.botId || !r.noteId) continue;
    const own = messages(r.botId, undefined, 100_000).find((m) => m.id === r.noteId)?.noted;
    const patch: Partial<ChatMessage> = own ? { noted: { ...own, status: "dismissed" } } : { text: "Undone. I won't remember that.", remembered: { id: r.id, undone: true } };
    if (patchMessage(r.botId, r.noteId, patch)) emit("message.updated", { botId: r.botId, messageId: r.noteId });
  }
}

/** "3 December" (the phone has no Intl). */
const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const day = (iso: string) => {
  const d = new Date(iso);
  return `${d.getDate()} ${MONTHS[d.getMonth()]}${d.getFullYear() === new Date().getFullYear() ? "" : ` ${d.getFullYear()}`}`;
};
export function cameFrom(r: Remembered): string {
  const bot = r.botId ? getBot(r.botId)?.name : undefined;
  if (r.via) return `Saved on ${day(r.at)} by ${r.via}`;
  const said = r.botId && r.messageId ? messages(r.botId, undefined, 100_000).find((m) => m.id === r.messageId)?.text : undefined;
  return `Saved on ${day(r.at)}${bot ? ` by ${bot}` : ""}${said && !mustNotKeep(said) ? `, after you said “${clip(tidy(said), 120)}”` : ""}`;
}

/** What was remembered lately and is still there, newest first, each with where it came from. */
export function listRemembered(limit = 30) {
  const out: { id: string; text: string; from: string }[] = [];
  const all = store.get();
  for (let i = all.length - 1; i >= 0 && out.length < limit; i--) {
    const text = textOf(all[i]);
    if (text && !out.some((o) => o.text === text)) out.push({ id: all[i].id, text, from: cameFrom(all[i]) });
  }
  return out;
}

const words = (s: string) => (s.toLowerCase().match(/[a-z0-9]+/g) ?? []).filter((w) => w.length > 2 && !/^(the|that|and|you|about|forget|remember|remembered|please|from|for|what)$/.test(w));
/**
 * "Forget that" / "forget that Kim is vegetarian", for a bot: takes out the one detail it matches. More than one
 * match changes nothing and lists them, so the bot can ask which.
 */
export function forgetDetail(botId: string, what: string): { forgot?: string; choices?: string[] } {
  const w = tidy(what);
  if (/^(last|that|it|this)$/i.test(w)) {
    const r = lastOf(store.get(), (x) => x.botId === botId && textOf(x));
    if (!r) return {};
    const forgot = textOf(r)!;
    undoRemembered(r.id);
    return { forgot };
  }
  const all = [
    ...(["me", "bot"] as const).flatMap((where) => readMemory(fileOf({ where, botId })).split("\n").map(lineText).filter((t) => t && !t.startsWith("#")).map((text) => ({ where, text, factId: undefined as string | undefined }))),
    ...listFacts().map((f) => ({ where: "fact" as const, text: f.text, factId: f.id })),
  ];
  const exact = all.filter((x) => x.text.toLowerCase() === w.toLowerCase());
  const want = words(w);
  const hits = exact.length ? exact : want.length ? all.filter((x) => { const has = words(x.text); return want.every((q) => has.includes(q)); }) : [];
  const texts = [...new Set(hits.map((h) => h.text))];
  if (texts.length !== 1) return texts.length ? { choices: texts.slice(0, 10) } : {};
  for (const h of hits) {
    if (h.where === "fact") forget(h.factId!);
    else dropLine(fileOf({ where: h.where, botId }), keyOf(h.text));
  }
  const key = keyOf(texts[0]);
  markUndone(store.get().filter((r) => r.key === key && !textOf(r)).map((r) => r.id));
  return { forgot: texts[0] };
}

// ---------------- Used in suggestions ----------------

const NAME = "([A-Z][a-z'’]+(?: [A-Z][a-z'’]+)?)";
const NOT_NAMES = /^(I|I'm|The|This|That|My|He|She|They|We|It|His|Her|Our|Their|There|Always|Never|Prefers?|Likes?|Usually|Mon|Tues|Wednes|Thurs|Fri|Satur|Sun)(day)?\b/;
/** Who a saved detail is about, when it starts with a name ("Kim is vegetarian") or says "my sister Kim". */
function about(text: string): string | undefined {
  const m = new RegExp(`^${NAME}(?:['’]s\\b| (?:is|isn't|has|likes|loves|hates|can't|doesn't|eats|prefers|wants|needs|lives|works|goes|plays)\\b)`).exec(text)
    ?? new RegExp(`\\b[Mm]y (?:[a-z-]+ ){1,3}(?:is |called |named )?${NAME}`).exec(text);
  const who = m?.[1].replace(/['’]s$/, "");
  return who && !NOT_NAMES.test(who) ? who : undefined;
}
/** A saved detail about someone named in a suggestion, to show with it. The newest one; plain code, no AI. */
export function detailFor(text: string): { text: string; from: string } | undefined {
  const mentions = (t: string) => { const who = about(t); return Boolean(who && new RegExp(`(^|[^A-Za-z])${who}(?![A-Za-z])`).test(text)); };
  const recs = store.get();
  const i = lastIndex(recs, (r) => r.where !== "bot" && mentions(textOf(r) ?? ""));
  if (i >= 0) return { text: textOf(recs[i])!, from: cameFrom(recs[i]) };
  // Saved before this list existed: from his notes, with the date on the line.
  const line = lastOf(readMemory("about-me").split("\n"), (l) => mentions(lineText(l)));
  if (!line) return undefined;
  const date = DATED.exec(line.trim())?.[1];
  return { text: lineText(line), from: date ? `Saved on ${day(`${date}T12:00:00`)}` : "From your notes" };
}

/** Facts mentioned once, for the instructions of each bot (small: newest 30, at most 1,500 characters). */
export function factsContext(): string {
  let left = 1500;
  const lines: string[] = [];
  for (const f of listFacts().slice(-30).reverse()) {
    const l = `- ${f.createdAt.slice(0, 10)}: ${f.text} (${f.category})`;
    if ((left -= l.length + 1) < 0) break;
    lines.unshift(l);
  }
  return lines.length ? `\n\n# Details the person mentioned\n${lines.join("\n")}` : "";
}
export const HOW_TO_REMEMBER =
  "When the person mentions a lasting detail about themselves or their people (a preference, an allergy, a name, a date), save it without being asked; DanDroid shows them \"I'll remember\" with Undo, so don't announce it at length. When a suggestion of yours uses a remembered detail, say so in a few words with where it came from (\"you told me on 3 December that Kim is vegetarian\"). \"Forget that\" means forget_memory.";
