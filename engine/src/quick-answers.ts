/**
 * Quick answers: everyday requests answered by plain code, with no AI at all, so they come back in about a second
 * (the phone's own AI takes far longer, and an online AI costs a round trip). Matching is deliberately strict: only a
 * clear, short request is taken; anything else, or anything that sets something up for later ("tell me if…",
 * "every morning…"), goes to the AI as usual. Each one runs through the bot's real tool, so approvals and the
 * "What I did" log are exactly the same as when the AI uses it.
 */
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

const DAY = "today|tonight|tomorrow|monday|tuesday|wednesday|thursday|friday|saturday|sunday";
const WEEKDAYS = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];
const MONTHS = ["january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december"];
const MONTH = "jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?";
/** The days a calendar question can name (the whole phrase must be one of these). */
const CAL_DAY = `(?:today|tonight|tomorrow|(?:this |next )?(?:${WEEKDAYS.join("|")})|(?:the )?\\d{1,2}(?:st|nd|rd|th)?(?: of)?(?: (?:${MONTH}))?|(?:${MONTH}) \\d{1,2}(?:st|nd|rd|th)?|this week|next week|the week|the weekend|this weekend|next weekend|the rest of the week)`;
/** Requests that set something up or need judgement: never a quick answer. */
const NOT_QUICK = /\b(remind|reminder|tell me (?:if|when)|let me know|alert|notify|every|each|whenever|routine|set up|schedule|why|should i|compare|warnings?|email|text|message|send|buy|best|cheap|price|shop|website|poem|story)\b/i;

/** Lower case, one space, no end punctuation, no "hey Main," or "please can you" at the start. */
const tidy = (text: string) => text.toLowerCase().replace(/[’']/g, "'").replace(/\s+/g, " ").trim().replace(/[?.!]+$/, "").replace(/^(?:hey |ok |okay |hi )?(?:main|dandroid)?[, ]*/, "").replace(/^(?:please |can you |could you |tell me )+/, "").trim();

export function quickRequest(text: string): Quick | null {
  const t = tidy(text);
  if (!t || t.length > 90) return null;

  if (/^(?:what(?:'s| is) (?:the )?(?:current )?(?:time|date)(?: now| today)?|what time is it(?: now)?|what day is it(?: today)?|what's today's date)$/.test(t)) return { kind: "clock" };

  const add = t.match(/^(?:add|put) (.{2,80}?) (?:to|on|onto) (?:my )?(?:tasks?|task list|to-?do(?: list)?|list)$/);
  if (add) return { kind: "add-task", title: add[1].replace(/^(?:a |an |the )/, "").trim() };

  if (/^(?:show(?: me)?|list|read(?: me)?|what's on|what is on|what are) (?:my )?(?:tasks|task list|to-?dos?|to-?do list)$/.test(t)) return { kind: "tasks" };

  // The checks the specialists' plain code already answered (exact phrases only), now answered for every bot.
  if (/^(?:check |show (?:me )?)?(?:the )?(?:current )?weather warnings(?: for my plans)?$/.test(t)) return { kind: "check", tool: "weather_warnings" };
  if (/^(?:check |show (?:me )?|list )?(?:my )?upcoming bills$/.test(t)) return { kind: "check", tool: "upcoming_bills" };
  if (/^(?:check |find |show (?:me )?)?(?:my )?duplicate calendar events today$/.test(t)) return { kind: "check", tool: "calendar_duplicates_today" };

  if (/^(?:who(?:'s| is) waiting (?:on|for) me|what needs (?:a |my )?(?:reply|replies|answer)|(?:any|what) (?:messages|emails|texts) (?:do i need to|to|should i) (?:reply|answer|respond)(?: to)?|(?:show|list|check)(?: me)? (?:the |my )?reply desk|any (?:messages|emails|texts) waiting(?: for me| for a reply)?|who do i need to (?:reply|get back) to)$/.test(t)) return { kind: "replies" };

  if (NOT_QUICK.test(t)) return null;

  const cal = t.match(new RegExp(`^(?:what's on|what is on|what do i have(?: on)?|what have i got(?: on)?|what's happening|what's planned|anything on|am i (?:free|busy)|show(?: me)? my (?:calendar|day|schedule|week)|my (?:calendar|schedule))(?: for| on)? (${CAL_DAY})$`)) ??
    t.match(new RegExp(`^(?:what's|what is|what does) (?:on )?my (?:calendar|schedule|week|day)(?: look)?(?: like)?(?: for| on)? (${CAL_DAY})$`));
  if (cal) return { kind: "calendar", day: cal[1].replace(/^tonight$/, "today") };
  if (/^(?:what(?:'s| is| does) my (?:day|week)(?: look)?(?: like)?|what's on this week|what do i have on this week)$/.test(t)) return /week/.test(t) ? { kind: "calendar", day: "this week" } : { kind: "my-day" };
  if (/^(?:how(?:'s| is) my day(?: looking)?|brief me|give me (?:a |my )?(?:quick )?(?:rundown|brief|briefing|summary)(?: for today)?|my day(?: today)?|what's my day like today)$/.test(t)) return { kind: "my-day" };
  if (/^(?:(?:did i|have i) (?:miss|missed|get|had) any (?:phone )?calls(?: today)?|any missed calls(?: today)?|who (?:called|rang)(?: me)?(?: today)?|did anyone (?:call|ring)(?: me)?(?: today)?|show(?: me)? (?:my )?missed calls)$/.test(t)) return { kind: "missed-calls" };
  if (/^(?:show|list|what are)(?: me)? (?:my |all (?:my )?)?routines$/.test(t)) return { kind: "routines" };
  if (/^(?:what (?:have you|did you) (?:been )?(?:do|done|doing)(?: today| lately| recently)?|what have you done(?: today)?|show(?: me)? what you(?:'ve)? did(?: today)?|show(?: me)? what you've done(?: today)?)$/.test(t)) return { kind: "what-i-did" };
  if (/^(?:when (?:do|should) i (?:need to )?(?:leave|head off|go)(?: today)?|what(?:'s| are) my (?:trips|journeys)(?: today)?|any (?:trips|journeys) today)$/.test(t)) return { kind: "journeys" };

  if (/\b(weather|forecast|rain|raining|temperature|temp|umbrella|how hot|how cold|sunny|storms?)\b/.test(t)) {
    // Questions only ("what's the weather…", "will it rain…", "weather tomorrow"), not statements about the weather.
    if (t.length > 60 || !/^(?:what|what's|how|will|is|weather|forecast|rain|temperature|do i need|any)/.test(t)) return null;
    const dayWord = t.match(new RegExp(`\\b(${DAY})\\b`))?.[1] ?? "today";
    const place = t.match(new RegExp(`\\b(?:in|at|for|around|near) ([a-z][a-z' -]{1,40}?)(?= (?:${DAY}|this|on|next)\\b|$)`))?.[1]?.trim();
    const day = dayWord === "tonight" ? "today" : dayWord;
    return { kind: "weather", day, ...(place && !new RegExp(`^(?:${DAY}|the|my|me|it|home)$`).test(place) ? { place } : {}) };
  }
  return null;
}

/** Words that follow "what about…" in normal chat and are never a place. */
const NOT_A_PLACE = /^(?:you|me|us|him|her|them|it|that|this|those|these|now|then|there|later|dinner|lunch|breakfast|tea|work|school|the kids|kids|everyone|both|mine|yours|yes|no|ok|okay|sure|thanks|thank you|again|instead|next|before|after|why|how|what|who|when|where|so|too|also|well|right)$/;
const PLACE = "[a-z][a-z'-]*(?: [a-z][a-z'-]*){0,2}";

/**
 * A short follow-up to the last quick answer that changes only the day or the place: "Tomorrow?", "And Saturday?",
 * "What about in Parramatta?", "Will it rain?" after a weather answer; "And tomorrow?" after today's calendar.
 * Strict on purpose: anything longer, anything that sets something up, or anything else goes to the AI as usual.
 * `prev` is the quick answer the previous message got (null: no follow-up is possible).
 */
export function quickFollowUp(text: string, prev: Quick | null | undefined): Quick | null {
  if (!prev || (prev.kind !== "weather" && prev.kind !== "calendar")) return null;
  const t = tidy(text);
  if (!t || t.length > 45 || NOT_QUICK.test(t)) return null;

  // A whole weather question ("will it rain?", "what's the weather like?"): keep the day and place it didn't name.
  const fresh = quickRequest(text);
  if (fresh) {
    if (fresh.kind !== "weather" || prev.kind !== "weather") return fresh;
    const namedDay = new RegExp(`\\b(?:${DAY})\\b`).test(t);
    return { kind: "weather", day: namedDay ? fresh.day : prev.day, ...(fresh.place ?? prev.place ? { place: fresh.place ?? prev.place } : {}) };
  }

  const lead = t.match(/^(?:and |but |ok |okay |so )?(?:what about |how about |what of )?/)![0];
  const rest = t.slice(lead.length).replace(/ (?:then|instead|too|please)$/, "").trim();
  if (!rest) return null;
  const day = (w: string) => (w === "tonight" ? "today" : w);
  const dayRe = `(?:on |for |this )?(${DAY})`;
  let m: RegExpMatchArray | null;
  let next: { day?: string; place?: string; guess?: boolean } | null = null;
  const calDay = prev.kind === "calendar" ? rest.match(new RegExp(`^(?:on |for )?(${CAL_DAY})$`)) : null;
  if (calDay) next = { day: day(calDay[1]) };
  else if ((m = rest.match(new RegExp(`^${dayRe}$`)))) next = { day: day(m[1]) };
  else if ((m = rest.match(new RegExp(`^(?:in|at|for|around|near) (${PLACE}?)(?: ${dayRe})?$`)))) next = { place: m[1], ...(m[2] ? { day: day(m[2]) } : {}) };
  else if ((m = rest.match(new RegExp(`^${dayRe} (?:in|at|for|around|near) (${PLACE})$`)))) next = { day: day(m[1]), place: m[2] };
  // A bare name ("what about Parramatta?") only after "what about" / "how about" / "and", only for the weather, and
  // only if the place search finds it (guess: otherwise the AI answers).
  else if (/^(?:and |but )?(?:what about|how about) $|^and $/.test(lead) && prev.kind === "weather" && (m = rest.match(new RegExp(`^(${PLACE})$`)))) next = { place: m[1], guess: true };
  if (!next) return null;
  if (next.place && (NOT_A_PLACE.test(next.place) || /^(?:a|an|the|my|your|our|some|any|his|their) /.test(next.place) ||
    new RegExp(`\\b(?:${DAY}|home|here)\\b|^(?:the|my)$`).test(next.place))) return null;

  if (prev.kind === "calendar") {
    if (next.place || !next.day) return null;
    return { kind: "calendar", day: next.day };
  }
  const place = next.place ?? prev.place;
  return { kind: "weather", day: next.day ?? prev.day, ...(place ? { place } : {}), ...(next.guess ? { guess: true } : {}) };
}

/**
 * "Run my <routine>" / "run <routine> now" / "do the <routine>", naming one of the bot's routines exactly. The caller
 * passes only routines that already run by saved code, so the run needs no AI.
 */
export function routineRequest(text: string, routines: { id: string; title: string }[]): Quick | null {
  const t = tidy(text);
  const m = t.match(/^(?:run|start|do) (?:my |the )?(.{3,60}?)(?: routine)?(?: now| again)?$/);
  if (!m) return null;
  const name = (s: string) => s.toLowerCase().replace(/[’']/g, "'").replace(/[^a-z0-9' ]+/g, " ").replace(/\s+/g, " ").trim();
  const want = name(m[1]);
  const hits = routines.filter((r) => name(r.title) === want || name(r.title).replace(/ routine$/, "") === want);
  return hits.length === 1 ? { kind: "routine", id: hits[0].id, title: hits[0].title } : null;
}

/**
 * The dates a calendar day phrase means, from today's date (YYYY-MM-DD) and weekday (0 = Sunday): the first date,
 * how many days, and a label. Plain date maths; null if the phrase isn't a day this understands.
 */
export function calendarDays(phrase: string, todayYmd: string, todayWd: number): { from: string; days: number; label: string } | null {
  const p = phrase.toLowerCase().trim();
  const add = (n: number) => {
    const d = new Date(`${todayYmd}T12:00:00Z`);
    d.setUTCDate(d.getUTCDate() + n);
    return d.toISOString().slice(0, 10);
  };
  const nice = (ymd: string) => {
    const d = new Date(`${ymd}T12:00:00Z`);
    return `${WEEKDAYS[d.getUTCDay()][0].toUpperCase()}${WEEKDAYS[d.getUTCDay()].slice(1)} ${d.getUTCDate()} ${MONTHS[d.getUTCMonth()][0].toUpperCase()}${MONTHS[d.getUTCMonth()].slice(1)}`;
  };
  const one = (n: number, label?: string) => ({ from: add(n), days: 1, label: label ?? nice(add(n)) });
  if (/^\d{4}-\d{2}-\d{2}$/.test(p)) return { from: p, days: 1, label: p === add(0) ? "Today" : p === add(1) ? "Tomorrow" : nice(p) };
  if (p === "today" || p === "tonight") return one(0, "Today");
  if (p === "tomorrow") return one(1, "Tomorrow");
  if (p === "this week" || p === "the week") return { from: add(0), days: 7, label: "The next 7 days" };
  if (p === "the rest of the week") return { from: add(0), days: Math.max(1, 7 - todayWd), label: "The rest of this week" };
  if (p === "next week") {
    const toMonday = ((1 - todayWd + 7) % 7) || 7;
    return { from: add(toMonday), days: 7, label: `Next week (from ${nice(add(toMonday))})` };
  }
  if (/^(?:the |this |next )?weekend$/.test(p)) {
    const toSat = p.startsWith("next") ? ((6 - todayWd + 7) % 7) + 7 : todayWd === 0 ? -1 : (6 - todayWd + 7) % 7;
    return { from: add(toSat), days: 2, label: `The weekend (${nice(add(toSat))})` };
  }
  const wd = p.match(/^(this |next )?(sunday|monday|tuesday|wednesday|thursday|friday|saturday)$/);
  if (wd) {
    let n = (WEEKDAYS.indexOf(wd[2]) - todayWd + 7) % 7;
    if (wd[1] === "next " && n === 0) n = 7;
    return one(n, n === 0 ? "Today" : n === 1 ? "Tomorrow" : undefined);
  }
  const monthNo = (w: string) => MONTHS.findIndex((m) => m.startsWith(w.slice(0, 3)));
  const dm = p.match(new RegExp(`^(?:the )?(\\d{1,2})(?:st|nd|rd|th)?(?: of)?(?: (${MONTH}))?$`)) ?? null;
  const md = p.match(new RegExp(`^(${MONTH}) (\\d{1,2})(?:st|nd|rd|th)?$`));
  const dayNo = dm ? Number(dm[1]) : md ? Number(md[2]) : 0;
  if (!dayNo || dayNo > 31) return null;
  const [y, mo] = todayYmd.split("-").map(Number);
  let month = dm ? (dm[2] ? monthNo(dm[2]) + 1 : mo) : monthNo(md![1]) + 1;
  let year = y;
  // No month: this month, or next month if that day has passed. A month before this one means next year.
  if (dm && !dm[2] && dayNo < Number(todayYmd.slice(8))) month += 1;
  if (month > 12) { month -= 12; year += 1; }
  if ((dm?.[2] || md) && month < mo) year += 1;
  const ymd = `${year}-${String(month).padStart(2, "0")}-${String(dayNo).padStart(2, "0")}`;
  const check = new Date(`${ymd}T12:00:00Z`);
  if (Number.isNaN(check.getTime()) || check.getUTCDate() !== dayNo) return null; // e.g. 31 November
  const label = ymd === add(0) ? "Today" : ymd === add(1) ? "Tomorrow" : nice(ymd);
  return { from: ymd, days: 1, label };
}
