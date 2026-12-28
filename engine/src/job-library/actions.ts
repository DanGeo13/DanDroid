import { lastPlaces, placeAhead } from "../ahead.ts";
import { mainBot } from "../bots.ts";
import { briefSettings } from "../brief.ts";
import { currentSchoolWeek, dayStatus } from "../brief-logic.ts";
import { bridge, bridgeAvailable } from "../bridge.ts";
import { createEvent } from "../calendar.ts";
import { argsFor, executeTool, listConnections } from "../composio.ts";
import { closeHelper, helperList } from "../helpers.ts";
import { drive, journeyList, lateMessage, transit, type DriveResult, type TransitResult } from "../journeys.ts";
import { addPlaceReminder, cancelPlaceReminder, findPlaceByName, listPlaceReminders, PlaceReminderError, type PlaceReminder } from "../place-reminders.ts";
import { recent } from "../phone-notifications.ts";
import { forgetDetail, remember } from "../remembered.ts";
import { listItems, searchEmail } from "../reply-desk.ts";
import { listResources, saveResource } from "../resources.ts";
import { safeAlert } from "../routine-scripts.ts";
import { searchChats } from "../shared-context.ts";
import { tailnetFetch, webSearch } from "../tools/web.ts";
import { localParts } from "../time.ts";
import { addTodo, groups, updateTodo, type Todo } from "../todos.ts";
import { search as searchFacts } from "../workflow/facts.ts";
import { dueFrom } from "../asked-of-me.ts";
import { readCalendars } from "../intelligence/calendar.ts";
import { JobInputError, lines, need } from "./read.ts";
import type { Field, How, Values } from "./types.ts";

/**
 * Jobs that used to be a message for the AI and are now done here, by plain code. Lookups change nothing. The ones made
 * with `act` save something in DanDroid (a task, a detail, a link, a reminder) or add a calendar event, and only when the
 * person taps the button, which says what it does. Nothing here sends a message, pays, or deletes anything in an app.
 */
const look = (run: Extract<How, { kind: "look" }>["run"], fields?: Field[]): How => ({ kind: "look", run, ...(fields ? { fields } : {}) });
const act = (button: string, fields: Field[], run: (v: Values, now: Date) => Promise<string> | string): How => ({ kind: "do", button, fields, run });
const DAY = 86_400_000;
const WD = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"], MON = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const hm = (d: Date) => `${d.getHours() % 12 || 12}:${String(d.getMinutes()).padStart(2, "0")} ${d.getHours() < 12 ? "am" : "pm"}`;
const dayName = (d: Date) => `${WD[d.getDay()]} ${d.getDate()} ${MON[d.getMonth()]}`;
const when = (iso: string) => { const d = new Date(iso); return `${dayName(d)}, ${hm(d)}`; };
const bullets = (l: string[], max = 20) => l.slice(0, max).map((x) => `- ${x}`).join("\n") + (l.length > max ? `\n… and ${l.length - max} more` : "");
const count = (n: number, w: string) => `${n} ${w}${n === 1 ? "" : "s"}`;
const flat = (s: string, n: number) => { const t = s.replace(/\s+/g, " ").trim(); return t.length > n ? `${t.slice(0, n - 1)}…` : t; };
const words = (label: string, optional = false): Field => ({ id: "words", label, ...(optional ? { optional } : {}) });
const me = () => { const b = mainBot(); if (!b) throw new JobInputError("Make a bot first."); return b; };

// ---------------- Email (read only) ----------------

/** The person's words, without the marks Gmail reads as search commands. */
const plain = (s = "") => s.replace(/["(){}:]/g, " ").replace(/(^|\s)-+/g, " ").replace(/\s+/g, " ").trim().slice(0, 100);
const who = (s = "") => (plain(s) ? ` from:(${plain(s)})` : "");
type Mail = Awaited<ReturnType<typeof searchEmail>>["messages"][number];
async function inbox(q: string, max = 15): Promise<{ list: Mail[]; note: string }> {
  const r = await searchEmail(q.trim(), max, true);
  if (!r.messages.length && r.problems.length) throw new JobInputError(r.problems.join(" "));
  return { list: r.messages.sort((a, b) => b.at.localeCompare(a.at)), note: r.problems.length ? "\n(One of your Gmail accounts couldn't be read.)" : "" };
}
const from = (m: Mail) => m.from.replace(/<[^>]*>/g, "").replace(/"/g, "").trim() || m.from;
const mailLine = (m: Mail) => `${when(m.at)}, ${flat(from(m), 40)}: ${flat(m.subject || "(no subject)", 90)}`;
const found = (q: (v: Values) => string, none: string, fields?: Field[]) => look(async (v) => { const { list, note } = await inbox(q(v)); return (list.length ? bullets(list.map(mailLine)) : none) + note; }, fields);
const NOBODY = "I found no emails like that.";
const sender = (optional = true): Field => ({ id: "who", label: "From who?", ...(optional ? { optional } : {}) });
const ymdSlash = (d: Date) => `${d.getFullYear()}/${d.getMonth() + 1}/${d.getDate()}`;
const date = (v: Values, id: string, label: string) => { const d = new Date(`${need(v, id, label)}T00:00:00`); if (!Number.isFinite(+d)) throw new JobInputError(`Choose a date for "${label}".`); return d; };

export const findMail = found((v) => {
  const q = `${plain(v.words)}${who(v.who)}${v.subject?.trim() ? ` subject:(${plain(v.subject)})` : ""}${v.after ? ` after:${ymdSlash(date(v, "after", "Since"))}` : ""}`.trim();
  if (!q) throw new JobInputError("Fill in at least one box.");
  return q;
}, NOBODY, [words("Words in the email", true), sender(), { id: "subject", label: "Words in the subject", optional: true }, { id: "after", label: "Since", type: "date", optional: true }]);
/** Emails of one kind, with room for a shop or sender. */
const kind = (q: string, none: string) => found((v) => `${q}${v.words?.trim() ? ` ${plain(v.words)}` : ""}`, none, [words("A name or word in it", true)]);
export const withAttachment = kind("has:attachment", "I found no emails with an attachment like that.");
export const receiptMail = kind('newer_than:1y (subject:receipt OR subject:invoice OR "tax invoice")', "I found no receipts or invoices like that in the last year.");
export const bookingMail = kind('newer_than:1y (subject:booking OR subject:reservation OR subject:itinerary OR "booking confirmation")', "I found no booking confirmations like that in the last year.");
export const parcelMail = kind('newer_than:7d (subject:parcel OR subject:delivery OR subject:shipped OR subject:"on its way" OR "tracking number")', "No parcel emails in the last 7 days.");
export const refundMail = kind('newer_than:60d (subject:refund OR subject:refunded OR "refund has been")', "No refund emails in the last 60 days.");
export const securityMail = kind('newer_than:14d (subject:"security alert" OR subject:"new sign-in" OR subject:"new login" OR subject:"data breach" OR subject:"password was changed")', "No security notices in the last 14 days.");
export const schoolMail = found((v) => `newer_than:14d from:(${plain(need(v, "who", "School or workplace"))})`, "Nothing from there in the last 14 days.", [{ id: "who", label: "School or workplace (its name, or the end of its email address)" }]);
export const lastFrom = look(async (v) => {
  const { list, note } = await inbox(`from:(${plain(need(v, "who", "From who?"))})`, 5);
  return (list[0] ? `${mailLine(list[0])}\n\n${flat(list[0].text, 600)}` : NOBODY) + note;
}, [sender(false)]);
export const aroundDate = found((v) => { const d = date(v, "day", "Around which date?"); return `after:${ymdSlash(new Date(+d - 3 * DAY))} before:${ymdSlash(new Date(+d + 4 * DAY))} ${plain(v.words)}`; }, "I found no emails like that within 3 days of it.", [{ id: "day", label: "Around which date?", type: "date" }, words("A name or word in it", true)]);
export const unopened = look(async () => {
  const { list, note } = await inbox("is:unread older_than:14d unsubscribe", 20), by = new Map<string, number>();
  for (const m of list) by.set(from(m), (by.get(from(m)) ?? 0) + 1);
  return (list.length ? `Newsletters still unread after 2 weeks, from the latest ${list.length}:\n${bullets([...by].sort((a, b) => b[1] - a[1]).map(([n, c]) => `${n}: ${c}`))}` : "I found no newsletters left unread for more than 2 weeks.") + note;
});
export const unreadCount = look(async () => {
  const { list, note } = await inbox("is:unread in:inbox", 20);
  // The search reads at most 20 from each account, so a full page only means "at least".
  return `${list.length >= 20 ? "You have at least" : "You have"} ${count(list.length, "unread email")} in your inbox.${list.length ? `\nNewest:\n${bullets(list.slice(0, 5).map(mailLine))}` : ""}${note}`;
});
export const unanswered = look(() => { const l = listItems({ attention: "needs" }).filter((x) => x.source.kind === "email"); return l.length ? `These look like they need a reply:\n${bullets(l.map(itemLine))}` : "No emails look like they need a reply right now."; });

/** Pulls every match out of the newest few emails that fit, and says which email it came from. */
const pull = (what: string, q: string, get: (t: string) => string[]) => look(async (v) => {
  const { list, note } = await inbox(`${q} ${plain(v.words)}`.trim(), 10);
  const out = list.flatMap((m) => { const hits = [...new Set(get(`${m.subject}\n${m.text}`))].slice(0, 6); return hits.length ? [`${hits.join(", ")} (${flat(m.subject || from(m), 60)}, ${dayName(new Date(m.at))})`] : []; });
  return (out.length ? `${bullets(out, 6)}\nCheck it against the email.` : `I found no ${what} in ${list.length ? `the newest ${count(list.length, "matching email")}` : "your emails"}.`) + note;
}, [words("The shop, sender or a word in the email", !!q)]);
const all = (re: RegExp) => (t: string) => [...t.matchAll(re)].map((m) => (m[1] ?? m[0]).trim());
export const trackingNo = pull("tracking number", "newer_than:60d (tracking OR parcel OR delivery)", all(/\b(?:tracking|consignment|article)(?:\s+(?:number|no\.?|id|code))?\s*[:#]?\s*((?=[A-Z0-9]*\d)[A-Z0-9]{8,34})\b/gi));
export const orderNo = pull("order number", "newer_than:1y order", all(/\border(?:\s+(?:number|no\.?|id|reference|ref))?\s*[:#]+\s*#?((?=[A-Z0-9-]*\d)[A-Z0-9][A-Z0-9-]{3,24})\b/gi));
export const bookingRef = pull("booking reference", "newer_than:1y (booking OR reservation)", all(/\b(?:[Bb]ooking|[Rr]eservation|[Cc]onfirmation)(?:\s+(?:[Rr]eference|[Rr]ef|[Nn]umber|[Nn]o\.?|[Cc]ode|ID))?\s*[:#]+\s*([A-Z0-9]{5,12})\b/g));
export const flightNo = pull("flight number", "newer_than:1y flight", all(/\b((?:QF|VA|JQ|ZL|TT|NZ|SQ|EK|CX|QR|UA|AA|DL|BA|MH|TG|FJ|PG|GA|AK|D7|JL|NH|EY)\s?\d{1,4})\b/g));
const DATES = /\b(?:(?:mon|tues?|wed(?:nes)?|thu(?:rs)?|fri|sat(?:ur)?|sun)(?:day)?,?\s+)?\d{1,2}(?:st|nd|rd|th)?\s+(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)(?:\s+\d{4})?\b|\b\d{1,2}\/\d{1,2}\/\d{2,4}\b/gi;
export const mailDates = pull("dates", "", all(DATES));
export const mailAmounts = pull("amounts", "", all(/\$\s?\d[\d,]*(?:\.\d{2})?/g));
export const mailTask = act("Add to tasks", [words("Words that find the email (sender or subject)"), { id: "due", label: "Due", type: "date", optional: true }], async (v) => {
  const { list } = await inbox(plain(need(v, "words", "Words that find the email")), 5);
  if (!list[0]) throw new JobInputError(NOBODY);
  const m = list[0];
  return `${added(addTodo({ title: m.subject || `Email from ${from(m)}`, note: `From an email: ${from(m)}, ${dayName(new Date(m.at))}.`, ...(v.due ? { due: v.due } : {}) }))}\nFrom: ${mailLine(m)}`;
});

// ---------------- Google Drive (read only) ----------------

async function driveFiles(name: string, max = 15) {
  const accounts = (await listConnections()).filter((a: { toolkit?: string; status?: string }) => a.toolkit === "googledrive" && a.status === "ACTIVE");
  if (!accounts.length) throw new JobInputError("No Google Drive account is connected (Apps and skills).");
  const q = `name contains '${name.replace(/[\\']/g, "\\$&").slice(0, 100)}' and trashed = false`, out: { name: string; at: string; link: string }[] = [], seen = new Set<string>();
  let failed = 0;
  for (const a of accounts) try {
    const args = await argsFor("GOOGLEDRIVE_FIND_FILE", { q: { names: ["q", "query"], value: q }, size: { names: ["pageSize", "page_size"], value: max }, order: { names: ["orderBy", "order_by"], value: "modifiedTime desc" } });
    const data = await executeTool("GOOGLEDRIVE_FIND_FILE", args, a.id), list = data?.files ?? data?.items ?? data?.response_data?.files ?? [];
    for (const f of Array.isArray(list) ? list : []) if (f?.id && !seen.has(f.id)) (seen.add(f.id), out.push({ name: String(f.name ?? f.title ?? "Untitled"), at: String(f.modifiedTime ?? f.modified_time ?? ""), link: String(f.webViewLink ?? `https://drive.google.com/file/d/${f.id}/view`) }));
  } catch { failed++; }
  if (failed === accounts.length) throw new Error("Google Drive couldn't be read just now. Try again soon.");
  return { files: out.sort((a, b) => b.at.localeCompare(a.at)), note: failed ? "\n(One of your Drive accounts couldn't be read.)" : "" };
}
const file = (f: { name: string; at: string; link: string }) => `${f.name}${f.at ? ` (changed ${dayName(new Date(f.at))})` : ""}\n  ${f.link}`;
const NAME = words("A word in the file's name");
export const driveFind = look(async (v) => { const { files, note } = await driveFiles(need(v, "words", NAME.label)); return (files.length ? bullets(files.map(file), 10) : "I found no Drive file with that in its name.") + note; }, [NAME]);
export const driveNewest = look(async (v) => { const { files, note } = await driveFiles(need(v, "words", NAME.label)); return (files.length ? `The one changed last:\n${file(files[0])}` : "I found no Drive file with that in its name.") + note; }, [NAME]);

// ---------------- Tasks ----------------

const added = (t: Todo) => `Added to your tasks: ${t.title}${t.due ? ` (due ${dayName(new Date(t.due))})` : ""}`;
const title: Field = { id: "title", label: "What's the task?" };
export const addTask = act("Add to tasks", [title, { id: "due", label: "Due", type: "date", optional: true }], (v) => added(addTodo({ title: need(v, "title", title.label), ...(v.due ? { due: v.due } : {}) })));
/** "Return the form by Friday": the due date comes from the words. */
export const taskByDay = act("Add to tasks", [{ id: "title", label: "The task and its day, such as \"Return the form by Friday\"" }], (v, now) => {
  const text = need(v, "title", "The task"), due = dueFrom(text, now);
  if (!due) throw new JobInputError("I couldn't find a day in that. Try \"by Friday\" or \"by 12 January\".");
  return added(addTodo({ title: text, due }));
});
export const taskList = (label: string): How => act("Add to tasks", [{ id: "list", label, type: "long" }], (v) => {
  const l = lines(need(v, "list", label)).map((x) => x.replace(/^(?:[-*•]|\d+[.)])\s+/, "")).filter(Boolean);
  if (l.length > 40) throw new JobInputError("That's more than 40 lines. Add them in smaller lots.");
  l.forEach((t) => addTodo({ title: t }));
  return `Added ${count(l.length, "task")}:\n${bullets(l, 40)}`;
});
/** The one open task the words fit, or a plain reason why not. */
function openTask(text: string): { id: string; title: string } {
  const g = groups(), w = text.toLowerCase(), hits = [...g.important, ...g.canWait, ...g.suggested.filter((t) => t.kind === "task")].filter((t) => t.title.toLowerCase().includes(w));
  if (hits.length !== 1) throw new JobInputError(hits.length ? `"${text}" fits ${hits.length} tasks: ${hits.slice(0, 5).map((t) => t.title).join("; ")}. Use more of the words.` : `No open task has "${text}" in it.`);
  return hits[0];
}
export const tasksDone = act("Tick them off", [{ id: "list", label: "Words from each task, one per line", type: "long" }], (v) => {
  // Find them all first, so a line that fits nothing changes nothing.
  const l = lines(need(v, "list", "Words from each task")).map(openTask);
  l.forEach((t) => updateTodo(t.id, { done: true }));
  return `Ticked off:\n${bullets(l.map((t) => t.title))}`;
});
export const taskNextWeek = act("Move it", [words("Words from the task")], (v, now) => {
  const t = openTask(need(v, "words", "Words from the task")), d = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 7);
  updateTodo(t.id, { due: localParts(d).ymd });
  return `"${t.title}" is now due ${dayName(d)}.`;
});

// ---------------- Calendar ----------------

const calDay: Field = { id: "date", label: "Which day?", type: "date" }, start: Field = { id: "time", label: "Starts at", type: "time", value: "09:00" }, long: Field = { id: "minutes", label: "How many minutes?", type: "number", value: "60" };
const mins = (v: Values, max = 1440) => { const n = Number(need(v, "minutes", long.label)); if (!Number.isInteger(n) || n < 1 || n > max) throw new JobInputError(`Enter a whole number of minutes from 1 to ${max}.`); return n; };
async function put(summary: string, at: Date, durationMinutes: number, location?: string) {
  const r = await createEvent({ summary, start: `${localParts(at).ymd}T${localParts(at).hm}`, durationMinutes, ...(location ? { location } : {}) });
  if (r.status === "failed") throw new Error(r.detail);
  return `${r.detail}\n${dayName(at)}, ${hm(at)} to ${hm(new Date(+at + durationMinutes * 60_000))}.`;
}
export const addEvent = act("Add to calendar", [{ id: "title", label: "What's it called?" }, calDay, start, long, { id: "where", label: "Where?", optional: true }], (v) => {
  const at = new Date(`${need(v, "date", calDay.label)}T${need(v, "time", start.label)}:00`);
  if (!Number.isFinite(+at)) throw new JobInputError("Choose a day and a time.");
  return put(need(v, "title", "What's it called?"), at, mins(v), v.where?.trim());
});
/** Blocks out time straight before an event that's already on the calendar. */
const before = (name: string, minutes: string) => act("Add to calendar", [words("A word in the event's name"), { ...long, value: minutes }], async (v, now) => {
  const w = need(v, "words", "A word in the event's name"), r = await readCalendars(now, new Date(+now + 60 * DAY), 250);
  if (!r.calendarsRead) throw new JobInputError("No calendar could be read. Check Google Calendar in Apps and skills.");
  const e = r.events.filter((x) => !x.allDay && x.title.toLowerCase().includes(w.toLowerCase()) && +new Date(x.start) > +now).sort((a, b) => +new Date(a.start) - +new Date(b.start))[0];
  if (!e) throw new JobInputError(`No timed event in the next 60 days has "${w}" in its name.`);
  const n = mins(v, 480);
  return put(`${name}: ${e.title}`, new Date(+new Date(e.start) - n * 60_000), n);
});
export const travelBefore = before("Travel", "30");
export const prepBefore = before("Prepare", "45");

// ---------------- Places and trips ----------------

const place: Field = { id: "place", label: "Which saved place?" }, repeats = ["once", "every weekday", "every day"];
const placeLine = (r: PlaceReminder) => `${r.text}, when you ${r.when} ${r.when === "arrive" ? "at " : ""}${r.placeName}, ${r.repeat}`;
export const atPlace = (dir: "arrive" | "leave" | "choose", text = "", where = "", repeat = "once"): How => act("Set reminder", [
  { id: "text", label: "Remind me to…", value: text }, { ...place, value: where },
  ...(dir === "choose" ? [{ id: "when", label: "When I…", type: "choice", choices: ["arrive", "leave"], value: "arrive" } as Field] : []),
  { id: "repeat", label: "How often?", type: "choice", choices: repeats, value: repeat },
], (v) => {
  const f = findPlaceByName(need(v, "place", place.label));
  if ("question" in f) throw new JobInputError(f.question);
  try { return `Reminder set: ${placeLine(addPlaceReminder({ place: f.place, when: dir === "choose" ? v.when : dir, text: need(v, "text", "Remind me to…"), repeat: v.repeat }))}.`; } catch (e) { throw e instanceof PlaceReminderError ? new JobInputError(e.message) : e; }
});
export const placeList = act("Check", [words("To cancel one, type words from it. Leave empty to list them", true)], (v) => {
  const l = listPlaceReminders(), w = v.words?.trim().toLowerCase();
  if (!w) return l.length ? bullets(l.map(placeLine)) : "You have no place reminders.";
  const hits = l.filter((r) => placeLine(r).toLowerCase().includes(w));
  if (hits.length !== 1) throw new JobInputError(hits.length ? "That fits more than one. Use more of the words." : "No place reminder has that in it.");
  cancelPlaceReminder(hits[0].id);
  return `Cancelled: ${placeLine(hits[0])}.`;
});
/** The nearest places of one kind ahead, from the phone's direction of travel. */
export const ahead = (query: string) => look(async () => (await placeAhead("Things to ask (finding a place ahead)", { query })).summary);
const navigate = async (q: string, name: string) => {
  if (!bridgeAvailable()) throw new JobInputError("Opening directions needs the DanDroid app on your phone.");
  await bridge("/open-url", { url: `google.navigation:q=${encodeURIComponent(q)}&mode=d` }, 15_000);
  return `Directions to ${name} are open on your phone.`;
};
export const directions = act("Open directions", [{ id: "to", label: "Where to?" }], (v) => navigate(need(v, "to", "Where to?"), need(v, "to", "Where to?")));
export const goThere = act("Open directions", [{ id: "n", label: "Which one?", type: "choice", choices: ["First", "Second", "Third"], value: "First" }], (v) => {
  const p = lastPlaces()[["First", "Second", "Third"].indexOf(v.n)];
  if (!p) throw new JobInputError("There's no recent list of places. Run one of the \"ahead of me\" jobs first.");
  return navigate(`${p.lat.toFixed(6)},${p.lon.toFixed(6)}`, p.name);
});

const trip: Field = { id: "words", label: "Which event today? (leave empty for the next one)", optional: true };
async function journey(v: Values) {
  const l = (await journeyList()).journeys.filter((j) => j.hasVenue), w = v.words?.trim().toLowerCase();
  const j = w ? l.find((x) => `${x.title} ${x.place ?? ""}`.toLowerCase().includes(w)) : l[0];
  if (!j) throw new JobInputError(w ? "No event with a place left today has that in its name." : "You have no more events with a place today, so there's no trip to check.");
  return j.key;
}
const checked = (r: { checkedAt: string; live: boolean }) => `\n(${r.live ? "Live, checked" : "Saved from"} ${hm(new Date(r.checkedAt))}.)`;
const driving = (f: (r: DriveResult) => string) => look(async (v) => {
  const r = await drive(await journey(v));
  if (r.alreadyThere) return `You're already at ${r.destination}.`;
  if (!r.options.length) throw new JobInputError(r.problem ?? "No driving time came back. Try again soon.");
  return f(r) + checked(r);
}, [trip]);
const riding = (f: (r: TransitResult) => string) => look(async (v) => {
  const r = await transit(await journey(v));
  if (r.alreadyThere) return `You're already at ${r.destination}.`;
  if (!r.options.length) throw new JobInputError(r.problem ?? "No trips came back. Try again soon.");
  return f(r) + checked(r);
}, [trip]);
const toll = (t: boolean) => (t ? "with tolls" : "without tolls"), clock = (iso: string) => hm(new Date(iso));
const quickest = (r: DriveResult) => r.options.reduce((a, b) => (b.minutes < a.minutes ? b : a));
export const leaveBy = driving((r) => `For ${r.title} at ${clock(r.start)}:\n${bullets(r.options.map((o) => `leave by ${clock(o.leaveBy)} ${toll(o.tolls)} (${o.minutes} minutes)`))}`);
export const driveTime = driving((r) => `To ${r.destination} right now:\n${bullets(r.options.map((o) => `${o.minutes} minutes ${toll(o.tolls)}, ${o.km} km${o.delayMinutes > 0 ? `, ${o.delayMinutes} minutes of it traffic` : ""}`))}`);
export const tollSaves = driving((r) => { const a = r.options.find((o) => o.tolls), b = r.options.find((o) => !o.tolls); return a && b ? (b.minutes > a.minutes ? `The toll road saves ${count(b.minutes - a.minutes, "minute")}: ${a.minutes} against ${b.minutes}.` : `The toll road saves no time: ${a.minutes} minutes against ${b.minutes}.`) : "Only one route came back, so there's nothing to compare."; });
export const late = driving((r) => { const o = quickest(r); return o.lateMinutes > 0 ? `If you leave now you'd be about ${count(o.lateMinutes, "minute")} late for ${r.title}.` : `No. If you leave now you'd get to ${r.title} at ${clock(o.arrive)}, and it starts at ${clock(r.start)}.`; });
export const whySlow = driving((r) => r.incidents?.length ? bullets(r.incidents.map((i) => `${i.kind}${i.road ? ` on ${i.road}` : ""}: ${i.description}${i.delayMinutes ? ` (${count(i.delayMinutes, "minute")})` : ""}`)) : `No incidents are reported on the way to ${r.destination}. Traffic is adding ${count(Math.max(0, quickest(r).delayMinutes), "minute")}.`);
export const lateText = driving((r) => `${lateMessage(r)}\n\nCopy it, then choose who to send it to.`);
const leg = (r: TransitResult) => (l: TransitResult["options"][number]["legs"][number]) => `${l.line ?? l.mode}: ${l.from} at ${clock(l.depart)}, off at ${l.to} at ${clock(l.arrive)}${l.delayMinutes && l.delayMinutes > 0 ? ` (${count(l.delayMinutes, "minute")} late)` : ""}`;
const rides = (o: TransitResult["options"][number]) => o.legs.filter((l) => !/walk|foot/i.test(l.mode));
const option = (o: TransitResult["options"][number]) => `leave ${clock(o.depart)}, arrive ${clock(o.arrive)} (${o.minutes} minutes)`;
export const trips = riding((r) => `To ${r.destination}:\n${bullets(r.options.map((o) => `${option(o)}${o.delayMinutes > 0 ? `, ${count(o.delayMinutes, "minute")} late` : ""}`))}${alerts(r)}`);
const alerts = (r: TransitResult) => { const l = [...new Set(r.options.flatMap((o) => o.alerts))]; return l.length ? `\nService alerts:\n${bullets(l, 5)}` : ""; };
export const nextTrain = riding((r) => { const l = r.options.map((o) => rides(o)[0]).filter(Boolean)[0]; return l ? leg(r)(l) : "That trip is only walking."; });
export const stops = riding((r) => bullets(rides(r.options[0]).map(leg(r))) || "That trip is only walking.");
export const running = riding((r) => { const o = r.options[0]; return !o.realtime ? "There's no live information for that trip yet." : o.delayMinutes > 0 ? `Yes, about ${count(o.delayMinutes, "minute")} late.` : "No, it's running on time."; });
export const trackwork = riding((r) => alerts(r).trim() || "No service alerts are listed for that trip.");
export const changes = riding((r) => bullets(r.options.map((o) => `${option(o)}: ${count(Math.max(0, rides(o).length - 1), "change")}`)));
export const onTime = riding((r) => { const o = r.options.filter((x) => x.arrive <= r.start).sort((a, b) => b.depart.localeCompare(a.depart))[0]; return o ? `The latest one that gets you there on time: ${option(o)}.` : `None of the suggested trips arrives before ${clock(r.start)}. The first gets there at ${clock(r.options[0].arrive)}.`; });
export const driveOrRide = look(async (v) => {
  const key = await journey(v), [d, t] = await Promise.allSettled([drive(key), transit(key)]);
  const a = d.status === "fulfilled" && d.value.options.length ? quickest(d.value) : null, b = t.status === "fulfilled" ? t.value.options[0] : null;
  if (!a && !b) throw d.status === "rejected" ? d.reason : new JobInputError("Neither trip could be checked just now.");
  return `Driving: ${a ? `${a.minutes} minutes ${toll(a.tolls)}` : "couldn't be checked"}\nPublic transport: ${b ? option(b) : "couldn't be checked"}`;
}, [trip]);

// ---------------- Messages and notifications (read only) ----------------

function itemLine(x: { sender: string; service: string; at: string; text: string; subject?: string }) { return `${safeAlert(x.sender)} (${x.service}, ${when(x.at)}): ${flat(safeAlert(x.subject || x.text), 100)}`; }
type Item = ReturnType<typeof listItems>[number];
const desk = (pick: (l: Item[], v: Values, now: Date) => Item[], none: string, fields?: Field[]) => look((v, now) => { const l = pick(listItems({ status: "all" }), v, now); return l.length ? bullets(l.map(itemLine)) : none; }, fields);
const waiting = (l: Item[]) => { const needs = new Set(listItems({ attention: "needs" }).map((x) => x.id)); return l.filter((x) => needs.has(x.id)); };
export const waitingLongest = desk((l) => waiting(l).sort((a, b) => a.at.localeCompare(b.at)), "Nobody is waiting for a reply.");
export const messagedBy = desk((l, v) => l.filter((x) => `${x.sender} ${x.conversation ?? ""}`.toLowerCase().includes(need(v, "who", "Who?").toLowerCase())), "I've seen no messages from them.", [{ id: "who", label: "Who?" }]);
const hours: Field = { id: "hours", label: "In the last how many hours?", type: "number", value: "3" };
const within = (v: Values) => { const n = Number(need(v, "hours", hours.label)); if (!(n > 0 && n <= 72)) throw new JobInputError("Enter a number of hours from 1 to 72."); return n; };
export const cameIn = desk((l, v, now) => l.filter((x) => +now - Date.parse(x.at) <= within(v) * 3_600_000), "Nothing came in during that time.", [hours]);
export const questions = desk((l) => l.filter((x) => x.status === "pending" && x.text.includes("?")), "No waiting message asks a question.");
export const withDate = desk((l) => l.filter((x) => x.status === "pending" && dueFrom(x.text, new Date(x.at))), "No waiting message mentions a date.");
const NOT_READ = "\n(Only the apps you've let DanDroid read are included.)";
const notes = (test: RegExp | ((v: Values) => string), none: string, fields?: Field[]) => look((v, now) => {
  const want = typeof test === "function" ? test(v).toLowerCase() : null;
  const l = recent({ sinceHours: 24 }).filter((n) => !n.summary && new Date(n.postedAt).toDateString() === now.toDateString() && (want !== null ? n.app.toLowerCase().includes(want) : (test as RegExp).test(`${n.app} ${n.pkg}`)));
  return (l.length ? bullets(l.map((n) => `${n.app}, ${hm(new Date(n.postedAt))}: ${flat(safeAlert(`${n.title} ${n.text}`), 120)}`)) : none) + NOT_READ;
}, fields);
export const notesToday = notes(/./, "No notifications have come in today.");
export const notesFrom = notes((v) => need(v, "app", "Which app?"), "That app has sent nothing today.", [{ id: "app", label: "Which app?" }]);
export const notesBank = notes(/bank|commbank|westpac|\banz\b|\bnab\b|macquarie|\bing\b|\bup\b|bendigo|suncorp/i, "No bank app has sent an alert today.");
export const notesDelivery = notes(/auspost|australia post|parcel|deliver|toll|dhl|fedex|uber eats|doordash|menulog|amazon/i, "No delivery app has sent an update today.");
export const notesSchool = notes(/compass|sentral|school|seesaw|classdojo|canvas/i, "No school app has sent a notice today.");

// ---------------- Memory, old chats and saved links ----------------

/** Saves one detail. The topic goes with it, so "size 9" still makes sense later. */
export const keep = (topic: string, label: string): How => act("Remember it", [{ id: "text", label }], (v) => {
  const r = remember({ text: `${topic ? `${topic}: ` : ""}${need(v, "text", label)}`, where: "fact", botId: me().id });
  if (r.status === "refused") throw new JobInputError(r.reason);
  return `${r.status === "already" ? "I already remember that" : "I'll remember"}: ${r.text}\nSee or change it in Memory.`;
});
const drop = (text: string) => {
  const r = forgetDetail(me().id, text);
  if (r.choices) throw new JobInputError(`That fits more than one: ${r.choices.join("; ")}. Use more of the words.`);
  if (!r.forgot) throw new JobInputError("I'm not remembering anything with those words in it.");
  return r.forgot;
};
export const forgetIt = act("Forget it", [words("Words from what I should forget")], (v) => `Forgotten: ${drop(need(v, "words", "Words from what I should forget"))}`);
export const correct = act("Change it", [words("Words from the wrong detail"), { id: "text", label: "What's right?" }], (v) => {
  const text = need(v, "text", "What's right?"), old = drop(need(v, "words", "Words from the wrong detail")), r = remember({ text, where: "fact", botId: me().id });
  if (r.status !== "refused") return `Changed.\nWas: ${old}\nNow: ${r.text}`;
  remember({ text: old, where: "fact", botId: me().id });
  throw new JobInputError(`${r.reason} The old detail is still saved.`);
});
export const knowAbout = look((v) => { const l = searchFacts(need(v, "words", "Who?"), 10) as { text: string }[]; return l.length ? bullets(l.map((f) => f.text)) : "I'm not remembering anything about them."; }, [words("Who?")]);
export const oldChats = look((v) => searchChats(need(v, "words", "Words to look for"), { callerId: me().id, limit: 8 }).replace(/ \[(?:current|saved [^,\]]+), message [^\]]+\]/g, ""), [words("Words to look for")]);

const url: Field = { id: "url", label: "The link" };
const address = (v: Values, id = "url", label = url.label) => {
  const s = need(v, id, label), u = /^https?:\/\//i.test(s) ? s : `https://${s}`;
  try { const x = new URL(u); if (!x.hostname.includes(".") && x.hostname !== "localhost") throw 0; if (x.username || x.password) throw 0; return x.href; } catch { throw new JobInputError("That doesn't look like a web address."); }
};
export const saveLink = (keyword: string, ask = "") => act("Save it", [url, { id: "title", label: "What is it?", optional: true }, { id: "keys", label: ask || "Keywords, with commas between", optional: !ask, ...(keyword ? { value: keyword } : {}) }], (v) => {
  const r = saveResource({ url: address(v), ...(v.title?.trim() ? { title: v.title.trim() } : {}), keywords: v.keys.split(",").map((x) => x.trim()).filter(Boolean) });
  return `Saved in Resources: ${r.title}${r.keywords.length ? ` (${r.keywords.join(", ")})` : ""}`;
});
export const oldLinks = look(() => { const l = listResources({ archived: "all" }).sort((a, b) => a.lastUsedAt.localeCompare(b.lastUsedAt)).slice(0, 5); return l.length ? `The links you haven't used for longest:\n${bullets(l.map((r) => `${r.title}${r.url ? `\n  ${r.url}` : ""}`))}` : "You have no saved links yet."; });

// ---------------- Web pages ----------------

export const webLinks = look((v) => webSearch(need(v, "words", "What should I search for?")), [words("What should I search for?")]);
const AGENT = "Mozilla/5.0 (Linux; Android 15) DanDroid/0.1";
async function page(v: Values) {
  const at = address(v), res = await fetch(at, { headers: { "user-agent": AGENT }, redirect: "follow", signal: AbortSignal.timeout(20_000) });
  if (!res.ok) throw new Error(`That page answered with an error (${res.status}).`);
  return { html: (await res.text()).slice(0, 2_000_000), at: res.url || at };
}
const bare = (h: string) => h.replace(/<(script|style)[\s\S]*?<\/\1>/gi, "").replace(/<[^>]+>/g, " ").replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/&#0?39;|&rsquo;/g, "'").replace(/&quot;/g, '"').replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/\s+/g, " ").trim();
const linksOn = (html: string, at: string) => { const seen = new Set<string>(); return [...html.matchAll(/<a\b[^>]*\bhref\s*=\s*["']([^"'#][^"']*)["'][^>]*>([\s\S]*?)<\/a>/gi)].flatMap((m) => { try { const u = new URL(m[1].replace(/&amp;/g, "&"), at); if (!/^https?:$/.test(u.protocol) || seen.has(u.href)) return []; seen.add(u.href); return [{ url: u.href, text: bare(m[2]) }]; } catch { return []; } }); };
export const contactPage = look(async (v) => { const p = await page(v), l = linksOn(p.html, p.at).filter((x) => /contact|enquir|get in touch|feedback/i.test(`${x.text} ${x.url}`)); return l.length ? bullets(l.map((x) => `${x.text || "Contact"}\n  ${x.url}`), 5) : "I found no contact link on that page. Try the site's main page."; }, [{ ...url, label: "The website" }]);
export const keepLinks = act("Save them", [url, words("Only links with this word", true), { id: "keys", label: "Keyword to save them under" }], async (v) => {
  const p = await page(v), w = v.words?.trim().toLowerCase(), key = need(v, "keys", "Keyword to save them under");
  const l = linksOn(p.html, p.at).filter((x) => x.text && (!w || `${x.text} ${x.url}`.toLowerCase().includes(w)));
  if (!l.length) throw new JobInputError("I found no links like that on the page.");
  if (l.length > 30) throw new JobInputError(`That page has ${l.length} links like that. Add a word to narrow it to 30 or fewer.`);
  l.forEach((x) => saveResource({ url: x.url, title: x.text, keywords: [key] }));
  return `Saved ${count(l.length, "link")} under "${key}":\n${bullets(l.map((x) => x.text), 30)}`;
});
export const pageTable = look(async (v) => {
  const { html } = await page(v), t = [...html.matchAll(/<table\b[\s\S]*?<\/table>/gi)].map((m) => [...m[0].matchAll(/<tr\b[\s\S]*?<\/tr>/gi)].map((r) => [...r[0].matchAll(/<t[hd]\b[^>]*>([\s\S]*?)<\/t[hd]>/gi)].map((c) => bare(c[1])))).sort((a, b) => b.length - a.length)[0];
  return t?.length ? t.slice(0, 200).map((r) => r.join(" | ")).join("\n") : "I found no table on that page. Some pages only draw theirs with JavaScript, which this can't read.";
}, [url]);
const home = (show: (t: string) => string) => look(async (v) => { try { return show(await tailnetFetch(address(v, "url", "Its address"))); } catch (e) { if (e instanceof JobInputError) throw e; return `No answer. ${(e as Error).message}`; } }, [{ id: "url", label: "Its address, such as http://my-pc.example:8080" }]);
export const homeAnswers = home((t) => { const code = Number(t.match(/^HTTP (\d+)/)?.[1]); return code >= 500 ? `It answered, but with an error (${code}).` : `Yes, it's answering (${code}).`; });

// ---------------- School terms and DanDroid itself ----------------

const NO_TERMS = "No term dates are set up. Add them in Morning Brief settings.";
export const termWeek = look((_v, now) => { const { terms } = briefSettings(); if (!terms.terms.length) return NO_TERMS; const w = currentSchoolWeek(now, terms); return w.current ? `It's Term ${w.current.term}, week ${w.current.week}.` : dayStatus(now, terms).reason; });
export const schoolDaysLeft = look((_v, now) => {
  const { terms } = briefSettings(), today = localParts(now).ymd, t = terms.terms.find((x) => today >= x.start && today <= x.end);
  if (!terms.terms.length) return NO_TERMS;
  if (!t) return dayStatus(now, terms).reason;
  let n = 0;
  for (let d = new Date(now.getFullYear(), now.getMonth(), now.getDate()); localParts(d).ymd <= t.end; d = new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1)) if (dayStatus(d, terms).schoolDay) n++;
  return `${count(n, "school day")} left in ${t.name}, counting today if it's one. The last day is ${dayName(new Date(`${t.end}T00:00:00`))}.${t.confirmed ? "" : "\n(You haven't confirmed these term dates yet.)"}`;
});
export const termDates = look(() => { const { terms, days } = briefSettings().terms, d = (s: string) => dayName(new Date(`${s}T00:00:00`)); return terms.length ? bullets([...terms.map((t) => `${t.name}: ${d(t.start)} to ${d(t.end)}${t.confirmed ? "" : " (not confirmed)"}`), ...days.map((x) => `${x.name}: ${d(x.start)}${x.end !== x.start ? ` to ${d(x.end)}` : ""}`)], 40) : NO_TERMS; });
export const holidayOverlap = look((v) => {
  const { terms } = briefSettings(), a = date(v, "from", "From"), b = date(v, "to", "To"), hit: string[] = [];
  if (!terms.terms.length) return NO_TERMS;
  if (b < a || +b - +a > 366 * DAY) throw new JobInputError("The last day must be after the first, within a year.");
  for (let d = a; d <= b; d = new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1)) if (dayStatus(d, terms).schoolDay) hit.push(dayName(d));
  return hit.length ? `Yes, ${count(hit.length, "school day")}: ${hit.slice(0, 12).join(", ")}${hit.length > 12 ? "…" : ""}.` : "No, none of those days is a school day.";
}, [{ id: "from", label: "From", type: "date" }, { id: "to", label: "To", type: "date" }]);
export const endHelper = act("Close it", [words("The helper's name")], (v) => {
  const w = need(v, "words", "The helper's name").toLowerCase(), l = helperList() as { id: string; name: string }[], hit = l.filter((h) => h.name.toLowerCase().includes(w));
  if (hit.length !== 1) throw new JobInputError(l.length ? `Which one? ${l.map((h) => h.name).join(", ")}.` : "No helpers are open.");
  closeHelper(hit[0].id, "Closed from Things to ask.");
  return `Closed ${hit[0].name}.`;
});
