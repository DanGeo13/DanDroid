import { conversationKind } from "./natural-speech.ts";
import { toolWords } from "./speech-style.ts";

/**
 * What to say when an answer takes a while, so there's never a long silence: first a few words that fit what was
 * asked, then the odd update that fits what's being done. Plain code, so it's instant and uses no AI. It never says
 * anything about the answer itself.
 */
const FIRST: [RegExp, string[]][] = [
  [/\b(weather|rain|raining|forecast|storm|umbrella|how (hot|cold))\b/i, ["Let me look at the forecast.", "Checking the forecast."]],
  [/\b(e-?mails?|inbox|gmail)\b/i, ["Let me look through your email.", "Checking your email now."]],
  [/\b(calendar|appointments?|meetings?|schedule|am i (free|busy)|what's on)\b/i, ["Let me check your calendar.", "Having a look at your calendar."]],
  [/\b(bills?|payday|budget|spend(ing)?|spent|owing|owe|tolls?|invoice)\b/i, ["Let me check the numbers.", "Checking what's there."]],
  [/\b(traffic|trains?|bus|buses|drive|driving|directions|get to|how far|leave by)\b/i, ["Let me check the trip.", "Checking the roads and times."]],
  [/\b(messages?|whatsapp|reply|replies)\b/i, ["Let me look at your messages.", "Checking your messages."]],
  [/\b(remind|reminder|to-?do|tasks?|routines?)\b/i, ["Let me sort that out.", "On it."]],
  [/\b(cheapest|best|price|compare|find( me)?|search|look up|news|who won|score|opening hours|near me)\b/i, ["Let me look that up.", "I'll look around for you."]],
  [/\b(should i|what do you think|your opinion|is it worth|why (do|does|did|is|are|would)|how (do|would|should) (i|we|you)|explain)\b/i, ["Hmm, let me think about that.", "Let me think that through."]],
];
const pick = (l: string[], used: string[], rnd: () => number) => {
  const fresh = l.filter((x) => !used.includes(x));
  const from = fresh.length ? fresh : l;
  return from[Math.floor(rnd() * from.length)];
};

/** The first few words while the answer is worked out. [used] = lately said, so it doesn't repeat itself. */
export function firstWords(asked: string, used: string[] = [], rnd: () => number = Math.random): string {
  const kind = conversationKind(asked);
  // Someone who's upset doesn't want "checking your calendar".
  if (kind === "emotional") return pick(["I'm with you. Give me a second.", "Just thinking about that."], used, rnd);
  const fits = FIRST.find(([re]) => re.test(asked))?.[1];
  if (fits) return pick(fits, used, rnd);
  if (kind === "instruction") return pick(["Sure, looking at that now.", "On it."], used, rnd);
  return pick(["Let me check.", "One sec, let me look.", "Let me check on that."], used, rnd);
}

/** An update while it's still going. The first says what it's doing; later ones say it's slow, and offer a way out. */
export function stillGoing(tool: string, n: number, used: string[] = [], rnd: () => number = Math.random): string {
  const doing = toolWords(tool);
  if (n === 0) return `Still ${doing}.`;
  if (n === 1) return `This one's taking a little longer. Still ${doing}.`;
  if (n === 2) return "It's a slow one, sorry. I'm still going. You can say cancel that if you'd rather leave it.";
  return pick([`Still ${doing}.`, "Still here, still going.", "Not forgotten. Still going."], used, rnd);
}
/** Quiet this long before each update: soon at first, then further apart. */
export const quietBefore = (n: number) => [6000, 10_000, 15_000][n] ?? 22_000;

/** The AI's own "let me check": left out when DanDroid has just said the same sort of thing. */
export const isPreamble = (t: string) => t.trim().split(/\s+/).length <= 9 && /^(?:sure[,.!]?\s*|ok(?:ay)?[,.!]?\s*|hmm+[,.]?\s*)*(?:let me|one (?:sec|second|moment)|just a (?:sec|second|moment)|give me a (?:sec|second|moment)|hang on|checking|looking|i'll (?:check|look|have a look)|on it)\b[^?]*[.!…]*$/i.test(t.trim()) && !/\d/.test(t);
