/**
 * Quick answers: everyday requests answered by plain code, with no AI at all, so they come back in about a second
 * (the phone's own AI takes far longer, and an online AI costs a round trip). Matching is deliberately strict: only a
 * clear, short request is taken; anything else, or anything that sets something up for later ("tell me if…",
 * "every morning…"), goes to the AI as usual. Each one runs through the bot's real tool, so approvals and the
 * "What I did" log are exactly the same as when the AI uses it.
 */
export type Quick =
  | { kind: "clock" }
  | { kind: "weather"; day: string; place?: string }
  | { kind: "calendar"; day: "today" | "tomorrow" }
  | { kind: "tasks" }
  | { kind: "add-task"; title: string };

const DAY = "today|tonight|tomorrow|monday|tuesday|wednesday|thursday|friday|saturday|sunday";
/** Requests that set something up or need judgement: never a quick answer. */
const NOT_QUICK = /\b(remind|reminder|tell me (?:if|when)|let me know|alert|notify|every|each|whenever|routine|set up|schedule|why|should i|compare|warnings?|email|text|message|send|buy|best|cheap|price|shop|website|poem|story)\b/i;

export function quickRequest(text: string): Quick | null {
  const t = text.toLowerCase().replace(/[’']/g, "'").replace(/\s+/g, " ").trim().replace(/[?.!]+$/, "").replace(/^(?:hey |ok |okay |hi )?(?:main|dandroid)?[, ]*/, "").replace(/^(?:please |can you |could you |tell me )+/, "").trim();
  if (!t || t.length > 90) return null;

  if (/^(?:what(?:'s| is) (?:the )?(?:current )?(?:time|date)(?: now| today)?|what time is it(?: now)?|what day is it(?: today)?|what's today's date)$/.test(t)) return { kind: "clock" };

  const add = t.match(/^(?:add|put) (.{2,80}?) (?:to|on|onto) (?:my )?(?:tasks?|task list|to-?do(?: list)?|list)$/);
  if (add) return { kind: "add-task", title: add[1].replace(/^(?:a |an |the )/, "").trim() };

  if (/^(?:show(?: me)?|list|read(?: me)?|what's on|what is on|what are) (?:my )?(?:tasks|task list|to-?dos?|to-?do list)$/.test(t)) return { kind: "tasks" };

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
