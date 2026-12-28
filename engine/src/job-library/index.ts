import { mainBot } from "../bots.ts";
import { changeScript, createRoutine } from "../routines.ts";
import { describeSchedule, nextOccurrence, type Schedule } from "../schedule.ts";
import { localParts } from "../time.ts";
import { GROUPS } from "./groups.ts";
import { REPEATS } from "./make.ts";
import { JobInputError, need } from "./read.ts";
import type { Field, How, Marks, Values } from "./types.ts";

/** The job library: what the "Things to ask" screen lists, and what happens when a job is picked. No AI is used here. */
export interface Job { id: string; title: string; group: string; how: How; marks: Marks }
const slug = (s: string) => s.toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
export const JOBS: Job[] = GROUPS.flatMap((g) => g.jobs.map(([title, how, marks]) => ({ id: `${slug(g.name)}/${slug(title)}`, title, group: g.name, how, marks: marks ?? "" })));
const byId = new Map(JOBS.map((j) => [j.id, j]));
const fieldsOf = (h: How): Field[] => ("fields" in h && h.fields) || [];
/** Answered by plain code from start to finish. A screen that "open" goes to may use AI (reply drafts do), so it doesn't count. */
const noAi = (h: How) => h.kind !== "ask" && h.kind !== "open";

/** What the screen shows (never the code itself). */
export const library = () => GROUPS.map((g) => ({
  name: g.name,
  jobs: JOBS.filter((j) => j.group === g.name).map((j) => ({
    id: j.id, title: j.title, kind: j.how.kind, marks: j.marks, noAi: noAi(j.how), fields: fieldsOf(j.how),
    ...(j.how.kind === "open" ? { link: j.how.link, note: j.how.note } : {}),
    ...(j.how.kind === "do" ? { button: j.how.button } : {}),
    ...(j.how.kind === "ask" && j.how.attach ? { attach: true } : {}),
  })),
}));

export type Result = { text: string } | { chat: string } | { link: string; note: string };

/** The message Main gets. The person reads it in the message box before sending it. */
export function message(job: Job, v: Values): string {
  const h = job.how;
  if (h.kind === "say") return h.text;
  if (h.kind !== "ask") throw new Error("This job isn't a message.");
  const parts = [`${h.text ?? job.title}${/[.?!…]$/.test(h.text ?? job.title) ? "" : "."}`];
  for (const f of fieldsOf(h)) if (v[f.id]?.trim()) parts.push(fieldsOf(h).length > 1 ? `${f.label}: ${v[f.id].trim()}` : v[f.id].trim());
  if (h.attach) parts.push("The picture is attached.");
  if (job.marks.includes("A")) parts.push("Show me exactly what you'll send or change, and wait for my OK first.");
  return parts.join("\n\n");
}

const REMINDER = `async ({ notify }) => { await notify(null, "Your reminder from DanDroid."); return "Reminder shown."; }`;

/** The schedule a reminder's answers mean. */
export function reminderSchedule(v: Values, now: Date): Schedule {
  const time = need(v, "time", "At what time?"), today = localParts(now).ymd, date = v.date?.trim() || today;
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(time)) throw new JobInputError("Choose a time.");
  const start = new Date(`${date}T${time}:00`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isFinite(+start) || localParts(start).ymd !== date) throw new JobInputError("Choose a date.");
  if (date < today) throw new JobInputError("That date has passed. Choose today or later.");
  const from = (everyDays: number, days?: number[]): Schedule => ({ kind: "custom", custom: { mode: "recurring", everyDays, times: [time], startDate: date, ...(days ? { days } : {}) } });
  switch (v.repeat ?? "Once") {
    case "Once":
      if (+start <= +now) throw new JobInputError("That time has passed. Choose a later one.");
      return { kind: "custom", custom: { mode: "dates", dates: [`${date}T${time}`] } };
    case "Every day": return date === today ? { kind: "daily", time } : from(1);
    case "Weekdays": return date === today ? { kind: "weekly", days: [1, 2, 3, 4, 5], time } : from(1, [1, 2, 3, 4, 5]);
    case "Every week": return date === today ? { kind: "weekly", days: [start.getDay()], time } : from(7);
    case "Every second week": return from(14);
    case "First of each month": {
      const dates: string[] = [];
      for (let i = 0; dates.length < 12; i++) { const d = new Date(start.getFullYear(), start.getMonth() + i, 1, start.getHours(), start.getMinutes()); if (+d > +now && localParts(d).ymd >= date) dates.push(`${localParts(d).ymd}T${time}`); }
      return { kind: "custom", custom: { mode: "dates", dates } };
    }
    default: throw new JobInputError(`Choose how often: ${REPEATS.join(", ")}.`);
  }
}

function setReminder(v: Values, now: Date): string {
  const text = need(v, "text", "Remind me to…").replace(/\s+/g, " ").slice(0, 140), schedule = reminderSchedule(v, now);
  const bot = mainBot();
  if (!bot) throw new JobInputError("Make a bot first, so the reminder has an owner.");
  const next = nextOccurrence(schedule, now);
  if (!next) throw new JobInputError("That reminder would never go off. Choose a later time.");
  const made = createRoutine({ botId: bot.id, title: text, prompt: `Remind the person with notify_user: "${text}". Do nothing else.`, schedule });
  changeScript(made.id, (r) => { r.script = REMINDER; r.mode = "script"; });
  const when = v.repeat === "First of each month" ? `The first of each month at ${v.time}, for the next 12 months` : describeSchedule(schedule);
  return `Reminder set: ${text}\n${when}.\nIt runs without AI. Change or delete it in Routines & alerts.`;
}

export async function runJob(id: string, input: unknown, now = new Date()): Promise<Result> {
  const job = byId.get(id);
  if (!job) throw new JobInputError("That job isn't in the library any more.");
  const given = input && typeof input === "object" ? (input as Record<string, unknown>) : {}, v: Values = {};
  for (const f of fieldsOf(job.how)) {
    const s = String(given[f.id] ?? "").slice(0, 60_000);
    if (f.type === "choice" && s && !f.choices?.includes(s)) throw new JobInputError(`Choose one of the options for "${f.label}".`);
    v[f.id] = s;
  }
  const h = job.how;
  switch (h.kind) {
    case "sum": return { text: h.run(v, now) };
    case "do":
    case "look":
      try { return { text: await h.run(v, now) }; } catch (e) {
        // The phone's own words for "no internet" mean nothing to a person.
        if (/^(fetch failed|The operation was aborted)/.test((e as Error).message ?? "")) throw new Error("I couldn't connect. Check the internet and try again.");
        throw e;
      }
    case "remind": return { text: setReminder(v, now) };
    case "open": return { link: h.link, note: h.note };
    case "say": return { chat: h.text };
    case "ask":
      for (const f of fieldsOf(h)) if (!f.optional) need(v, f.id, f.label);
      return { chat: message(job, v) };
  }
}
