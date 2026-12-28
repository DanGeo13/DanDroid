import { config } from "../config.ts";
import { describeCode, forecastDays, type DayForecast } from "../forecast.ts";
import { readCalendars } from "../intelligence/calendar.ts";
import { overview } from "../payday.ts";
import { getRoutine, listRoutines, listRuns, type Run } from "../routines.ts";
import { localParts } from "../time.ts";
import { groups, type Todo } from "../todos.ts";
import { dollars, JobInputError, need } from "./read.ts";
import type { Field, How, Values } from "./types.ts";

/** Jobs that read what DanDroid already has. They change nothing and use no AI. */
const look = (run: Extract<How, { kind: "look" }>["run"], fields?: Field[]): How => ({ kind: "look", run, ...(fields ? { fields } : {}) });
const DAY = 86_400_000;
const WD = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const MON = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
/** Midnight, `n` days from the day of `d` (right across daylight saving). */
const midnight = (d: Date, n = 0) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n);
/** "2026-12-05" as local midnight. */
const local = (ymd: string) => new Date(`${ymd.slice(0, 10)}T00:00:00`);
const dayName = (d: Date) => `${WD[d.getDay()]} ${d.getDate()} ${MON[d.getMonth()]}`;
const hm = (d: Date) => `${d.getHours() % 12 || 12}:${String(d.getMinutes()).padStart(2, "0")} ${d.getHours() < 12 ? "am" : "pm"}`;
const bullets = (l: string[], max = 25) => l.slice(0, max).map((x) => `- ${x}`).join("\n") + (l.length > max ? `\n… and ${l.length - max} more` : "");
const count = (n: number, w: string) => `${n} ${w}${n === 1 ? "" : "s"}`;

// ---------------- Calendar ----------------

interface Ev { title: string; name: string; start: Date; end: Date; allDay: boolean; location: string }
type Read = { events: Ev[]; note: string };
/** Events from day `from` up to (not including) day `to`, the same event on two calendars counted once unless `all`. */
async function events(now: Date, from: number, to: number, all = false): Promise<Read> {
  const a = midnight(now, from), b = midnight(now, to);
  const r = await readCalendars(a, b, 250);
  if (!r.calendarsRead) throw new JobInputError("No calendar could be read. Check Google Calendar in Apps and skills.");
  const seen = new Set<string>();
  const list = r.events.map((e): Ev => ({ title: e.title, name: e.name, allDay: e.allDay, location: e.location, start: e.allDay ? local(e.start) : new Date(e.start), end: e.allDay ? local(e.end) : new Date(e.end) }))
    .filter((e) => +e.start < +b && (+e.end > +a || +e.start >= +a))
    .filter((e) => { const k = `${e.title.toLowerCase().trim()}|${+e.start}|${+e.end}`; return all || !seen.has(k) ? (seen.add(k), true) : false; })
    .sort((x, y) => +x.start - +y.start);
  return { events: list, note: r.partial ? "\n(Some calendars or events couldn't be read, so this may be incomplete.)" : "" };
}
const timed = (l: Ev[]) => l.filter((e) => !e.allDay);
const line = (e: Ev, withDay = true) => `${withDay ? `${dayName(e.start)}, ` : ""}${e.allDay ? "all day" : `${hm(e.start)} to ${hm(e.end)}`}: ${e.title}${e.location ? ` (${e.location.split(/[,\n]/)[0]})` : ""}`;
const cal = (from: number, to: number, f: (l: Ev[], now: Date, v: Values) => string, all = false, fields?: Field[]) =>
  look(async (v, now) => { const r = await events(now, from, to, all); return f(r.events, now, v) + r.note; }, fields);
const listed = (l: Ev[], none: string, withDay = true) => (l.length ? bullets(l.map((e) => line(e, withDay))) : none);
/** Days left in this week, up to Sunday. */
const toSunday = (now: Date) => ((7 - now.getDay()) % 7) + 1;
const thisWeek = (f: (l: Ev[], now: Date) => string, all = false) => look(async (_v, now) => { const r = await events(now, 0, toSunday(now), all); return f(r.events, now) + r.note; });

/** Free stretches between `open` and `close` o'clock on one day, at least `min` minutes long. */
export function freeSlots(list: { start: Date; end: Date; allDay: boolean }[], day: Date, open: number, close: number, min: number, from = 0): [Date, Date][] {
  const at = (h: number) => +new Date(day.getFullYear(), day.getMonth(), day.getDate(), h);
  const out: [Date, Date][] = [], end = at(close);
  let cur = Math.max(at(open), from);
  for (const e of list.filter((x) => !x.allDay).sort((a, b) => +a.start - +b.start)) {
    if (+e.end <= cur) continue;
    if (+e.start >= end) break;
    if (+e.start - cur >= min * 60_000) out.push([new Date(cur), e.start]);
    cur = Math.max(cur, +e.end);
  }
  if (end - cur >= min * 60_000) out.push([new Date(cur), new Date(end)]);
  return out;
}
const minutes = (ms: number) => { const m = Math.round(ms / 60_000), h = Math.floor(m / 60); return [h ? count(h, "hour") : "", m % 60 || !h ? count(m % 60, "minute") : ""].filter(Boolean).join(" "); };
const overlaps = (l: Ev[]) => { const t = timed(l), out: string[] = []; t.forEach((a, i) => t.slice(i + 1).forEach((b) => { if (+b.start < +a.end && +a.start < +b.end) out.push(`${dayName(a.start)}: ${a.title} (${hm(a.start)}) and ${b.title} (${hm(b.start)})`); })); return out; };
const ALLDAY = "\nAll-day events aren't counted as busy.";
const word: Field = { id: "word", label: "A word in the event's name" };
const has = (e: Ev, w: string) => `${e.title} ${e.location}`.toLowerCase().includes(w.toLowerCase());

export const firstEvent = cal(0, 1, (l) => (timed(l)[0] ? `Your first event today is ${timed(l)[0].title} at ${hm(timed(l)[0].start)}.` : "You have no timed events today."));
export const lastEvent = cal(0, 1, (l) => { const e = timed(l).sort((a, b) => +b.end - +a.end)[0]; return e ? `Your last event today is ${e.title}, from ${hm(e.start)} to ${hm(e.end)}.` : "You have no timed events today."; });
export const longestGap = cal(0, 1, (l, now) => { const s = freeSlots(l, now, 8, 20, 1, +now).sort((a, b) => +b[1] - +b[0] - (+a[1] - +a[0]))[0]; return s ? `Your longest free gap left today is ${minutes(+s[1] - +s[0])}, from ${hm(s[0])} to ${hm(s[1])} (I looked between 8 am and 8 pm).${ALLDAY}` : "There's no free gap left today before 8 pm."; });
export const busier = cal(0, 2, (l, now) => { const t = midnight(now, 1), a = timed(l).filter((e) => +e.start < +t).length, b = timed(l).filter((e) => +e.start >= +t).length; return `Today has ${count(a, "timed event")} and tomorrow has ${b}. ${a === b ? "They're the same." : a > b ? "Today is busier." : "Tomorrow is busier."}`; });
export const placesToday = cal(0, 1, (l) => { const p = l.filter((e) => e.location); return p.length ? bullets(p.map((e) => `${e.allDay ? "All day" : hm(e.start)}: ${e.location} (${e.title})`)) : "None of today's events has a location."; });
export const birthdays = (days: number) => cal(0, days, (l) => listed(l.filter((e) => /birthday|b'?day\b/i.test(e.title)), "I found no birthdays on your calendar in that time."));
export const freeDays = cal(0, 90, (l) => listed(l.filter((e) => /public holiday|pupil.free|student.free|staff development day|christmas day|boxing day|new year'?s day|australia day|good friday|easter monday|anzac day|labour day|king'?s birthday/i.test(e.title)), "I found no public holidays or pupil-free days on your calendar in the next 90 days."));
export const earlyStart = cal(1, 2, (l) => { const e = timed(l)[0]; return e && e.start.getHours() < 8 ? `Yes. ${e.title} starts at ${hm(e.start)} tomorrow.` : e ? `No. Tomorrow's first event is ${e.title} at ${hm(e.start)}.` : "No. You have no timed events tomorrow."; });
export const backToBack = cal(0, 1, (l) => { const t = timed(l), out: string[] = []; for (let i = 1; i < t.length; i++) { const gap = +t[i].start - +t[i - 1].end; if (gap < 5 * 60_000 && gap >= 0) out.push(`${t[i - 1].title}, then ${t[i].title} at ${hm(t[i].start)}`); } return out.length ? `No break between:\n${bullets(out)}` : "None of today's events are back to back."; });
export const noTravelTime = cal(0, 1, (l) => { const t = timed(l).filter((e) => e.location), out: string[] = []; for (let i = 1; i < t.length; i++) if (t[i].location !== t[i - 1].location && +t[i].start - +t[i - 1].end < 15 * 60_000) out.push(`${t[i - 1].title} to ${t[i].title} at ${hm(t[i].start)}`); return out.length ? `Different places with less than 15 minutes between them:\n${bullets(out)}` : "Nothing today changes place with less than 15 minutes between."; });
export const noLocation = thisWeek((l) => listed(timed(l).filter((e) => !e.location), "Every timed event this week has a location."));
export const twice = thisWeek((l) => { const m = new Map<string, Ev[]>(); for (const e of l) { const k = `${e.title.toLowerCase().trim()}|${+e.start}`; m.set(k, [...(m.get(k) ?? []), e]); } const d = [...m.values()].filter((x) => new Set(x.map((e) => e.name)).size > 1); return d.length ? bullets(d.map((x) => `${line(x[0])}, on ${[...new Set(x.map((e) => e.name))].join(" and ")}`)) : "No event is on two calendars this week."; }, true);
export const clashes = thisWeek((l) => { const o = overlaps(l); return o.length ? `These overlap this week:\n${bullets(o)}` : "Nothing overlaps for the rest of this week."; });
export const nextWeekClashes = look(async (_v, now) => { const s = toSunday(now), r = await events(now, s, s + 7), o = overlaps(r.events); return (o.length ? `These overlap next week:\n${bullets(o)}` : "Nothing overlaps next week.") + r.note; });
export const countWeek = thisWeek((l) => `You have ${count(timed(l).length, "timed event")} from today to Sunday.`);
export const hoursWeek = thisWeek((l) => { let end = 0, ms = 0; for (const e of timed(l)) { ms += Math.max(0, +e.end - Math.max(+e.start, end)); end = Math.max(end, +e.end); } return `You're booked for ${minutes(ms)} from today to Sunday. Overlapping events are counted once.${ALLDAY}`; });
export const allDayMonth = look(async (_v, now) => { const last = new Date(now.getFullYear(), now.getMonth() + 1, 0).getDate(), r = await events(now, 0, last - now.getDate() + 1); return listed(r.events.filter((e) => e.allDay), "No all-day events for the rest of this month.") + r.note; });
export const afterWork = cal(0, 1, (l) => listed(timed(l).filter((e) => e.end.getHours() >= 17), "Nothing is on after 5 pm today.", false));
export const beforeSchool = cal(1, 2, (l) => listed(timed(l).filter((e) => e.start.getHours() < 9), "Nothing is on before 9 am tomorrow.", false));
export const withWord = cal(0, 180, (l, _n, v) => listed(l.filter((e) => has(e, need(v, "word", word.label))), "I found nothing with that word in the next 6 months."), false, [word]);
export const nextWith = (label: string) => cal(0, 365, (l, _n, v) => { const e = l.find((x) => has(x, need(v, "word", label))); return e ? `Next: ${line(e)}` : "I found nothing with that word in the next year."; }, false, [{ id: "word", label }]);
export const lastWith = cal(-365, 1, (l, now, v) => { const e = l.filter((x) => +x.start <= +now && has(x, need(v, "word", "Who or what?"))).pop(); return e ? `Last: ${line(e)}` : "I found nothing with that word in the last year."; }, false, [{ id: "word", label: "Who or what?" }]);
export const oneCalendar = cal(0, 14, (l, _n, v) => { const w = need(v, "word", "Which calendar?").toLowerCase(), names = [...new Set(l.map((e) => e.name))]; return names.some((n) => n.toLowerCase().includes(w)) ? listed(l.filter((e) => e.name.toLowerCase().includes(w)), "Nothing.") : `Nothing in the next two weeks on a calendar with that name.${names.length ? ` Calendars with events: ${names.join(", ")}.` : ""}`; }, true, [{ id: "word", label: "Which calendar?", value: "Family" }]);
export const freeHour = look(async (_v, now) => {
  const days = toSunday(now), r = await events(now, 0, days), out: string[] = [];
  for (let i = 0; i < days; i++) { const s = freeSlots(r.events, midnight(now, i), 9, 18, 60, +now)[0]; if (s) out.push(`${dayName(s[0])}: ${hm(s[0])} to ${hm(s[1])}`); }
  return (out.length ? `First free stretch each day, between 9 am and 6 pm:\n${bullets(out)}${ALLDAY}` : "There's no free hour between 9 am and 6 pm for the rest of this week.") + r.note;
});
export const outsideWork = look(async (_v, now) => {
  const r = await events(now, 0, 7), out: string[] = [];
  for (let i = 0; i < 7; i++) { const d = midnight(now, i), wk = d.getDay() === 0 || d.getDay() === 6, s = freeSlots(r.events, d, wk ? 9 : 17, 21, 60, +now)[0]; if (s) out.push(`${dayName(d)}: ${hm(s[0])} to ${hm(s[1])}`); }
  return (out.length ? `Free for at least an hour, after 5 pm on weekdays or from 9 am at weekends:\n${bullets(out)}${ALLDAY}` : "I found no free hour outside work in the next 7 days.") + r.note;
});
export const freeEvening = look(async (_v, now) => {
  const r = await events(now, 0, 30), out: string[] = [];
  for (let i = 0; i < 30; i++) { const d = midnight(now, i), s = freeSlots(r.events, d, 17, 22, 300, +now)[0]; if (s) out.push(dayName(d)); }
  return (out.length ? `Nothing is on from 5 pm to 10 pm on:\n${bullets(out, 12)}${ALLDAY}` : "I found no completely free evening in the next 30 days.") + r.note;
});
export const freeWeekend = look(async (_v, now) => {
  const r = await events(now, 0, 84), out: string[] = [];
  for (let i = 0; i < 83; i++) { const d = midnight(now, i); if (d.getDay() !== 6) continue; const end = midnight(now, i + 2); if (!r.events.some((e) => +e.start < +end && +e.end > +d)) out.push(`${dayName(d)} and Sunday`); }
  return (out.length ? `Nothing at all is on your calendar for:\n${bullets(out, 8)}` : "Every weekend in the next 12 weeks has something on it.") + r.note;
});
const WHEN: Field[] = [{ id: "date", label: "Which day?", type: "date" }, { id: "time", label: "What time?", type: "time" }, { id: "minutes", label: "For how many minutes?", type: "number", value: "60" }];
export const amIFree = look(async (v, now) => {
  const from = new Date(`${need(v, "date", "Which day?")}T${need(v, "time", "What time?")}:00`), len = Number(v.minutes);
  if (!Number.isFinite(+from)) throw new JobInputError("Choose a day and a time.");
  if (!(len >= 1 && len <= 1440)) throw new JobInputError("Enter between 1 and 1440 minutes.");
  const n = Math.round((+midnight(from) - +midnight(now)) / DAY), r = await events(now, n - 1, n + 2), to = +from + len * 60_000;
  const hit = r.events.filter((e) => +e.start < to && +e.end > +from), busy = timed(hit), whole = hit.filter((e) => e.allDay);
  return `${busy.length ? `You're not free. That time overlaps:\n${bullets(busy.map((e) => line(e, false)))}` : "You're free then."}${whole.length ? `\nAll day: ${whole.map((e) => e.title).join(", ")}.` : ""}${r.note}`;
}, WHEN);

// ---------------- Tasks ----------------

const open = () => { const g = groups(); return [...g.important, ...g.canWait] as Todo[]; };
const due = (t: Todo) => (t.due ? new Date(t.due) : null);
const task = (t: Todo) => `${t.title}${t.due ? ` (due ${dayName(new Date(t.due))})` : ""}`;
const tasks = (f: (l: Todo[], now: Date) => Todo[], none: string) => look((_v, now) => { const l = f(open(), now); return l.length ? bullets(l.map(task)) : none; });
const dueBy = (from: number, to: number) => (l: Todo[], now: Date) => l.filter((t) => { const d = due(t); return d && +d >= +midnight(now, from) && +d < +midnight(now, to); }).sort((a, b) => a.due!.localeCompare(b.due!));
export const overdue = tasks((l, now) => l.filter((t) => due(t) && +due(t)! < +midnight(now)), "Nothing is overdue.");
export const dueToday = tasks(dueBy(0, 1), "Nothing is due today.");
export const dueWeek = tasks(dueBy(0, 7), "Nothing is due in the next 7 days.");
export const oldestTask = look((_v, now) => { const t = open().sort((a, b) => a.createdAt.localeCompare(b.createdAt))[0]; return t ? `${t.title}, which has waited ${count(Math.floor((+now - Date.parse(t.createdAt)) / DAY), "day")}.` : "Your Tasks list is empty."; });
export const phoneTasks = tasks((l) => l.filter((t) => /\b(call|phone|ring)\b/i.test(t.title)), "No task's name mentions a call.");
export const canWait = look(() => { const l = groups().canWait; return l.length ? bullets(l.map(task)) : "Nothing. Every open task is important or due soon."; });
export const topThree = look(() => { const l = open().sort((a, b) => (a.due ?? "9999").localeCompare(b.due ?? "9999") || Number(b.important) - Number(a.important) || a.createdAt.localeCompare(b.createdAt)).slice(0, 3); return l.length ? `By due date, then importance, then age:\n${l.map((t, i) => `${i + 1}. ${task(t)}`).join("\n")}` : "Your Tasks list is empty."; });
export const doneToday = look(() => { const l = groups().doneToday; return l.length ? bullets(l.map((t) => t.title)) : "Nothing is ticked off yet today."; });
export const sameTasks = look(() => {
  const words = (t: Todo) => new Set(t.title.toLowerCase().match(/[a-z0-9]{3,}/g)?.filter((w) => !/^(the|and|for|with|get|to)$/.test(w)) ?? []), l = open(), out: string[] = [];
  l.forEach((a, i) => l.slice(i + 1).forEach((b) => { const A = words(a), B = words(b), both = [...A].filter((w) => B.has(w)).length; if (both && both / Math.min(A.size, B.size) >= 0.75) out.push(`${a.title} / ${b.title}`); }));
  return out.length ? `These look alike:\n${bullets(out)}` : "No two tasks look the same.";
});

// ---------------- Money (Payday; amounts are whole cents) ----------------

const nice = (ymd: string) => dayName(local(ymd));
const NO_PAY = "Your pay isn't set up yet. Open Tracker to add it.", NO_BILLS = "No bills are saved in Tracker yet.";
const bills = () => overview().expenses.filter((e) => e.nextDueDate).sort((a, b) => a.nextDueDate!.localeCompare(b.nextDueDate!));
const bill = (e: ReturnType<typeof bills>[number]) => `${e.title}: ${dollars(e.amountCents)}, due ${nice(e.nextDueDate!)}`;
export const nextPay = look(() => { const o = overview(); return o.pay && o.nextPayDate ? `Your next payday is ${nice(o.nextPayDate)} (${dollars(o.pay.amountCents)}).` : NO_PAY; });
export const nextBill = look((_v, now) => { const l = bills(), t = localParts(now).ymd; return l.length ? bill(l.find((e) => e.nextDueDate! >= t) ?? l[0]) : NO_BILLS; });
export const twoWeeksBills = look((_v, now) => { const all = bills(), a = localParts(now).ymd, b = localParts(midnight(now, 14)).ymd, l = all.filter((e) => e.nextDueDate! >= a && e.nextDueDate! <= b); return !all.length ? NO_BILLS : l.length ? `${dollars(l.reduce((s, e) => s + e.amountCents, 0))} in total:\n${bullets(l.map(bill))}\n(The next unpaid due date of each bill. A weekly bill may come up twice.)` : "No bills are due in the next two weeks."; });
export const overdueBills = look((_v, now) => { const all = bills(), l = all.filter((e) => e.nextDueDate! < localParts(now).ymd); return !all.length ? NO_BILLS : l.length ? `Past the due date and not marked paid:\n${bullets(l.map(bill))}` : "No bills are overdue."; });
const goals = (f: (g: ReturnType<typeof overview>["goals"][number]) => string) => look(() => { const o = overview(); return o.goals.length ? bullets(o.goals.map(f)) : "No savings goals are saved in Tracker yet."; });
export const goalLeft = goals((g) => `${g.title}: ${dollars(g.remainingCents)} to go (${dollars(g.savedCents)} of ${dollars(g.targetCents)})`);
export const goalPaydays = goals((g) => `${g.title}: ${overview().pay ? `${count(g.paydays, "payday")} before ${nice(g.dueDate)}` : `due ${nice(g.dueDate)}. ${NO_PAY}`}${g.perPayCents ? `, ${dollars(g.perPayCents)} each` : ""}`);

// ---------------- Weather (Open-Meteo) ----------------

const place: Field = { id: "place", label: "Where? (leave empty for home)", optional: true };
const day = (d: DayForecast, now: Date) => (d.date === localParts(now).ymd ? "today" : d.date === localParts(midnight(now, 1)).ymd ? "tomorrow" : nice(d.date));
const cap = (s: string) => s[0].toUpperCase() + s.slice(1);
const wet = (d: DayForecast) => (d.rainChance ?? 0) >= 40 || (d.rainMm ?? 0) >= 2;
const facts = (d: DayForecast) => [`${Math.round(d.min)} to ${Math.round(d.max)}°C`, d.code === null ? "" : describeCode(d.code), d.rainChance === null ? "" : `${Math.round(d.rainChance)}% chance of rain`, d.windKmh === null ? "" : `wind up to ${Math.round(d.windKmh)} km/h`, d.uv === null ? "" : `UV ${Math.round(d.uv)}`].filter(Boolean).join(", ");
const CREDIT = "\n(Forecast by Open-Meteo.)";
const pickDay: Field = { id: "day", label: "Which day?", type: "choice", choices: ["Today", "Tomorrow", ...WD], value: "Today" };
async function sky(v: Values, now: Date) {
  const f = await forecastDays(v.place);
  const t = localParts(now).ymd;
  const days = f.days.filter((d) => d.date >= t);
  if (!days.length) throw new Error("The forecast has no days left in it.");
  return { place: f.place, days };
}
const oneDay = (f: (d: DayForecast) => string) => look(async (v, now) => {
  const { place: p, days } = await sky(v, now), want = (v.day ?? "Today").toLowerCase();
  const d = want === "today" ? days.find((x) => day(x, now) === "today") : want === "tomorrow" ? days.find((x) => day(x, now) === "tomorrow") : days.find((x) => WD[local(x.date).getDay()].toLowerCase() === want);
  if (!d) throw new JobInputError("There's no forecast for that day yet.");
  return `${f(d)}\n${cap(day(d, now))} in ${p}: ${facts(d)}.${CREDIT}`;
}, [pickDay, place]);
export const umbrella = oneDay((d) => (wet(d) ? "Yes, take an umbrella." : "You probably won't need an umbrella."));
export const jacket = oneDay((d) => (d.min < 12 || d.max < 18 ? "Yes, take a jacket." : d.min < 16 ? "Take a light layer for the cooler part of the day." : "You probably won't need a jacket."));
export const washing = oneDay((d) => (wet(d) ? "Not a good drying day, because rain is likely." : d.max >= 18 ? "Yes, it looks good for drying." : "It should stay dry, but drying may be slow in the cool."));
export const mowing = oneDay((d) => (wet(d) ? "Not ideal, because rain is likely." : d.max >= 33 ? "It should be dry but very hot, so mow early." : "Yes, it looks fine for mowing."));
export const beach = oneDay((d) => (wet(d) || (d.windKmh ?? 0) >= 35 ? "Not the best beach day, because of rain or wind." : d.max >= 24 ? "Yes, it looks like beach weather. Check the surf and flags when you get there." : "It should be dry, but cool for the beach."));
export const sport = oneDay((d) => ((d.rainMm ?? 0) >= 10 || (d.rainChance ?? 0) >= 70 ? "Rain could stop play. Check with the club." : wet(d) ? "There may be some rain. Check with the club." : "Rain is unlikely to stop play."));
export const sunscreen = oneDay((d) => (d.uv === null ? "I have no UV figure for that day." : d.uv >= 3 ? "Yes. Sun protection is advised when the UV is 3 or more." : "The UV stays below 3."));
export const clothes = oneDay((d) => `${d.max >= 28 ? "Light clothes" : d.max >= 20 ? "Light clothes, with a layer for later" : d.max >= 14 ? "Long sleeves and a jumper" : "Warm layers and a coat"}${wet(d) ? ", plus something for the rain" : ""}${(d.uv ?? 0) >= 3 ? ", and a hat" : ""}.`);
const best = (what: string, score: (d: DayForecast) => number, show: (d: DayForecast) => string) => look(async (v, now) => {
  const { place: p, days } = await sky(v, now);
  const d = days.slice(0, 7).sort((a, b) => score(b) - score(a))[0];
  return `${what} in the next 7 days in ${p}: ${day(d, now)} (${show(d)}).${CREDIT}`;
}, [place]);
export const hottest = best("The hottest day", (d) => d.max, (d) => `${Math.round(d.max)}°C`);
export const coldest = best("The coldest night", (d) => -d.min, (d) => `${Math.round(d.min)}°C`);
export const windiest = best("The windiest day", (d) => d.windKmh ?? -1, (d) => `wind up to ${Math.round(d.windKmh ?? 0)} km/h`);
export const driest = best("The driest day", (d) => -(d.rainChance ?? 100) - (d.rainMm ?? 0), facts);
export const walkDay = best("The best day for a walk", (d) => -(d.rainChance ?? 50) - Math.abs(d.max - 22) * 3 - (d.windKmh ?? 20) / 2, facts);
const week = (where: Field) => look(async (v, now) => { const { place: p, days } = await sky(v, now); return `${p}:\n${bullets(days.map((d) => `${cap(day(d, now))}: ${facts(d)}`))}${CREDIT}`; }, [where]);
export const weekHome = week(place);
export const weekAt = week({ id: "place", label: "Which town?" });
export const twoTowns = look(async (v, now) => {
  const [a, b] = await Promise.all([sky({ place: need(v, "a", "First town") }, now), sky({ place: need(v, "b", "Second town") }, now)]);
  return [a, b].map((x) => `${x.place}: ${facts(x.days[0])}`).join("\n") + CREDIT;
}, [{ id: "a", label: "First town" }, { id: "b", label: "Second town" }]);
export const satOrSun = look(async (v, now) => { const { place: p, days } = await sky(v, now), at = (n: number) => days.find((d) => local(d.date).getDay() === n)!; return [6, 0].map((n) => at(n) ? `${WD[n]} in ${p}: ${facts(at(n))}` : "").filter(Boolean).join("\n") + CREDIT; }, [place]);

// ---------------- DanDroid itself ----------------

const today = (r: Run, now: Date) => new Date(r.queuedAt).toDateString() === now.toDateString();
const runLine = (r: Run) => `${getRoutine(r.routineId)?.title ?? "A deleted routine"}, ${hm(new Date(r.queuedAt))}: ${r.status.replace("_", " ")}${r.via === "script" ? " (no AI)" : ""}`;
export const version = look(() => `DanDroid's engine is version ${config.version}.`);
export const ranToday = look((_v, now) => { const l = listRuns(undefined, 1000).filter((r) => today(r, now)); return l.length ? bullets(l.map(runLine)) : "No routines have run today."; });
export const failedLately = look((_v, now) => { const l = listRuns(undefined, 1000).filter((r) => ["failed", "timed_out", "missed"].includes(r.status) && +now - Date.parse(r.queuedAt) < 7 * DAY); return l.length ? `In the last 7 days:\n${bullets(l.map((r) => `${dayName(new Date(r.queuedAt))}, ${runLine(r)}`))}` : "No routine failed or was missed in the last 7 days."; });
export const pausedJobs = look(() => { const l = listRoutines().filter((r) => !r.enabled); return l.length ? bullets(l.map((r) => r.title)) : "No routines are paused."; });
