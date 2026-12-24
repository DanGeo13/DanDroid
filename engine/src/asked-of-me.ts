import { helpFrom } from "./assistants.ts";
import { onPhoneNotification, type PhoneNotification } from "./phone-notifications.ts";
import { mustNotKeep } from "./remembered.ts";
import { collection } from "./store.ts";
import { suggestTodo } from "./todos.ts";
import * as rd from "./reply-desk.ts";
import { clip } from "./util.ts";

/**
 * To-dos from messages: "remember to…", "can you go and get…", "this needs to be done by Friday". Reads the messages
 * DanDroid already sees (the messaging and other apps he switched on, and email) with plain code on the phone; no AI, and
 * nothing is sent anywhere. What it finds goes under Suggested in Tasks, with who said it and their words.
 */
export interface Ask { title: string; quote: string; due?: string }
interface From { group?: boolean; /** He's named, or it's a chat with just him. */ toMe?: boolean; /** Sent by a business, a school system or an app, not typed by someone. */ system?: boolean; at?: Date }

const WD = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];
const MO = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const DAY_WORD = "(?:today|tonight|tomorrow|tmrw|tomoz|(?:mon|tues|wednes|thurs|fri|satur|sun)day|(?:next|this) (?:week|month)|end of (?:the )?month|(?:on|by|this|next|due) (?:mon|tues?|wed|thu(?:rs?)?|fri|sat|sun)|end of (?:the )?(?:day|week)|\\d{1,2}(?:st|nd|rd|th)?(?: of)? (?:jan|feb|mar|apr|may|june?|july?|aug|sept?|oct|nov|dec)[a-z]*|(?:jan|feb|mar|apr|may|june?|july?|aug|sept?|oct|nov|dec)[a-z]* \\d{1,2}|the \\d{1,2}(?:st|nd|rd|th)|\\d{1,2}\\/\\d{1,2}(?:\\/\\d{2,4})?|\\d{1,2}(?::\\d{2})? ?[ap]\\.?m)";
const WHEN = new RegExp(`\\b${DAY_WORD}\\b`, "i");

/** When it's wanted, from the words, counted from when the message came. */
export function dueFrom(text: string, at = new Date()): string | undefined {
  const t = text.toLowerCase().replace(/\b(?:from|since|last|on last)\s+(?:mon|tues|wednes|thurs|fri|satur|sun)day\b/g, "");
  const d = new Date(at);
  let m: RegExpExecArray | null;
  let hour = 17, found = true;
  if (/\btonight\b/.test(t)) hour = 20;
  else if (/\b(tomorrow|tmrw|tomoz)\b/.test(t)) d.setDate(d.getDate() + 1);
  else if (/\b(today|end of (the )?day)\b/.test(t)) hour = 18;
  else if (/\bend of (the )?week\b/.test(t)) d.setDate(d.getDate() + ((5 - d.getDay() + 7) % 7));
  else if ((m = /\b(\d{1,2})(?:st|nd|rd|th)?(?: of)? (jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)/.exec(t)) || (m = /\b(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]* (\d{1,2})\b/.exec(t)) || (m = /\b(\d{1,2})\/(\d{1,2})(?:\/\d{2,4})?\b/.exec(t)) || (m = /\b(?:on|by|before) the (\d{1,2})(?:st|nd|rd|th)()\b/.exec(t))) {
    const monthFirst = /^[a-z]/.test(m[1]);
    const day = Number(monthFirst ? m[2] : m[1]);
    const month = m[2] === "" ? d.getMonth() + (day < d.getDate() ? 1 : 0) : monthFirst ? MO.indexOf(m[1]) : /^\d/.test(m[2]) ? Number(m[2]) - 1 : MO.indexOf(m[2]);
    if (day < 1 || day > 31 || month < 0 || month > 12) return undefined;
    d.setMonth(month, day);
    if (d.getMonth() !== month % 12) return undefined; // 31 June
    if (d.getTime() < at.getTime() - 60 * 86_400_000) d.setFullYear(d.getFullYear() + 1);
  } else if ((m = /\b(next )?(mon|tue|wed|thu|fri|sat|sun)(?:s|nes|rs|ur)?day\b/.exec(t) ?? /\b(?:on |by |this |due )?(next )?(?<=\b(?:on|by|this|due|next) )(mon|tue|wed|thu|fri|sat|sun)(?:s|rs?)?\b/.exec(t))) {
    const ahead = (WD.findIndex((w) => w.startsWith(m![2])) - d.getDay() + 7) % 7 || 7;
    d.setDate(d.getDate() + ahead + (m[1] && ahead < 7 && WD.findIndex((w) => w.startsWith(m![2])) > d.getDay() && d.getDay() > 0 ? 7 : 0));
  } else found = false;
  const c = /\b(\d{1,2})(?::(\d{2}))? ?([ap])\.?m\b/.exec(t);
  if (!found && !c) return undefined;
  if (c && Number(c[1]) <= 12) d.setHours((Number(c[1]) % 12) + (c[3] === "p" ? 12 : 0), Number(c[2] ?? 0), 0, 0);
  else d.setHours(hour, 0, 0, 0);
  if (d.getTime() < at.getTime() && !found) d.setDate(d.getDate() + 1); // "by 9am", said at night
  else if (d.toDateString() === at.toDateString() && d.getTime() < at.getTime()) d.setHours(23, 0, 0, 0);
  return d.toISOString();
}

/** Things people ask that aren't jobs: "can you talk?", "remember when…", "you have to see this". */
const CHAT = /^(?:please )?(?:believe|imagine|hear|see\b|breathe\b|be any|do (?:mon|tues|wednes|thurs|fri|satur|sun)day\b|talk|chat|speak|come\b|find attached|see attached|get over|make it\b|(?:call|ring|phone|text|message)(?: (?:me|us|back)\b|[?!. ]*$)|reply|respond|answer|let me know|let us know|tell me|confirm|explain|guess|not\b|stop|wait|hold on|be \w+[!. ]*$|watch (?:this|that)|laugh|try (?:this|it)|remember (?:when|that|the time|how)|do (?:that|it)|help( me)?\??$|(?:just )?(?:chill|relax|rest))\b|\b(?:train|bus|plane|flight|ferry|baby|storm|rain)\b.*\b(?:due|closing)\b|^(?:that|it|this|dinner|lunch|we|i|he|she|they)\b.*\b(?:needs? \w+ing|must|should|(?:has|have) to be)\b|^(?:the )?(?:shop|shops|store|pub|gym|cafe|office|library|bank|kitchen)s? closes?\b|^have \w+ed\b|^have been\b|^(?:smell|feel|remember that)\b|^try the\b|\bto be (?:honest|fair)\b|\bbe (?:used|interested|prepared to|tempted|allowed|amazed|surprised)\b/i;
const NOT_NOW = /\b(?:don'?t worry|no need|no rush at all|never ?mind|all (?:done|sorted)|already (?:did|done|got|have|sent|paid)|just kidding|jk|if you (?:were|had)|(?:thanks|thank you) for|you (?:didn'?t|don'?t) (?:need|have) to)\b/i;
const SELLING = /\b(?:sale|% ?off|discount|voucher|promo|offer|deals?|save \$|shop now|free shipping|unsubscribe|limited time|last chance|win\b|prize|rewards? points|subscribe)\b/i;
/** Common tricks sent as an "urgent job". They're never turned into something to do. */
const SCAM = /\b(?:verify|suspended|locked|unusual (?:activity|sign)|parcel|package|delivery (?:fee|attempt)|tolls?|refund|gift ?cards?|crypto|bitcoin|inheritance|click|tap (?:here|the link)|new (?:number|phone))\b/i;
const POLITE = "(?:please |pls |plz |just |also |quickly |kindly |maybe )*";
const DOING = "(?:get|grab|buy|pick|pack|bring|take|drop|collect|fetch|put|send|pay|sign|return|book|order|print|fill|finish|complete|submit|check|clean|wash|feed|water|fix|move|charge|turn|lock|empty|organi[sz]e|arrange|email|post|update|review|read|prepare|sort|renew|cancel|register|upload|attend|wear|mow|walk|defrost|cook|make|write|return|lodge|approve|mark|enter|provide|wrap|find|download|bill|hand|supply|remind|start|set|deliver|help|forward|share|call|ring|swap|refill|transfer)";

/** Each way of asking, with what the job is called. */
const WAYS: [RegExp, (m: RegExpExecArray) => string][] = [
  [new RegExp(`\\b(remember|don'?t forget|do not forget|make sure|be sure|ensure)(?: you)?( to| and)? ${POLITE}(.+)`, "i"), (m) => (m[2] || new RegExp(`^${DOING}\\b`, "i").test(m[3]) ? m[3] : `${/sure/i.test(m[1]) ? "Make sure" : "Remember"} ${m[3].replace(/^that (?!guy|girl|time|place|day|night|one|show|movie|song)/i, "")}`)],
  [new RegExp(`\\b(?:can|could) (?:you|u) ${POLITE}(?:be able to |go and |go |run and )?${POLITE}(.+)`, "i"), (m) => m[1]],
  [new RegExp(`\\b(?:(?:would|will) (?:you|u) ${POLITE}be able|are (?:you|u) able) to (.+)`, "i"), (m) => m[1]],
  [/\bwould (?:you|u) mind (\w+ing\b.+)/i, (m) => m[1]],
  [new RegExp(`\\bif (?:you|u) (?:could|can) ${POLITE}(${DOING}\\b.+)`, "i"), (m) => m[1]],
  [new RegExp(`\\b(?:would|will) (?:you|u) ${POLITE}(?:go and |go )?(${DOING}\\b.+)`, "i"), (m) => m[1]],
  [new RegExp(`(?:\\b(?:i|we|we'll|i'll) (?:need|want|would like|'d like)|^need) (?:you|u) to ${POLITE}(.+)`, "i"), (m) => m[1]],
  [new RegExp(`\\b(?:you|u)(?:'ll| will)? ?(?:'ve got to|have got to|need to|have to|must|should probably|gotta|are required to) ${POLITE}(.+)`, "i"), (m) => m[1]],
  [new RegExp(`\\b(?:please|pls|plz|kindly) ${POLITE}(${DOING}\\b.+)`, "i"), (m) => m[1]],
  [new RegExp(`^(?:hi|hey)?[, ]*(?:and |also |then )?(rsvp\\b.*|${DOING}\\b.+)$`, "i"), (m) => m[1]],
  [new RegExp(`^(?:and |also |then )?(${DOING}\\b.+\\b(?:please|pls|plz|on (?:the|your) way(?: home)?))[.!]*$`, "i"), (m) => m[1]],
  [/^(.{3,}?\b(?:(?:needs?|has|have|ought) to|must|should) be (?:\w+ed|done|sent|paid|made|put|taken|brought|bought|handed in|back|in|ready|cut|given|kept)\b.*)/i, (m) => m[1]],
  [/^(.{3,}?\b(?:needs?) (?!nothing|something|anything)(?:a |an? good )?(?:\w+ing|to go (?:out|back|in)|new \w+)\b.*)/i, (m) => m[1]],
  [new RegExp(`^(.{3,}?\\b(?:is|are|was|'s) (?:now )?(?:due|overdue|expiring|closing)\\b.*|.{3,}?\\b(?:runs? out|expires?|closes?)\\b.*)`, "i"), (m) => m[1]],
  [/^(?:action (?:required|needed)|to ?do|reminder|friendly reminder|important)\s*[:-]\s*(.{4,})/i, (m) => m[1]],
  [/^(?:(?:i|we) )?(?:still )?need (?!you\b|to\b|a (?:hand|break|holiday|drink|nap|coffee|hug)\b)(.+\b(?:back|by|before|from you)\b.*)/i, (m) => `Needed: ${m[1]}`],
  [/^we need (?:some |more )?(?!to\b|you\b|a\b|help|time|talk|rain|this|that|it\b)((?:[a-z]+,? ?(?:and )?){1,4})[.!]?$/i, (m) => `Needed: ${m[1]}`],
  [/^((?:we're|we are|you're|there's|we've|we have) (?:nearly |almost |all |just )?(?:out of|run out of|no) (?!time|luck|idea|hurry|rush|worries|problem|need|control|point|way|chance|excuse).+)/i, (m) => m[1]],
];
/** Loose wording that's only worth it when a day or time comes with it. */
const NEEDS_DATE = [9, 13, 14, 15];

const tidy = (s: string) => {
  const t = s.replace(/^(?:hi|hey|hello|good morning|good afternoon)(?: (?!just\b)\w+)?[,!. ]+/i, "").replace(/^(?:just )?(?:a )?(?:quick |friendly )?reminder (?:that |to )?/i, "").replace(/https?:\/\/\S+/gi, "").replace(/\s+/g, " ").replace(/(?:[ ,.!?]+(?:for me|please|pls|plz|thanks(?: heaps| so much| a lot)?|thank you|thx|ta|cheers|x+)\b)+[ .!?,]*$/i, "").replace(/\b(?:please|pls|plz)\b ?/gi, "").replace(/[\s,.!?;:-]+$/, "").trim();
  return t ? t[0].toUpperCase() + t.slice(1) : "";
};

/** The jobs in one message, at most three. */
export function asksIn(text: string, from: From = {}): Ask[] {
  const body = text.split(/^\s*(?:On .+ wrote:|[- ]+Original Message[- ]+|From: .+)\s*$/im, 1)[0].replace(/[’‘]/g, "'").split("\n").filter((l) => !/^\s*>/.test(l)).join("\n");
  if (mustNotKeep(body)) return [];
  if (SCAM.test(body) && (from.system || /https?:\/\/|\bwww\./i.test(body))) return [];
  if (from.system && SELLING.test(body)) return [];
  const out: Ask[] = [];
  let near: string | undefined; // "It's for Friday." after the job
  const said = body.split(/(?<=[.!?])\s+|\n+|;\s+/).map((s) => s.trim()).filter(Boolean).slice(0, 60);
  for (const s of said) {
    if (s.length > 400 || NOT_NOW.test(s)) continue;
    // "Did you remember to…", "I'll make sure to…": already someone's, or a question about the past.
    if (/\b(?:did|have) (?:you|u) (?:remember|get|put|send|pay|already)\b|\b(?:i|we|he|she|they)(?:'ll| will| did| must| should| always| need to| have to| forgot to|'ve)? (?:remember|don'?t forget|make sure|be sure)\b/i.test(s)) continue;
    const dated = WHEN.test(s) || /overdue/i.test(s);
    const i = WAYS.findIndex(([re], n) => (dated || !NEEDS_DATE.includes(n)) && re.test(s));
    if (i < 0) { if (out.length && WHEN.test(s) && s.length < 60) near = s; continue; }
    const job = tidy(WAYS[i][1](WAYS[i][0].exec(s)!));
    if (job.length < 4 || CHAT.test(job) || !/[a-z]/i.test(job)) continue;
    // In a group it has to be for him or for everyone, and with a day. A system's needs a day or "overdue".
    if (from.group && !from.toMe && !(dated && /\b(?:everyone|everybody|all (?:parents|families|staff|teachers|players|of you)|parents|families|guys|team)\b/i.test(body))) continue;
    if (from.system && !dated && !/\boverdue|action required\b/i.test(body)) continue;
    const due = dueFrom(s, from.at);
    if (!out.some((a) => a.title.toLowerCase() === job.toLowerCase())) out.push({ title: clip(job, 110), quote: clip(s.replace(/https?:\/\/\S+/gi, "").trim(), 150), ...(due ? { due } : {}) });
    if (out.length === 3) break;
  }
  if (near && out.length === 1 && !out[0].due) { const due = dueFrom(near, from.at); if (due) out[0].due = due; }
  return out;
}

// ---- Putting them in Tasks -----------------------------------------------------------------------------------------

const AGAIN_MS = 3 * 86_400_000;
const store = collection<{ off?: boolean; seen: { key: string; at: number }[] }>("asked-of-me", { seen: [] });
export const taking = () => !store.get().off;
export const setTaking = (on: boolean) => store.update((s) => void (s.off = !on));

interface Message { who: string; where: string; text: string; convKey: string; group?: boolean; system?: boolean; at: string; /** His first name, for groups. */ name?: string }
/** One message: its jobs go under Suggested. The same one seen again (or discarded) doesn't come back for three days. */
export function take(m: Message): number {
  if (!taking() || /^(you|me)$/i.test(m.who.trim()) || Date.now() - Date.parse(m.at) > 4 * 86_400_000) return 0;
  const name = m.name?.trim() ?? "";
  const toMe = !m.group || Boolean(name && new RegExp(`\\b${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`, "i").test(m.text));
  let n = 0;
  for (const a of asksIn(m.text, { group: m.group, toMe, system: m.system, at: new Date(m.at) })) {
    const key = `${m.convKey}|${a.title.toLowerCase()}`, now = Date.now();
    if (store.get().seen.some((s) => s.key === key && now - s.at < AGAIN_MS)) continue;
    store.update((s) => { s.seen = [...s.seen.filter((x) => now - x.at < AGAIN_MS), { key, at: now }].slice(-500); });
    if (suggestTodo({ title: a.title, why: `${clip(m.who, 40)}, ${m.where}: “${a.quote}”`, by: m.where, due: a.due, convKey: m.convKey })) n++;
  }
  return n;
}

async function fromPhone(n: PhoneNotification) {
  if (n.summary || !n.text.trim() || helpFrom(n)) return;
  const svc = rd.serviceForPackage(n.pkg);
  if (svc?.id === "gmail") return; // the email itself is read instead
  const who = svc ? rd.senderOf(n) : n.title.trim() || n.app;
  take({ name: n.group ? await rd.myName() : "", who, where: svc?.label ?? n.app, text: svc && svc.id !== "outlook" ? n.text : `${n.title}\n${n.text}`, convKey: svc ? rd.convKeyOf(svc.id, n) : `${n.pkg}:${n.title.toLowerCase()}`, group: n.group, system: !svc || isSystem(who, n.text), at: n.postedAt });
}
/** A text or email from a business rather than a person. */
const isSystem = (who: string, text: string) => /no-?reply|donotreply|notifications?@|alerts?@|\b(?:pty|ltd|bank|energy|council|clinic|dental|school|college|gov)\b/i.test(who) || /^[A-Z]{3,11}$/.test(who) || /\b(?:reply stop|opt ?out|do not reply)\b/i.test(text);

/** Bills, bookings and school systems land in Gmail's Updates tab, which Reply Desk leaves alone. Looked at once an hour, for jobs only. */
let lookedAt = 0;
async function systemMail() {
  if (!taking() || Date.now() - lookedAt < 55 * 60_000) return;
  lookedAt = Date.now();
  const { messages } = await rd.searchEmail("in:inbox is:unread newer_than:2d category:updates", 20);
  for (const m of messages) take({ who: m.from.replace(/<[^>]+>/, "").replace(/"/g, "").trim() || m.from, where: "email", text: `${m.subject}\n${m.text}`, convKey: `gmail:${m.threadId}`, system: true, at: m.at });
}

let started = false;
export function startAskedOfMe() {
  if (started) return;
  started = true;
  onPhoneNotification((n) => void fromPhone(n).catch(() => {}));
  rd.onMail((m) => void take({ who: m.who, where: "email", text: `${m.subject}\n${m.text}`, convKey: m.convKey, system: m.mailingList || isSystem(m.from, m.text), at: m.at }), systemMail);
}
