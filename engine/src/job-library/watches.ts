import { mainBot } from "../bots.ts";
import { changeScript, createRoutine } from "../routines.ts";
import { describeSchedule, nextOccurrence, type Schedule } from "../schedule.ts";
import { scriptProblem } from "../task-code/safety.ts";
import { JobInputError, need } from "./read.ts";
import type { Field, How, Values } from "./types.ts";

/**
 * Repeating jobs that run by saved code from the first day, with nothing for the AI to write. Each one is a routine: it's
 * listed, paused and deleted in Routines & alerts. The code is fixed here; only the person's answers (`c`) are filled in.
 * A page or email that looks odd is reported in the run's result, never thrown, because a thrown error asks the AI to help.
 */
const OFTEN: Record<string, (time: string) => Schedule> = {
  "Every hour": () => ({ kind: "custom", custom: { mode: "interval", minutes: 60 } }),
  "Every 3 hours": () => ({ kind: "custom", custom: { mode: "interval", minutes: 180 } }),
  "Every day": (time) => ({ kind: "daily", time }),
  Weekdays: (time) => ({ kind: "weekly", days: [1, 2, 3, 4, 5], time }),
  "Every Monday": (time) => ({ kind: "weekly", days: [1], time }),
  "Every Friday": (time) => ({ kind: "weekly", days: [5], time }),
  "Every Sunday": (time) => ({ kind: "weekly", days: [0], time }),
  "First of each month": (time) => ({ kind: "daily", time }),
};
type Setup = { title: (v: Values) => string; fields: Field[]; often: string; time?: string; code: string; answers?: (v: Values) => Record<string, unknown> };

function watch(w: Setup): How {
  const fields: Field[] = [...w.fields, { id: "often", label: "How often?", type: "choice", choices: Object.keys(OFTEN), value: w.often }, { id: "at", label: "At what time? (not used for hourly checks)", type: "time", value: w.time ?? "08:00" }];
  return {
    kind: "do", button: "Start it", fields,
    run: (v, now) => {
      const bot = mainBot();
      if (!bot) throw new JobInputError("Make a bot first, so the job has an owner.");
      const at = need(v, "at", "At what time?");
      if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(at)) throw new JobInputError("Choose a time.");
      const schedule = OFTEN[v.often](at), monthly = v.often === "First of each month";
      const script = script1({ ...(w.answers?.(v) ?? {}), ...(monthly ? { monthly } : {}) }, w.code), bad = scriptProblem(script);
      if (bad) throw new JobInputError(bad);
      const title = w.title(v).replace(/\s+/g, " ").slice(0, 100);
      const made = createRoutine({ botId: bot.id, title, prompt: `${title}. Read only, and tell the person with notify_user only when there's something to say.`, schedule });
      changeScript(made.id, (r) => { r.script = script; r.mode = "script"; });
      if (!nextOccurrence(schedule, now)) throw new JobInputError("That would never run. Choose another time.");
      return `Started: ${title}\n${monthly ? `The first of each month at ${at}` : describeSchedule(schedule)}.\nIt runs by saved code. AI only steps in if that code breaks. Stop it in Routines & alerts.`;
    },
  };
}
/** The answers go in as JSON, so nothing typed can ever be read as code. */
const script1 = (c: Record<string, unknown>, code: string) => `async (h) => {
  const c = ${JSON.stringify(c).replace(/</g, "\\u003c").replace(/\u2028/g, "\\u2028").replace(/\u2029/g, "\\u2029")};
  if (c.monthly && !(await h.localParts()).ymd.endsWith("-01")) return "Not the first of the month.";
${code}
}`;

const url: Field = { id: "url", label: "The page's link" };
const page = (v: Values) => {
  const s = need(v, "url", url.label), u = /^https?:\/\//i.test(s) ? s : `https://${s}`;
  try { const x = new URL(u); if (!x.hostname.includes(".") || x.username || x.password) throw 0; return x.href; } catch { throw new JobInputError("That doesn't look like a web address."); }
};
const host = (v: Values) => new URL(page(v)).hostname.replace(/^www\./, "");
/** The page as plain words. */
const READ = `  const html = await h.fetchText(c.url);
  const text = html.replace(/<(script|style|noscript)[\\s\\S]*?<\\/\\1>/gi, " ").replace(/<[^>]+>/g, " ").replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/&#0?36;/g, "$").replace(/\\s+/g, " ").trim();
  if (text.length < 40) return "The page has almost no words without JavaScript, so this can't watch it.";
`;
const priceCode = `${READ}  const near = c.near ? text.toLowerCase().indexOf(c.near) : 0;
  if (near < 0) return "I couldn't find the item's name on the page.";
  const m = text.slice(near).match(/\\$\\s?(\\d[\\d,]*)(?:\\.(\\d{2}))?/);
  if (!m) return "I couldn't find a price on the page.";
  const cents = Number(m[1].replace(/,/g, "")) * 100 + Number(m[2] || 0), show = (n) => "$" + (n / 100).toFixed(2);
  const old = await h.loadState();
  await h.saveState({ cents });
  if (c.limit) {
    if (cents <= c.limit && !(old && old.cents <= c.limit)) await h.notify("Price is under your limit", show(cents) + " now. " + c.url);
    return "The price is " + show(cents) + ".";
  }
  if (old && old.cents !== cents) await h.notify("Price changed", show(cents) + " now, was " + show(old.cents) + ". " + c.url);
  return "The price is " + show(cents) + (old ? ", was " + show(old.cents) + "." : ". Watching from now.");`;
const near: Field = { id: "near", label: "The item's name as the page shows it (so I read the right price)", optional: true };
const low = (v: Values, id: string) => (v[id] ?? "").trim().toLowerCase();
export const priceChange = (often = "Every day") => watch({ title: (v) => `Watch the price at ${host(v)}`, fields: [url, near], often, answers: (v) => ({ url: page(v), near: low(v, "near") }), code: priceCode });
export const priceLimit = watch({ title: (v) => `Tell me when the price drops at ${host(v)}`, fields: [url, near, { id: "limit", label: "Tell me at or under ($)", type: "number" }], often: "Every day", code: priceCode, answers: (v) => {
  const n = Number(need(v, "limit", "Tell me at or under ($)").replace(/[$,\s]/g, ""));
  if (!(n > 0 && n < 1e7)) throw new JobInputError("Enter the price in dollars.");
  return { url: page(v), near: low(v, "near"), limit: Math.round(n * 100) };
} });
/** Tells the person when words appear on, or disappear from, a page. */
const wordsOn = (title: string, often: string, label: string, value: string, gone: boolean) => watch({
  title: (v) => `${title} at ${host(v)}`, fields: [url, { id: "words", label, value }], often, answers: (v) => ({ url: page(v), words: need(v, "words", label).toLowerCase(), gone, title }),
  code: `${READ}  const there = text.toLowerCase().includes(c.words), yes = c.gone ? !there : there, old = await h.loadState();
  await h.saveState({ yes });
  if (yes && old && !old.yes) await h.notify(c.title, "\\"" + c.words + "\\" is " + (c.gone ? "gone from" : "now on") + " the page. " + c.url);
  return yes ? (old ? "Yes: " : "Already true when I started: ") + "\\"" + c.words + "\\" is " + (c.gone ? "not on" : "on") + " the page." : "Not yet.";`,
});
export const backInStock = (often = "Every hour") => wordsOn("Back in stock", often, "Words the page shows while it's sold out", "out of stock", true);
export const onSale = (often = "Every hour") => wordsOn("Tickets on sale", often, "Words the page shows once they're on sale", "buy tickets", false);
export const recall = wordsOn("Product named on a safety page", "Every day", "The product's name or model", "", false);
/** Tells the person about lines that weren't on the page last time. */
export const newOnPage = (title: string, often = "Every day") => watch({
  title: (v) => `${title} at ${host(v)}`, fields: [url, { id: "words", label: "Only lines with this word", optional: true }], often, answers: (v) => ({ url: page(v), words: low(v, "words"), title }),
  code: `  const html = await h.fetchText(c.url);
  const lines = [...new Set(html.replace(/<(script|style|noscript)[\\s\\S]*?<\\/\\1>/gi, " ").replace(/<\\/(a|h\\d|li|p|td|div|tr)>|<br[^>]*>/gi, "\\n").replace(/<[^>]+>/g, " ").replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").split("\\n").map((x) => x.replace(/\\s+/g, " ").trim()))].filter((x) => x.length > 14 && (!c.words || x.toLowerCase().includes(c.words)));
  if (!lines.length) return c.words ? "Nothing on the page has that word yet." : "The page has almost no words without JavaScript, so this can't watch it.";
  const code = (s) => { let n = 5381; for (const x of s) n = ((n * 33) ^ x.codePointAt(0)) >>> 0; return n.toString(36); };
  const now = lines.slice(0, 400).map(code), old = await h.loadState();
  await h.saveState(now);
  if (!old) return "Watching " + now.length + " lines from now.";
  const fresh = lines.slice(0, 400).filter((x, i) => !old.includes(now[i]));
  if (fresh.length) await h.notify(c.title, fresh.slice(0, 3).join("; ").slice(0, 250) + ". " + c.url);
  return fresh.length ? "New: " + fresh.slice(0, 5).join("; ") : "Nothing new.";`,
});
export const siteDown = (often = "Every hour") => watch({
  title: (v) => `Check ${host(v)} is working`, fields: [url], often, answers: (v) => ({ url: page(v) }),
  code: `  let up = true, why = "";
  try { await h.fetchText(c.url); } catch (e) { up = false; why = String((e && e.message) || e).slice(0, 80); }
  const old = await h.loadState();
  await h.saveState({ up });
  if (old ? old.up !== up : !up) await h.notify(up ? "The website is back" : "The website isn't answering", c.url + (why ? " (" + why + ")" : ""));
  return up ? "It's working." : "It isn't answering: " + why;`,
});

// ---------------- Email ----------------

const plain = (s: string) => s.replace(/["(){}:]/g, " ").replace(/(^|\s)-+/g, " ").replace(/\s+/g, " ").trim().slice(0, 100);
const mail = (title: string, often: string, label: string, q: (w: string) => string, optional = false) => watch({
  title: (v) => (plain(v.words ?? "") ? `${title}: ${plain(v.words)}` : title), fields: label ? [{ id: "words", label, ...(optional ? { optional } : {}) }] : [], often,
  answers: (v) => ({ q: `newer_than:3d ${q(optional || !label ? plain(v.words ?? "") : plain(need(v, "words", label)))}`.trim(), title }),
  code: `  const r = await h.emailSearch(c.q, 15), old = await h.loadState();
  if (!r.messages.length && r.problems.length) return "Email couldn't be read: " + r.problems.join(" ");
  const ids = r.messages.map((m) => m.id), seen = old || [];
  await h.saveState([...new Set([...ids, ...seen])].slice(0, 100));
  const fresh = old ? r.messages.filter((m) => !seen.includes(m.id)) : [];
  if (fresh.length) await h.notify(c.title, fresh.slice(0, 3).map((m) => m.from.replace(/<[^>]*>/g, "").trim() + ": " + m.subject).join("; "));
  return fresh.length ? "Told you about " + fresh.length + "." : old ? "Nothing new." : "Watching from now.";`,
});
export const mailAbout = mail("Email arrived", "Every hour", "Words to look for", (w) => w);
export const mailFrom = (title = "Email arrived", often = "Every hour") => mail(title, often, "From who?", (w) => `from:(${w})`);
export const mailBounce = mail("An email bounced", "Every hour", "", () => "from:(mailer-daemon OR postmaster)");
export const mailParcel = mail("Delivery email", "Every day", "The shop, if you want just one", (w) => `(subject:delivery OR subject:shipped OR subject:parcel OR "on its way") ${w}`, true);
export const mailBill = mail("Bill email", "Every day", "The company, if you want just one", (w) => `(subject:bill OR subject:invoice OR subject:statement) ${w}`, true);

// ---------------- Messages, calendar, tasks, bills and weather ----------------

export const messageFrom = (title = "Message arrived") => watch({
  title: (v) => `${title} from ${need(v, "who", "Who?")}`, fields: [{ id: "who", label: "Who?" }], often: "Every hour", answers: (v) => ({ who: need(v, "who", "Who?").toLowerCase() }),
  code: `  const l = (await h.messages({ sinceHours: 72 })).filter((m) => (m.sender + " " + m.conversation).toLowerCase().includes(c.who)), old = await h.loadState();
  const ids = l.map((m) => m.id + m.at);
  await h.saveState(ids);
  const fresh = old ? l.filter((m, i) => !old.includes(ids[i])) : [];
  if (fresh.length) await h.notify(fresh[0].sender + " has messaged", fresh[0].text.slice(0, 200));
  return fresh.length ? "Told you." : "Nothing new.";`,
});
export const needReply = (often = "Every day") => watch({ title: () => "Who needs a reply", fields: [], often, time: "17:00", code: `  const l = await h.messages({ needsReply: true });
  if (l.length) await h.notify(l.length + (l.length === 1 ? " message needs" : " messages need") + " a reply", l.slice(0, 6).map((m) => m.sender).join(", "));
  return l.length ? l.map((m) => m.sender + ": " + m.text.slice(0, 80)).join("\\n") : "Nobody is waiting.";` });
export const waitedTooLong = watch({ title: () => "People who've waited too long", fields: [{ id: "days", label: "After how many days?", type: "number", value: "2" }], often: "Every day", time: "17:00", answers: (v) => {
  const n = Number(need(v, "days", "After how many days?"));
  if (!(n >= 1 && n <= 30)) throw new JobInputError("Enter a number of days from 1 to 30.");
  return { days: n };
}, code: `  const l = (await h.messages({ needsReply: true })).filter((m) => Date.now() - Date.parse(m.at) >= c.days * 86400000);
  if (l.length) await h.notify("Still waiting for a reply", l.slice(0, 6).map((m) => m.sender).join(", "));
  return l.length ? "Waiting: " + l.map((m) => m.sender).join(", ") : "Nobody has waited that long.";` });

/** Events from now, `days` ahead. Whole days are counted in the phone's own time. */
const EVENTS = `  const start = new Date(), end = new Date(start); end.setHours(0, 0, 0, 0); end.setDate(end.getDate() + c.days + 1);
  if (c.skipToday) { start.setHours(0, 0, 0, 0); start.setDate(start.getDate() + 1); }
  const r = await h.calendarEvents(start.toISOString(), end.toISOString());
  const nice = async (e) => { const p = await h.localParts(e.allDay ? e.start + "T12:00:00" : e.start); return ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"][p.wd] + (e.allDay ? "" : " " + p.hm) + " " + e.title; };
  const keep = (r.events || []).filter((e) => !c.words || c.words.some((w) => e.title.toLowerCase().includes(w))).sort((a, b) => a.start.localeCompare(b.start));
`;
const eventsJob = (title: string, often: string, time: string, days: number, o: { words?: string[]; label?: string; skipToday?: boolean; quiet?: boolean } = {}) => watch({
  title: (v) => (o.label ? `${title}: ${need(v, "words", o.label)}` : title), fields: o.label ? [{ id: "words", label: o.label, value: o.words?.join(", ") }] : [], often, time,
  answers: (v) => ({ days, title, skipToday: !!o.skipToday, ...(o.label ? { words: need(v, "words", o.label).toLowerCase().split(",").map((x) => x.trim()).filter(Boolean) } : o.words ? { words: o.words } : {}), quiet: o.quiet !== false }),
  code: `${EVENTS}  const l = [];
  for (const e of keep.slice(0, 25)) l.push(await nice(e));
  if (l.length || !c.quiet) await h.notify(c.title, l.length ? l.slice(0, 8).join("; ") : "Nothing on your calendar.");
  return l.length ? l.join("\\n") : "Nothing on the calendar.";`,
});
export const tomorrowNight = (title = "Tomorrow") => eventsJob(title, "Every day", "19:30", 1, { skipToday: true, quiet: false });
export const weekAhead = eventsJob("The week ahead", "Every Sunday", "17:00", 7, { skipToday: true, quiet: false });
export const duties = eventsJob("Duty today", "Weekdays", "07:15", 0, { label: "Words that mean a duty, with commas between", words: ["duty", "supervision"] });
export const oneKind = eventsJob("Today", "Every day", "07:00", 0, { label: "A word in the event's name" });
export const birthdayList = eventsJob("Birthdays this month", "First of each month", "08:00", 30, { words: ["birthday", "b'day"] });
export const eventAdded = watch({ title: (v) => `New event: ${need(v, "words", "A word in the event's name")}`, fields: [{ id: "words", label: "A word in the event's name" }], often: "Every 3 hours", answers: (v) => ({ days: 30, words: [need(v, "words", "A word in the event's name").toLowerCase()] }), code: `${EVENTS}  const ids = keep.map((e) => e.start.slice(0, 16) + e.title.slice(0, 20)).slice(0, 80), old = await h.loadState();
  await h.saveState(ids);
  const fresh = old ? keep.filter((e, i) => i < 80 && !old.includes(ids[i])) : [];
  if (fresh.length) await h.notify("New on your calendar", await nice(fresh[0]));
  return fresh.length ? "Told you about " + fresh.length + "." : "Nothing new.";` });
export const clashWeek = watch({ title: () => "Clashes in the week ahead", fields: [], often: "Every Friday", time: "15:30", answers: () => ({ days: 9, skipToday: true }), code: `${EVENTS}  const t = keep.filter((e) => !e.allDay), out = [];
  for (let i = 0; i < t.length; i++) for (let j = i + 1; j < t.length; j++) if (Date.parse(t[j].start) < Date.parse(t[i].end) && Date.parse(t[i].start) < Date.parse(t[j].end) && t[i].title !== t[j].title) out.push((await nice(t[i])) + " and " + t[j].title);
  if (out.length) await h.notify("Calendar clash coming up", out.slice(0, 4).join("; "));
  return out.length ? out.join("\\n") : "No clashes.";` });
export const overdueSunday = watch({ title: () => "Overdue tasks", fields: [], often: "Every Sunday", time: "16:00", code: `  const l = (await h.tasks()).filter((t) => t.due && Date.parse(t.due) < Date.now() && t.group !== "suggested");
  if (l.length) await h.notify(l.length + (l.length === 1 ? " overdue task" : " overdue tasks"), l.slice(0, 6).map((t) => t.title).join("; "));
  return l.length ? l.map((t) => t.title).join("\\n") : "Nothing is overdue.";` });
const BILLS = `(await h.bills(c.days)).bills.map((b) => b.title + " $" + (b.amountCents / 100).toFixed(2) + " due " + b.dueDate.slice(8) + "/" + b.dueDate.slice(5, 7))`;
export const billsMonday = watch({ title: () => "Bills due this week", fields: [], often: "Every Monday", time: "07:00", answers: () => ({ days: 7 }), code: `  const l = ${BILLS};
  await h.notify("Bills due this week", l.length ? l.slice(0, 8).join("; ") : "Nothing is due.");
  return l.length ? l.join("\\n") : "Nothing is due.";` });
export const daySummary = watch({ title: () => "Bills, to-dos and weather", fields: [], often: "Every day", time: "07:00", answers: () => ({ days: 7 }), code: `  const parts = [];
  try { const f = await h.forecast("today"); parts.push(Math.round(f.min) + " to " + Math.round(f.max) + "°C, " + f.summary); } catch { parts.push("The weather couldn't be checked"); }
  const today = (await h.localParts()).ymd, due = (await h.tasks()).filter((t) => t.due && t.due.slice(0, 10) <= today && t.group !== "suggested");
  parts.push(due.length ? "To do: " + due.slice(0, 4).map((t) => t.title).join(", ") : "No tasks are due");
  const b = ${BILLS};
  parts.push(b.length ? "Bills: " + b.slice(0, 4).join(", ") : "No bills in the next 7 days");
  await h.notify("Your day", parts.join(". ") + ".");
  return parts.join(".\\n") + ".";` });

const weather = (title: string, time: string, day: "today" | "tomorrow", fields: Field[], limits: (v: Values) => { rain?: number; hot?: number; cold?: number }) => watch({
  title: () => title, fields: [...fields, { id: "place", label: "Where? (leave empty for home)", optional: true }], often: "Every day", time,
  answers: (v) => {
    const place = (v.place ?? "").trim();
    if (place && !/^[a-z][a-z' -]{1,39}$/i.test(place)) throw new JobInputError("Type just the suburb or town's name.");
    return { ...limits(v), day, title, ...(place ? { place } : {}) };
  },
  code: `  const f = await h.forecast(c.day, c.place), why = [];
  if (c.rain !== undefined && f.rainChance !== null && f.rainChance >= c.rain) why.push(Math.round(f.rainChance) + "% chance of rain");
  if (c.hot !== undefined && f.max >= c.hot) why.push("up to " + Math.round(f.max) + "°C");
  if (c.cold !== undefined && f.min <= c.cold) why.push("down to " + Math.round(f.min) + "°C");
  const facts = f.place + " " + c.day + ": " + Math.round(f.min) + " to " + Math.round(f.max) + "°C, " + f.summary + ".";
  if (why.length || c.always) await h.notify(c.title, why.length ? why.join(" and ") + ". " + facts : facts);
  return facts;`,
});
const deg = (v: Values, id: string, label: string, min: number, max: number) => { const n = Number(need(v, id, label)); if (!(n >= min && n <= max)) throw new JobInputError(`"${label}" must be from ${min} to ${max}.`); return n; };
const hot: Field = { id: "hot", label: "Hot means at least (°C)", type: "number", value: "35" }, cold: Field = { id: "cold", label: "Cold means at most (°C)", type: "number", value: "2" }, rain: Field = { id: "rain", label: "Rain chance of at least (%)", type: "number", value: "60" };
export const weatherLimit = weather("Rain or heat today", "06:45", "today", [rain, hot], (v) => ({ rain: deg(v, "rain", rain.label, 1, 100), hot: deg(v, "hot", hot.label, 15, 50) }));
export const hotTomorrow = weather("Very hot tomorrow", "18:30", "tomorrow", [hot], (v) => ({ hot: deg(v, "hot", hot.label, 15, 50) }));
export const frostTomorrow = weather("Frosty morning tomorrow", "18:30", "tomorrow", [cold], (v) => ({ cold: deg(v, "cold", cold.label, -15, 10) }));
export const weatherTomorrow = weather("Tomorrow's weather", "19:00", "tomorrow", [], () => ({ always: true }) as object);
