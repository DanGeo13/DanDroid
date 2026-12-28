/** Jobs about new text: summarising, drafting, deciding replies. These always stay on AI. */
export const JUDGEMENT = /\b(summari[sz]e|summary|summaries|draft|compose|write|rewrite|reply|replies|respond|decide|review|analy[sz]e|suggest|recommend|translate|explain|brainstorm|prioriti[sz]e|triage|proofread)\b/i;

/**
 * Which repeating jobs are never offered to saved code. This is only the first sieve: a job that gets through is still
 * checked by the AI that writes the code, which says NOT SCRIPTABLE when plain code can't do it.
 */
const verbs = "summari[sz]e|draft|compose|write|rewrite|reply|respond|decide|review|analy[sz]e|suggest|recommend|translate|explain|brainstorm|prioriti[sz]e|triage|proofread";
/** Making or weighing up new words: always the AI. */
const CREATES = /\b(draft|compose|write|rewrite|reply|replies|respond|decide|analy[sz]e|suggest|recommend|translate|explain|brainstorm|prioriti[sz]e|triage|proofread)\b/i;
/** Only a listing when it's about facts DanDroid holds as dates, names and numbers. */
const LISTS = /\b(summari[sz]e|summary|summaries|review)\b/i;
const FACTS = /\b(calendars?|appointments?|events?|meetings?|timetable|class(?:es)?|lessons?|agenda|bills?|payday|to-?dos?|tasks?|weather|forecast|rain|missed calls?|due dates?|csv|spreadsheet)\b/i;
/** Free text: saying what it means needs reading. */
const PROSE = /\b(news|articles?|e-?mails?|inbox|messages?|texts?|chats?|whatsapp|messenger|conversations?|threads?|newsletters?|notices?|posts?|pages?|websites?|documents?|notes?|minutes|transcripts?|pdfs?|reports?|blogs?|letters?|feedback|essays?|comments?)\b/i;
/** A condition only a reader could judge. */
const VAGUE = /\b(important|urgent(?:ly)?|serious|interesting|relevant|worth|unusual|appropriate|necessary|needed|seem(?:s|ed)?|sounds?|feel(?:s|ing)?|looks?|likely|probably|stressed|tired|upset)\b/i;

/** Takes out phrases where a judgement word isn't the job: "don't draft anything", "needs a reply", "watch for a reply". */
const withoutHarmless = (text: string) =>
  text
    .replace(new RegExp(String.raw`\b(?:do not|don't|don’t|never|no need to)\s+(?:(?:${verbs})(?:,|\s+(?:or|and))\s+)*(?:${verbs})\b`, "gi"), " ")
    .replace(/\b(?:watch|wait|look|check|listen)(?:ing)?\s+(?:out\s+)?for\s+(?:a\s+|any\s+|their\s+|the\s+)?(?:reply|replies|response|answer)\b|\b(?:no|any)\s+(?:reply|replies|response)\s+(?:yet|from|by|arrives?|comes?)\b|\ba\s+(?:reply|response)\s+(?:yet|from|by|arrives?|comes?)\b|\b(?:hasn't|has not|haven't|have not|not)\s+(?:replied|responded|answered)\b/gi, " ")
    .replace(/\b(?:needs?|needing|waiting (?:for|on))\s+(?:(?:a|my|your)\s+)?(?:reply|replies)\b/gi, " ")
    .replace(/\breply\s+(?:watch|check|alert|reminder)\b/gi, " ")
    .replace(/\bsuggest(?:s|ed)?\s+(?:a\s+)?tasks?\b/gi, " ");

export function needsJudgement(text: string): boolean {
  const t = withoutHarmless(text);
  if (CREATES.test(t)) return true;
  return LISTS.test(t) && (PROSE.test(t) || !FACTS.test(t));
}

/** Why a routine always runs by AI, in plain words, or null when saved code may do it. */
export function alwaysAi(r: { title: string; prompt: string; system?: string; schedule: { conditions?: string } }): string | null {
  if (r.system) return "built-in routine";
  const { conditions } = r.schedule;
  if (conditions && (VAGUE.test(conditions) || needsJudgement(conditions))) return "it has a condition that needs judgement";
  if (needsJudgement(`${r.title}. ${r.prompt}`)) return "it needs judgement on new text";
  return null;
}
