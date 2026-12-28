import { deterministicRequest, localAnswer } from "../intelligence/routines.ts";
import { localParts } from "../time.ts";

export type Quick =
  | { kind: "clock" }
  | { kind: "weather"; day: string; place?: string; guess?: boolean }
  /** day: today, tomorrow, a weekday, "next <weekday>", a date ("15 december", "the 15th"), "this week", "next week" or "the weekend". */
  | { kind: "calendar"; day: string }
  /** Today's calendar, weather and tasks together. */
  | { kind: "my-day" }
  /** Messages on the Reply Desk that may need a reply. */
  | { kind: "replies" }
  /** Missed calls from the phone's notifications (last 24 hours). */
  | { kind: "missed-calls" }
  /** The bot's routines and how each one runs. */
  | { kind: "routines" }
  /** DanDroid's own "What I did" record for today. */
  | { kind: "what-i-did" }
  /** Today's journeys and leave-by times already checked (uses no traffic checks). */
  | { kind: "journeys" }
  | { kind: "tasks" }
  | { kind: "add-task"; title: string }
  /** A plain-code check that needs no input: weather warnings, upcoming bills, duplicate calendar events today. */
  | { kind: "check"; tool: "weather_warnings" | "upcoming_bills" | "calendar_duplicates_today" }
  /** "Run my <routine>" for a routine that already runs by saved code. */
  | { kind: "routine"; id: string; title: string };

export const DAY = "today|tonight|tomorrow|monday|tuesday|wednesday|thursday|friday|saturday|sunday";
export const WEEKDAYS = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];
export const MONTHS = ["january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december"];
export const MONTH = "jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?";
/** The days a calendar question can name (the whole phrase must be one of these). */
export const CAL_DAY = `(?:today|tonight|tomorrow|(?:this |next )?(?:${WEEKDAYS.join("|")})|(?:the )?\\d{1,2}(?:st|nd|rd|th)?(?: of)?(?: (?:${MONTH}))?|(?:${MONTH}) \\d{1,2}(?:st|nd|rd|th)?|this week|next week|the week|the weekend|this weekend|next weekend|the rest of the week)`;
/** Requests that set something up or need judgement: never a quick answer. */
const setup = /\b(remind|reminder|tell me (?:if|when)|let me know|alert|notify|every|each|whenever|routine|set up|schedule|send|buy)\b/i;
const judgement = /\b(why|should i|compare)\b/i;
const topics = /\b(warnings?|email|text|message|best|cheap|price|shop|website|poem|story)\b/i;
const contact = /(?:^\s*|\b(?:to|and|please)\s+)(?:email|text|message)\b/i;
export const NOT_QUICK = new RegExp([setup, judgement, topics].map(r => r.source).join("|"), "i");
export const NOT_RECIPE = new RegExp([setup, judgement, contact].map(r => r.source).join("|"), "i");

/** Lower case, one space, no end punctuation, no "hey Main," or "please can you" at the start. */
export const tidy = (text: string) => text.toLowerCase().replace(/[’']/g, "'").replace(/\s+/g, " ").trim().replace(/[?.!]+$/, "").replace(/^(?:hey |ok |okay |hi )?(?:main|dandroid)?[, ]*/, "").replace(/^(?:please |can you |could you |tell me )+/, "").trim();


type Kind = Quick["kind"];
type Request<K extends Kind> = Extract<Quick, { kind: K }>;
type Routine = { id: string; title: string };
type Use = (name: string, input: Record<string, unknown>) => Promise<{ text: string; isError: boolean }>;

type Context = {
  use: Use;
  signal: AbortSignal;
  safe(text: string, max: number): string;
  calendarText(day: string, use: Use): Promise<string>;
  runScriptedRoutine(q: Request<"routine">, use: Use, signal: AbortSignal): Promise<string>;
};

export type Intent<K extends Kind> = {
  kind: K;
  phase: "beforeGuard" | "afterGuard" | "savedRoutine";
  match(tidied: string, raw: string, routines?: Routine[]): Request<K> | null;
  run(q: Request<K>, ctx: Context): Promise<string>;
};

type AnyIntent = { [K in Kind]: Intent<K> }[Kind];

const dayOrWeek = (t: string) => /^(?:what(?:'s| is| does) my (?:day|week)(?: look)?(?: like)?|what's on this week|what do i have on this week)$/.test(t);

const registry = [
  {
    kind: "clock", phase: "beforeGuard",
    match(t, _raw) {
      if (/^(?:what(?:'s| is) (?:the )?(?:current )?(?:time|date)(?: now| today)?|what time is it(?: now)?|what day is it(?: today)?|what's today's date)$/.test(t)) return { kind: "clock" };
      return null;
    },
    async run() {
      return `It's ${localAnswer("clock")}.`;
    },
  },
  {
    kind: "add-task", phase: "beforeGuard",
    match(t, _raw) {
      const add = t.match(/^(?:add|put) (.{2,80}?) (?:to|on|onto) (?:my )?(?:tasks?|task list|to-?do(?: list)?|list)$/);
      if (add) return { kind: "add-task", title: add[1].replace(/^(?:a |an |the )/, "").trim() };
      return null;
    },
    async run(q, { use }) {
      const r = await use("task_add", { title: q.title });
      if (r.isError) throw new Error(r.text);
      return r.text;
    },
  },
  {
    kind: "tasks", phase: "beforeGuard",
    match(t, _raw) {
      if (/^(?:show(?: me)?|list|read(?: me)?|what's on|what is on|what are) (?:my )?(?:tasks|task list|to-?dos?|to-?do list)$/.test(t)) return { kind: "tasks" };
      return null;
    },
    async run(_q, { use }) {
      return (await use("task_list", {})).text || "Your Tasks list is empty.";
    },
  },
  {
    kind: "check", phase: "beforeGuard",
    match(t, _raw) {
      const check = deterministicRequest(t);
      if (check === "weather") return { kind: "check", tool: "weather_warnings" };
      if (check === "bills") return { kind: "check", tool: "upcoming_bills" };
      if (check === "duplicates") return { kind: "check", tool: "calendar_duplicates_today" };
      return null;
    },
    async run(q, { use }) {
      const r = await use(q.tool, {});
      if (r.isError || !r.text.trim()) throw new Error(r.text || "The check did not return a result.");
      return r.text;
    },
  },
  {
    kind: "replies", phase: "beforeGuard",
    match(t, _raw) {
      if (/^(?:who(?:'s| is) waiting (?:on|for) me|what needs (?:a |my )?(?:reply|replies|answer)|(?:any|what) (?:messages|emails|texts) (?:do i need to|to|should i) (?:reply|answer|respond)(?: to)?|(?:show|list|check)(?: me)? (?:the |my )?reply desk|any (?:messages|emails|texts) waiting(?: for me| for a reply)?|who do i need to (?:reply|get back) to)$/.test(t)) return { kind: "replies" };
      return null;
    },
    async run(_q, { use, safe }) {
      const r = await use("reply_desk_list", { status: "pending" });
      if (r.isError) throw new Error(r.text);
      const items = JSON.parse(r.text) as { sender?: string; service?: string; subject?: string; preview?: string; text?: string; at?: string }[];
      return items.length
        ? `Waiting for your reply (${items.length}):\n${items.slice(0, 8).map((i) => `- ${i.sender || "Someone"} (${i.service || "message"}): ${safe(i.subject || i.preview || i.text || "", 90)}`).join("\n")}${items.length > 8 ? `\n…and ${items.length - 8} more on the Reply Desk.` : ""}`
        : "Nothing on the Reply Desk is waiting for a reply.";
    },
  },
  {
    kind: "calendar", phase: "afterGuard",
    match(t, _raw) {
      const cal = t.match(new RegExp(`^(?:what's on|what is on|what do i have(?: on)?|what have i got(?: on)?|what's happening|what's planned|anything on|am i (?:free|busy)|show(?: me)? my (?:calendar|day|schedule|week)|my (?:calendar|schedule))(?: for| on)? (${CAL_DAY})$`)) ??
        t.match(new RegExp(`^(?:what's|what is|what does) (?:on )?my (?:calendar|schedule|week|day)(?: look)?(?: like)?(?: for| on)? (${CAL_DAY})$`));
      if (cal) return { kind: "calendar", day: cal[1].replace(/^tonight$/, "today") };
      if (dayOrWeek(t) && /week/.test(t)) return { kind: "calendar", day: "this week" };
      return null;
    },
    async run(q, { use, calendarText }) {
      return await calendarText(q.day, use);
    },
  },
  {
    kind: "my-day", phase: "afterGuard",
    match(t, _raw) {
      if (dayOrWeek(t)) return { kind: "my-day" };
      if (/^(?:how(?:'s| is) my day(?: looking)?|brief me|give me (?:a |my )?(?:quick )?(?:rundown|brief|briefing|summary)(?: for today)?|my day(?: today)?|what's my day like today)$/.test(t)) return { kind: "my-day" };
      return null;
    },
    async run(_q, { use, signal, calendarText }) {
      // Each part is optional: a bot without calendar or weather still gets the rest.
      const parts: string[] = [];
      const tryPart = async (f: () => Promise<string>) => { try { parts.push(await f()); } catch (e) { if (signal.aborted) throw e; } };
      await tryPart(() => calendarText("today", use));
      await tryPart(async () => { const r = await use("weather_forecast", { day: "today" }); if (r.isError) throw new Error(r.text); return r.text; });
      await tryPart(async () => `Tasks:\n${(await use("task_list", {})).text || "Your Tasks list is empty."}`);
      if (!parts.length) throw new Error("No part of today's summary could be read.");
      return parts.join("\n\n");
    },
  },
  {
    kind: "missed-calls", phase: "afterGuard",
    match(t, _raw) {
      if (/^(?:(?:did i|have i) (?:miss|missed|get|had) any (?:phone )?calls(?: today)?|any missed calls(?: today)?|who (?:called|rang)(?: me)?(?: today)?|did anyone (?:call|ring)(?: me)?(?: today)?|show(?: me)? (?:my )?missed calls)$/.test(t)) return { kind: "missed-calls" };
      return null;
    },
    async run(_q, { use, safe }) {
      const r = await use("phone_notifications", { since_hours: 24, limit: 200 });
      if (r.isError) throw new Error(r.text);
      const calls = (JSON.parse(r.text) as { title: string; text: string; postedAt: string }[]).filter((n) => /missed call/i.test(`${n.title} ${n.text}`));
      return calls.length
        ? `Missed calls in the last 24 hours:\n${calls.slice(0, 10).map((c) => `- ${localParts(new Date(c.postedAt)).hm} ${safe((c.text.match(/missed call from\s+(.+)/i)?.[1] ?? c.title.replace(/missed call/i, "")).trim() || "Unknown caller", 60)}`).join("\n")}`
        : "No missed calls in the last 24 hours (that the phone showed DanDroid).";
    },
  },
  {
    kind: "routines", phase: "afterGuard",
    match(t, _raw) {
      if (/^(?:show|list|what are)(?: me)? (?:my |all (?:my )?)?routines$/.test(t)) return { kind: "routines" };
      return null;
    },
    async run(_q, { use }) {
      const r = await use("routine_list", {});
      if (r.isError) throw new Error(r.text);
      const list = JSON.parse(r.text) as { title: string; scheduleText: string; enabled: boolean; mode: string; runLine?: string; nextRunAt: string | null }[];
      const how = (x: (typeof list)[number]) => x.mode === "script" ? "saved code, no AI" : x.runLine?.startsWith("Runs by AI: ") ? `AI (${x.runLine.slice(12)})` : "AI";
      return list.length
        ? `Your routines (${list.length}):\n${list.map((x) => `- ${x.title}: ${x.scheduleText}${x.enabled ? "" : " (paused)"} · ${how(x)}`).join("\n")}`
        : "This bot has no routines yet.";
    },
  },
  {
    kind: "what-i-did", phase: "afterGuard",
    match(t, _raw) {
      if (/^(?:what (?:have you|did you) (?:been )?(?:do|done|doing)(?: today| lately| recently)?|what have you done(?: today)?|show(?: me)? what you(?:'ve)? did(?: today)?|show(?: me)? what you've done(?: today)?)$/.test(t)) return { kind: "what-i-did" };
      return null;
    },
    async run(_q, { use }) {
      const r = await use("what_i_did", { days: 1 });
      if (r.isError) throw new Error(r.text);
      return r.text;
    },
  },
  {
    kind: "journeys", phase: "afterGuard",
    match(t, _raw) {
      if (/^(?:when (?:do|should) i (?:need to )?(?:leave|head off|go)(?: today)?|what(?:'s| are) my (?:trips|journeys)(?: today)?|any (?:trips|journeys) today)$/.test(t)) return { kind: "journeys" };
      return null;
    },
    async run(_q, { use }) {
      const r = await use("journeys_today", {});
      if (r.isError) throw new Error(r.text);
      const list = JSON.parse(r.text) as { title: string; start: string; place: string | null; onMyWay: boolean; leaveBy: string | null }[];
      if (!Array.isArray(list)) throw new Error("Journeys didn't return a list.");
      return list.length
        ? `Today's journeys:\n${list.map((j) => `- ${localParts(new Date(j.start)).hm} ${j.title}${j.place ? ` at ${j.place}` : ""}${j.onMyWay ? " (on your way)" : j.leaveBy ? `: leave by ${localParts(new Date(j.leaveBy)).hm}` : ""}`).join("\n")}${list.some((j) => !j.leaveBy && !j.onMyWay) ? "\n(Ask \"how long to drive there?\" for live traffic.)" : ""}`
        : "No journeys today.";
    },
  },
  {
    kind: "weather", phase: "afterGuard",
    match(t, _raw) {
      if (/\b(weather|forecast|rain|raining|temperature|temp|umbrella|how hot|how cold|sunny|storms?)\b/.test(t)) {
        // Questions only ("what's the weather…", "will it rain…", "weather tomorrow"), not statements about the weather.
        if (t.length > 60 || !/^(?:what|what's|how|will|is|weather|forecast|rain|temperature|do i need|any)/.test(t)) return null;
        const dayWord = t.match(new RegExp(`\\b(${DAY})\\b`))?.[1] ?? "today";
        const place = t.match(new RegExp(`\\b(?:in|at|for|around|near) ([a-z][a-z' -]{1,40}?)(?= (?:${DAY}|this|on|next)\\b|$)`))?.[1]?.trim();
        const day = dayWord === "tonight" ? "today" : dayWord;
        return { kind: "weather", day, ...(place && !new RegExp(`^(?:${DAY}|the|my|me|it|home)$`).test(place) ? { place } : {}) };
      }
      return null;
    },
    async run(q, { use }) {
      const r = await use("weather_forecast", { day: q.day, ...(q.place ? { place: q.place } : {}) });
      // "Which suburb?" and similar are answers too: plain and quick. Only a broken service goes to the AI, and so does
      // a guessed place that isn't one ("what about Parramatta?" is; "what about Jordan's?" may not be).
      if (r.isError && (q.guess || !/suburb|couldn't find|no forecast|day must/i.test(r.text))) throw new Error(r.text);
      return r.text.replace(/^ERROR:\s*/, "");
    },
  },
  {
    kind: "routine", phase: "savedRoutine",
    match(t, _raw, routines: Routine[] = []) {
      const m = t.match(/^(?:run|start|do) (?:my |the )?(.{3,60}?)(?: routine)?(?: now| again)?$/);
      if (!m) return null;
      const name = (s: string) => s.toLowerCase().replace(/[’']/g, "'").replace(/[^a-z0-9' ]+/g, " ").replace(/\s+/g, " ").trim();
      const want = name(m[1]);
      const hits = routines.filter((r) => name(r.title) === want || name(r.title).replace(/ routine$/, "") === want);
      return hits.length === 1 ? { kind: "routine", id: hits[0].id, title: hits[0].title } : null;
    },
    async run(q, { use, signal, runScriptedRoutine }) {
      return await runScriptedRoutine(q, use, signal);
    },
  },
] satisfies AnyIntent[];

type AssertNever<T extends never> = T;
type MissingIntent = AssertNever<Exclude<Kind, (typeof registry)[number]["kind"]>>;

export function runIntent(q: Quick, ctx: Context): Promise<string> {
  const intent: Intent<Kind> | undefined = registry.find(entry => entry.kind === q.kind);
  if (!intent) throw new Error("No plain-code answer for this.");
  return intent.run(q, ctx);
}

export function quickRequest(text: string): Quick | null {
  const t = tidy(text);
  if (!t || t.length > 90) return null;

  for (const intent of registry) {
    if (intent.phase === "savedRoutine") continue;
    if (intent.phase === "afterGuard" && NOT_QUICK.test(t)) return null;
    const q = intent.match(t, text);
    if (q) return q;
  }
  return null;
}

/**
 * "Run my <routine>" / "run <routine> now" / "do the <routine>", naming one of the bot's routines exactly. The caller
 * passes only routines that already run by saved code, so the run needs no AI.
 */
export function routineRequest(text: string, routines: { id: string; title: string }[]): Quick | null {
  const t = tidy(text);
  const intent = registry.find(entry => entry.phase === "savedRoutine");
  return intent?.match(t, text, routines) ?? null;
}
