/**
 * A bot's one-line description for lists, from its instructions, read as if speaking to you:
 *   "You are Maus, the user's main personal assistant. …" → "Your main personal assistant"
 *   "You look after the user's email, calendar and messages …" → "Looks after your email, calendar and messages"
 *   "You research topics thoroughly using web search, cite …" → "Researches topics thoroughly using web search"
 * Plain code; the instructions themselves are unchanged. Anything else shows its first sentence.
 */
export function aboutBot(persona: string, max = 80): string {
  let t = (persona ?? "").replace(/\s+/g, " ").trim().split(/(?<=[.!?])\s/)[0]?.replace(/[.!?]$/, "") ?? "";
  const named = t.match(/^you are\s+[^,.]{1,40}?,\s*(.+)$/i);
  if (named) t = named[1];
  else {
    const verb = t.match(/^you\s+([a-z]+)\b(.*)$/i);
    if (verb && !/^(are|can|will|should|must|have|do)$/i.test(verb[1])) {
      const v = verb[1].toLowerCase();
      t = (/(s|sh|ch|x|z|o)$/.test(v) ? `${v}es` : /[^aeiou]y$/.test(v) ? `${v.slice(0, -1)}ies` : `${v}s`) + verb[2].split(",")[0];
    }
  }
  t = t.replace(/\bthe user's\b/gi, "your").replace(/\bthe user\b/gi, "you").trim();
  const out = t.charAt(0).toUpperCase() + t.slice(1);
  return out.length > max ? `${out.slice(0, max - 1).trimEnd()}…` : out;
}
