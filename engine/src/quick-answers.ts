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
  | { kind: "calendar"; day: "today" | "tomorrow" }
  | { kind: "tasks" }
  | { kind: "add-task"; title: string }
  /** A plain-code check that needs no input: weather warnings, upcoming bills, duplicate calendar events today. */
  | { kind: "check"; tool: "weather_warnings" | "upcoming_bills" | "calendar_duplicates_today" }
  /** "Run my <routine>" for a routine that already runs by saved code. */
  | { kind: "routine"; id: string; title: string };

const DAY = "today|tonight|tomorrow|monday|tuesday|wednesday|thursday|friday|saturday|sunday";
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

  if (NOT_QUICK.test(t)) return null;

  const cal = t.match(/^(?:what's on|what is on|what do i have(?: on)?|what have i got(?: on)?|what's happening|show(?: me)? my (?:calendar|day|schedule)|my (?:calendar|schedule))(?: for)? (today|tomorrow)$/) ??
    t.match(/^(?:what's|what is) (?:on )?my (?:calendar|schedule)(?: for| on)? (today|tomorrow)$/);
  if (cal) return { kind: "calendar", day: cal[1] as "today" | "tomorrow" };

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
  if ((m = rest.match(new RegExp(`^${dayRe}$`)))) next = { day: day(m[1]) };
  else if ((m = rest.match(new RegExp(`^(?:in|at|for|around|near) (${PLACE}?)(?: ${dayRe})?$`)))) next = { place: m[1], ...(m[2] ? { day: day(m[2]) } : {}) };
  else if ((m = rest.match(new RegExp(`^${dayRe} (?:in|at|for|around|near) (${PLACE})$`)))) next = { day: day(m[1]), place: m[2] };
  // A bare name ("what about Parramatta?") only after "what about" / "how about" / "and", only for the weather, and
  // only if the place search finds it (guess: otherwise the AI answers).
  else if (/^(?:and |but )?(?:what about|how about) $|^and $/.test(lead) && prev.kind === "weather" && (m = rest.match(new RegExp(`^(${PLACE})$`)))) next = { place: m[1], guess: true };
  if (!next) return null;
  if (next.place && (NOT_A_PLACE.test(next.place) || /^(?:a|an|the|my|your|our|some|any|his|their) /.test(next.place) ||
    new RegExp(`\\b(?:${DAY}|home|here)\\b|^(?:the|my)$`).test(next.place))) return null;

  if (prev.kind === "calendar") {
    if (next.place || (next.day !== "today" && next.day !== "tomorrow")) return null; // the calendar quick answer knows today and tomorrow only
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
