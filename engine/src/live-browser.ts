import { bridge, bridgeAvailable } from "./bridge.ts";
import { addMessage, getBot, messages } from "./bots.ts";
import { currentTask, getTask } from "./activity.ts";
import { emit } from "./events.ts";
import { answerKey, isAgreement, matchAll, plain, putAnswer, questionsFor, sectionNeeded, type DetailKey } from "./form-match.ts";
import { fillScript, readScript, selectorOf, type PageField, type PageForm, type Put } from "./form-page.ts";
import { allowSite, keepAnswers, kept } from "./my-details.ts";
import { blocked, neverReason } from "./never.ts";
import { notifyUser } from "./notify.ts";
import { homeOf } from "./side-work.ts";
import { collection } from "./store.ts";
import { clip, errorText, id as newId, now } from "./util.ts";

/**
 * The browser card in the chat: a live look at the page a bot is on, what plain code filled in, what's still
 * needed, and Take control. Reading a form, filling it in, asking for the rest and going to the next page are all
 * done here without an AI. The person presses every button that sends something, and does sign-ins, codes and payments.
 */
interface Session {
  id: string;
  botId: string;
  tab: string;
  host: string;
  title: string;
  url: string;
  at: number;
  closed?: true;
  held?: boolean;
  /** The person has used this page, so it may show private things: no more pictures of it to an AI. */
  used?: boolean;
  /** Their details have been typed on it. */
  private?: boolean;
  /** The page they last used themselves. */
  usedOn?: string;
  /** Why the page needs the person themselves. */
  step?: string;
  /** A bot is waiting for them to hand the page back. */
  carryOn?: boolean;
  form?: PageForm;
  filled: string[];
  /** Answers a bot already has from the chat, kept until this site is OK'd. */
  pending: Answer[];
  /** Filled in at least once here, so the next page of the same form carries on by itself. */
  filling?: boolean;
  note?: string;
  /** A bot asked for the form to be filled in, and this site still needs an OK. */
  wanted?: boolean;
  /** The page the card has already looked over for a form. */
  looked?: string;
  canTake?: boolean;
}
export interface Answer { id?: string; label: string; value: string }

const sessions = new Map<string, Session>();
/** What an old card says after a restart (the pages themselves close with DanDroid). No form answers are kept. */
const old = collection<{ id: string; host: string; title: string }[]>("browser-cards", []);
const MAX_OPEN = 12;

const hostOf = (url = "") => { try { return new URL(url).hostname.replace(/^www\./, ""); } catch { return ""; } };
const changed = (s: Session) => { s.at = Date.now(); pictures.delete(s.id); emit("browser.changed", { id: s.id }); };
const byTab = (tab: string) => [...sessions.values()].find((s) => s.tab === tab && !s.closed);
const YOURS: Record<PageForm["yours"][number], string> = {
  password: "This page wants your password. Take control to sign in.",
  code: "This page wants a security code. Take control to type it.",
  payment: "This page wants payment details. Take control to check and pay.",
  private: "This page asks for an ID or tax number. Take control to type it yourself.",
  payframe: "This page wants payment details. Take control to check and pay.",
  robot: "This page checks that you're a person. Take control to do that part.",
};
/** Can't be seen from outside, so once the person has used the page these count as done. */
const UNSEEN = ["robot", "payframe"];
const ORDER = Object.keys(YOURS) as PageForm["yours"];

/** The card for a tab: one per tab, put in the chat of the bot that opened it. */
export function sessionFor(botId: string, tab: string, page: { url?: string; title?: string }, show = true): Session | undefined {
  let s = byTab(tab);
  if (!s && !show) return undefined;
  if (!s) {
    s = { id: newId("web"), botId: homeOf(botId), tab, host: "", title: "", url: "", at: Date.now(), filled: [], pending: [] };
    sessions.set(s.id, s);
    for (const x of sessions.values()) if (sessions.size > MAX_OPEN && x !== s && !x.held) sessions.delete(x.id);
    setPage(s, page);
    old.update((l) => { l.push({ id: s!.id, host: s!.host, title: s!.title }); if (l.length > 100) l.splice(0, l.length - 100); });
    const m = addMessage(s.botId, { role: "note", text: `Opened ${s.host || "a web page"}`, status: "done", browser: { id: s.id } });
    emit("message", { botId: s.botId, message: m });
  } else setPage(s, page);
  changed(s);
  return s;
}

function setPage(s: Session, page: { url?: string; title?: string }) {
  if (page.url && page.url !== s.url) {
    s.form = undefined;
    s.filled = [];
    s.step = undefined;
    s.note = undefined;
    s.url = page.url;
    s.host = hostOf(page.url) || s.host;
  }
  if (page.title) s.title = clip(page.title, 80);
}

/** A bot used a page. Routines and other background work get no card unless the page needs the person. */
export function pageUsed(botId: string, tab: string, page: { url?: string; title?: string }) {
  const from = getTask(currentTask(botId) ?? "")?.source ?? "you";
  sessionFor(botId, tab, page, /^(you|voice|call|assistant|share)$/.test(from));
}

const NEEDS_APP = "This needs the newest DanDroid app on the phone.";
async function script(tab: string, js: string) {
  try {
    return await bridge<{ url: string; title: string; result: string }>("/browser/script", { tab, js }, 60_000);
  } catch (e) {
    if ((e as { status?: number }).status === 404) throw new Error(NEEDS_APP);
    throw e;
  }
}

async function read(s: Session, quiet = false): Promise<PageForm> {
  const r = await script(s.tab, readScript());
  setPage(s, r);
  const form = JSON.parse(r.result) as PageForm;
  s.form = form;
  if (s.usedOn === s.url) form.yours = form.yours.filter((k) => !UNSEEN.includes(k));
  const mine = ORDER.find((k) => form.yours.includes(k));
  if (!quiet) s.step = mine && YOURS[mine];
  return form;
}

/** Types these into the page and checks the page kept them. */
async function put(s: Session, all: (Put & { label: string })[]): Promise<string[]> {
  if (!all.length) return [];
  s.private = true;
  const r = await script(s.tab, fillScript(all.map(({ label: _l, ...p }) => p)));
  const done = JSON.parse(r.result) as boolean[];
  const names = all.filter((_, i) => done[i]).map((p) => p.label);
  for (const n of names) if (!s.filled.includes(n)) s.filled.push(n);
  return names;
}

const cleared = (s: Session) => kept().sites.includes(s.host);
const checkSite = (s: Session) => {
  if (!s.url.startsWith("https://")) throw new Error("This page isn't secure, so DanDroid won't type your details into it.");
  const no = neverReason("browser_ask_login", { url: s.url });
  if (no) throw new Error(no);
};

/** The same question again on the page as it is now, never a different one that took its place. */
function find(fields: PageField[], a: Answer): PageField | undefined {
  const label = plain(a.label);
  const same = fields.filter((f) => plain(f.label) === label);
  return (a.id ? same.find((f) => f.id === a.id) : undefined) ?? (same.length === 1 ? same[0] : undefined);
}

/** Fills in everything plain code can, then works out what's left. Answering one box can show more, so it looks again. */
async function fillPage(s: Session): Promise<void> {
  checkSite(s);
  const { details, answers } = kept();
  const tried = new Set<string>();
  for (let round = 0; round < 3; round++) {
    const { fields } = await read(s);
    const todo = matchAll(fields, details, answers).filter((p) => !tried.has(p.id));
    const said = s.pending.flatMap((a) => {
      const f = find(fields, a);
      const p = f && !f.filled && !isAgreement(f) && !tried.has(f.id) ? putAnswer(f, a.value).put : undefined;
      return p ? [{ ...p, label: f!.label }] : [];
    });
    const all = [...said, ...todo.filter((p) => !said.some((x) => x.id === p.id))];
    if (!all.length) break;
    for (const p of all) tried.add(p.id);
    await put(s, all);
  }
  const { fields } = await read(s);
  s.pending = s.pending.filter((a) => { const f = find(fields, a); return !f || !f.filled; });
  s.filling = true;
  changed(s);
}

const names = (l: string[]) => l.map((x) => `"${clip(x, 60)}"`).join(", ");

/** What a bot is told: names of boxes, never what's in them. */
function report(s: Session): string {
  const { ask, optional } = questionsFor(s.form?.fields ?? []);
  return [
    s.filled.length ? `Filled in by DanDroid: ${names(s.filled)}.` : "Nothing on this page matched the saved details.",
    ask.length ? `The card in the chat is asking the person for: ${ask.slice(0, 12).map((f) => `"${clip(f.label, 60)}"${f.options?.length && f.options.length <= 8 ? ` (${f.options.filter(Boolean).join(" / ")})` : ""}`).join(", ")}. If the chat already answers any, call browser_fill again with answers; otherwise don't ask again.` : "Nothing else is needed on this page.",
    optional ? `${optional} optional boxes are empty.` : "",
    s.step ? `${s.step} Only the person can do that.` : "",
    "The person presses the page's button from the card. End your turn now.",
  ].filter(Boolean).join(" ");
}

/** The browser_fill tool. */
export async function botFill(botId: string, tab: string, given: Answer[]): Promise<string> {
  const { tabs } = await bridge("/browser/tabs");
  const t = tabs.find((x: any) => x.tab === tab);
  if (!t) throw new Error("That page has closed. Open it again.");
  const s = sessionFor(botId, tab, t)!;
  if (t.held) { s.carryOn = true; throw new Error("The person has taken control of this page. Stop here; they'll hand it back."); }
  s.pending = [...s.pending, ...given].slice(-60);
  checkSite(s);
  if (!cleared(s)) {
    await read(s);
    s.filling = undefined;
    s.wanted = true;
    changed(s);
    return `The card in the chat asks the person if their details may be filled in on ${s.host} (only the first time). DanDroid does the rest. End your turn now.`;
  }
  await fillPage(s);
  if (s.step) void tell(s);
  return report(s);
}

/** The browser_hand_over tool: the bot has reached something only the person can do. */
export async function botHandOver(botId: string, tab: string, reason: string): Promise<string> {
  const { tabs } = await bridge("/browser/tabs");
  const t = tabs.find((x: any) => x.tab === tab);
  if (!t) throw new Error("That page has closed. Open it again.");
  const s = sessionFor(botId, tab, t)!;
  s.step = clip(reason.trim() || "This part needs you.", 160);
  s.carryOn = true;
  changed(s);
  await tell(s);
  return "The card now asks the person to take control. End your turn now; you'll be told when they hand the page back.";
}

const tell = (s: Session) => notifyUser({ title: `${s.host} needs you`, body: s.step!, botId: s.botId, priority: "high", source: getBot(s.botId)?.name });

/** A bot ran into a page the person is using: it stops, and is told to go on when they're done. */
export function notWhileHeld(tab?: string) {
  const s = tab && byTab(tab);
  if (!s || !s.held) return;
  s.carryOn = true;
  throw new Error("The person has taken control of this page. Don't try again: stop here, and you'll be told when they hand it back.");
}
/** No pictures for an AI of a page with the person's own details typed on it. */
export const mayPicture = (tab: string) => !byTab(tab)?.private;
export const NO_PICTURE = "This page has the person's own details on it, so pictures of it stay on the phone. Use browser_read.";

// ---- For the card -------------------------------------------------------------------------------------------------

function open(id: string): Session {
  const s = sessions.get(id);
  if (!s || s.closed) throw new Error("This page has closed.");
  return s;
}

/** Brings the card up to date with the phone: whether the page is still there and who has it. */
async function sync(s: Session) {
  if (s.closed || !bridgeAvailable()) return;
  const r = await bridge<{ tabs: any[]; canTake?: boolean }>("/browser/tabs", undefined, 15_000).catch(() => null);
  if (!r) return;
  s.canTake = Boolean(r.canTake);
  const t = r.tabs.find((x) => x.tab === s.tab);
  if (!t) { s.closed = true; s.form = undefined; s.pending = []; return; }
  s.used = t.used;
  const was = s.held;
  s.held = Boolean(t.held);
  if (!s.held) setPage(s, t);
  if (was && !s.held) await handedBack(s);
}

export async function card(id: string) {
  const s = sessions.get(id);
  if (!s) {
    const o = old.get().find((x) => x.id === id);
    if (!o) throw new Error("This page is gone.");
    return { id, host: o.host, title: o.title, state: "closed" as const };
  }
  await sync(s);
  const busy = Boolean(currentTask(s.botId)) && getTask(currentTask(s.botId) ?? "")?.status === "running";
  // Once the bot is quiet, one look by plain code for a form it could offer to fill in.
  if (!s.form && !s.closed && !s.held && !busy && s.canTake && s.looked !== s.url) {
    s.looked = s.url;
    await read(s, true).catch(() => {});
  }
  const { ask, optional } = questionsFor(s.form?.fields ?? []);
  const { details, sites } = kept();
  const secure = s.url.startsWith("https://");
  const would = secure && !s.held && !s.closed && s.form && !s.filling ? matchAll(s.form.fields, details).map((p) => p.label) : [];
  const offerFill = secure && !s.held && !s.closed && !s.filling && (s.wanted || would.length >= 2);
  return {
    id: s.id, host: s.host, title: s.title, secure,
    state: s.closed ? "closed" as const : s.held ? "yours" as const : s.step ? "needs-you" as const : s.filling && ask.length ? "asking" as const : busy ? "working" as const : "open" as const,
    step: s.step, note: s.note, canTake: s.canTake !== false,
    filled: s.filled, optional,
    /** Before the first fill on a site: his OK, with exactly which details would go in. */
    ask: offerFill ? { site: s.host, first: !sites.includes(s.host), details: would } : undefined,
    questions: s.filling ? ask.map((f) => ({ ...f, section: sectionNeeded(f, s.form!.fields) ? f.section : "" })).map(({ id: q, label, section, kind, type, options, bad }) => ({ id: q, label, section, kind, type, options: options?.filter(Boolean), bad, agree: isAgreement({ label, kind }) })) : [],
    next: s.filling && !ask.length && !s.step && !pays(s) ? s.form?.next?.label : undefined,
    rev: s.at,
    noDetails: !Object.keys(details).length,
    bot: getBot(s.botId)?.name,
  };
}

/** The page's own button pays or buys: only ever theirs to press. */
const pays = (s: Session) => Boolean(s.form?.next && neverReason("browser_click", { text: s.form.next.label }, { url: s.url, title: s.title }));

const pictures = new Map<string, { at: number; p: Promise<string> }>();
/** What the page looks like now, for the person's own screen. Never while they're using it. */
export async function picture(id: string): Promise<{ jpeg: string }> {
  const s = open(id);
  if (s.held) throw new Error("You're using this page.");
  const had = pictures.get(s.id);
  if (had && Date.now() - had.at < 1200) return { jpeg: await had.p };
  const p = bridge<{ jpeg: string }>("/browser/screenshot", { tab: s.tab }, 20_000).then((r) => r.jpeg);
  for (const [k, v] of pictures) if (Date.now() - v.at > 60_000) pictures.delete(k);
  pictures.set(s.id, { at: Date.now(), p });
  return { jpeg: await p };
}

export async function take(id: string) {
  const s = open(id);
  const no = neverReason("browser_ask_login", { url: s.url });
  if (no) throw new Error(no);
  try {
    await bridge("/browser/take", { tab: s.tab, reason: s.step ?? "" });
  } catch (e) {
    throw (e as { status?: number }).status === 404 ? new Error(NEEDS_APP) : e;
  }
  s.held = true;
  s.used = true;
  changed(s);
}

/** For when the full-screen page went away without being handed back. */
export async function giveBack(id: string) {
  const s = open(id);
  await bridge("/browser/back", { tab: s.tab });
  await tabHandedBack(s.tab);
}

/** The phone says the person has handed the page back. */
export async function tabHandedBack(tab: string) {
  const s = byTab(tab);
  if (!s?.held) return;
  s.held = false;
  await handedBack(s);
}

async function handedBack(s: Session) {
  const { tabs } = await bridge("/browser/tabs").catch(() => ({ tabs: [] }));
  const t = tabs.find((x: any) => x.tab === s.tab);
  if (t?.url) { setPage(s, t); s.usedOn = t.url; }
  s.step = undefined;
  s.note = undefined;
  changed(s);
  if (s.carryOn) return carryOn(s.id);
  // Look at where they left the form, by plain code.
  if (s.filling) await (cleared(s) ? fillPage(s) : read(s)).catch((e) => { s.note = errorText(e); });
  changed(s);
}

let send: (botId: string, text: string, instructions: string) => unknown = () => {};
/** Set by the server, so this file and the bots' own loop don't need each other. */
export const onCarryOn = (fn: typeof send) => { send = fn; };

/** Asks the bot to go on from here. The only thing on the card that uses an AI. */
export function carryOn(id: string) {
  const s = open(id);
  s.carryOn = undefined;
  s.step = undefined;
  changed(s);
  send(s.botId, `Carry on with ${s.host}.`, `(The page is open in background browser tab ${s.tab}. Look at it as it is now, and carry on with what was asked. If the job is done, say so in one line.)`);
}

/** His OK to use his details on this site, and the filling itself. */
export async function fill(id: string) {
  const s = open(id);
  await read(s);
  checkSite(s);
  await allowSite(s.host);
  s.wanted = undefined;
  s.note = undefined;
  await fillPage(s);
}

/** Answers tapped or typed on the card. Straight into the page: no AI sees them. */
export async function answer(id: string, given: Answer[], remember = false): Promise<{ done: string[]; problems: string[] }> {
  const s = open(id);
  checkSite(s);
  if (!s.filling) throw new Error("Tap Fill in my details first.");
  const { fields } = await read(s);
  const problems: string[] = [];
  const puts: (Put & { label: string })[] = [];
  const keep: [string, string][] = [];
  for (const a of given.slice(0, 80)) {
    const f = find(fields, a);
    if (!f) { problems.push(`${a.label}: the page has changed.`); continue; }
    const r = putAnswer(f, String(a.value ?? ""));
    if (!r.put) { problems.push(`${f.label}: ${r.why}`); continue; }
    puts.push({ ...r.put, label: f.label });
    if (remember && !isAgreement(f)) keep.push([answerKey(f), String(a.value).trim()]);
  }
  const done = await put(s, puts);
  for (const p of puts) if (!done.includes(p.label)) problems.push(`${p.label}: the page didn't take it. Take control to fill it in.`);
  if (keep.length) await keepAnswers(keep.filter(([k]) => done.some((d) => k.endsWith(plain(d).slice(0, 120)))));
  await fillPage(s);
  return { done, problems };
}

/** Presses the page's own button: exactly the one on the card, on his tap, and never one that pays. */
export async function next(id: string, label: string) {
  const s = open(id);
  const form = await read(s);
  const { ask } = questionsFor(form.fields);
  if (s.step || ask.length) { changed(s); throw new Error(s.step ?? "Something on this page still needs an answer."); }
  if (!form.next || form.next.label !== label) { changed(s); throw new Error("The page's button has changed. Check it and tap again."); }
  const no = await blocked("browser_click", { tab: s.tab, text: label });
  if (no) { s.step = "This button pays or buys something. Take control to press it yourself."; changed(s); throw new Error(s.step); }
  const r = await bridge<{ url: string; title: string }>("/browser/click", { tab: s.tab, selector: selectorOf(form.next.id) }, 60_000);
  const before = s.url;
  setPage(s, r);
  s.filled = [];
  const same = hostOf(r.url) === hostOf(before);
  // The next page of the same form is filled in the same way. A different site needs its own OK.
  if (same && cleared(s)) await fillPage(s); else { s.filling = undefined; await read(s); }
  if (!s.form?.fields.length && !s.step) { s.filling = undefined; s.form = undefined; s.note = `Pressed “${label}”. Check the page to see that it went through.`; }
  changed(s);
}

export async function close(id: string) {
  const s = open(id);
  if (s.held) await bridge("/browser/back", { tab: s.tab });
  await bridge("/browser/close", { tab: s.tab }).catch(() => {});
  s.closed = true;
  s.form = undefined;
  s.pending = [];
  changed(s);
}

// ---- Answering in the chat, without an AI ---------------------------------------------------------------------------

const YES = /^(yes|yep|yeah|no|nope)[.!]?$/i;
const FILL_LINK = /^(?:please |can you |could you )*(?:fill (?:in|out)|complete|do)\s+(?:this |the |my |that )?(?:online |web )?form\b[^]*?(https:\/\/[^\s<>"]+)[.!]?$/i;

/**
 * A chat message that plainly answers the form on the card ("Private", "Postcode: 2000"), or gives a form's link.
 * Anything less plain returns null and goes to the AI as usual.
 */
export async function chatReply(botId: string, said: string): Promise<string | null> {
  if (!bridgeAvailable()) return null;
  const link = FILL_LINK.exec(said.trim())?.[1];
  if (link) {
    if (neverReason("browser_ask_login", { url: link })) return null;
    const r = await bridge("/browser/open", { url: link }, 90_000);
    const s = sessionFor(botId, r.tab, r)!;
    const form = await read(s);
    if (!form.fields.length && !s.step) return null;
    if (cleared(s)) await fillPage(s); else changed(s);
    return cleared(s) ? summary(s) : `It's open. Tap the card to let me fill in your details on ${s.host}.`;
  }
  const s = [...sessions.values()].filter((x) => x.botId === homeOf(botId) && !x.closed && !x.held && x.filling && Date.now() - x.at < 30 * 60_000).sort((a, b) => b.at - a.at)[0];
  if (!s?.form) return null;
  // Only while the card, or our own last reply about it, is what he's looking at.
  const lately = messages(s.botId, undefined, 6);
  if (!lately.some((m) => m.browser?.id === s.id)) return null;
  const { ask } = questionsFor(s.form.fields);
  const given = plainAnswers(ask, said);
  if (!given) return null;
  const r = await answer(s.id, given);
  return [r.problems.join("\n"), summary(s)].filter(Boolean).join("\n\n");
}

/** Every part of the message has to be a clear answer to a question on the card, or none of it is used. */
export function plainAnswers(ask: PageField[], said: string): Answer[] | null {
  const text = said.trim();
  if (!ask.length || !text || text.length > 600 || /\?\s*$/.test(text)) return null;
  const out: Answer[] = [];
  for (const line of text.split(/\n|;/).map((l) => l.trim()).filter(Boolean)) {
    const m = /^(?:my |the )?(.{2,80}?)\s*(?::|=|\bis\b)\s*(.+?)[.]?$/i.exec(line);
    const named = m && ask.filter((f) => plain(f.label) === plain(m[1]));
    if (m && named?.length === 1) { if (isAgreement(named[0])) return null; out.push({ id: named[0].id, label: named[0].label, value: m[2] }); continue; }
    const bare = line.replace(/[.!]$/, "");
    const hits = ask.filter((f) => f.options?.some((o) => o && plain(o) === plain(bare)) || YES.test(line) && f.options?.some((o) => plain(o) === (/^y/i.test(line) ? "yes" : "no")));
    if (hits.length !== 1 || isAgreement(hits[0])) return null;
    const exact = hits[0].options!.find((o) => plain(o) === plain(bare));
    out.push({ id: hits[0].id, label: hits[0].label, value: exact ?? (/^y/i.test(line) ? "Yes" : "No") });
  }
  return out.length ? out : null;
}

function summary(s: Session): string {
  const { ask } = questionsFor(s.form?.fields ?? []);
  if (ask.length) return `Got it. Still needed: ${ask.slice(0, 6).map((f) => f.label).join(", ")}${ask.length > 6 ? ` and ${ask.length - 6} more` : ""}.`;
  if (s.step) return s.step;
  return s.form?.next && !pays(s) ? `That's everything on this page. Check it, then tap “${s.form.next.label}” on the card.` : "That's everything on this page. Take control to check it and finish.";
}
