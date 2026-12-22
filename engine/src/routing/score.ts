import type { RequestSignals, Tier } from "./types.ts";

export function userHintFrom(text: string): RequestSignals["userHint"] {
  if (/\b(think harder|take your time|think carefully|in[- ]depth)\b/i.test(text)) return "harder";
  if (/\b(quick answer|quickly|briefly|short answer|just tell me)\b/i.test(text)) return "faster";
}

export const tierFor = (score: number): Tier => score < 25 ? "quick" : score < 50 ? "everyday" : score < 75 ? "hard" : "deep";

// Match related words in order, allowing up to four intervening words.
function nearby(first: string, last: string) {
  return new RegExp(String.raw`\b(?:${first})(?:[\s-]+[\w'’]+){0,4}[\s-]+(?:${last})\b`, "i");
}

// Programming terms and requests to build a software artefact.
const programming = /\b(code|coding|programming|scripts?|functions?|debug|bugs?|refactor|deploy|regex|sql|algorithm|architecture|python|typescript|javascript|implement|build)\b/i;
const building = nearby("make|create|design|develop|write", "app|website|web page|tool|program|bot|extension|spreadsheet|database|api|game|feature");

// Fault descriptions and spreadsheet errors can be just a few characters long.
const troubleshooting = /\b(errors?|\w+error|formulas?|fix|troubleshoot|broken|crash(?:es|ed|ing)?|stack[- ]?traces?|traceback|exceptions?|fails?|failed|not working)\b|#(?:REF|VALUE|DIV\/0|NAME|N\/A|NUM|NULL|SPILL|CALC)\b/i;
const malfunction = nearby("won't|doesn't|can't|isn't|cannot|stopped|not", "work|working|load|loading|open|opening|start|starting|sync|syncing|respond|responding|run|running");

// Investigations ask for underlying causes, even without the word research.
const investigation = /\b(research|investigat(?:e|ion)|audit|strategy|root causes?|what(?:'s| is| could be) causing|what causes?|what caused|in-depth analysis)\b/i;
const causeFinding = nearby("work out|figure out|find out|determine|explain|identify|understand|diagnose", "why|cause|causes");

// Plans spanning a unit, term or sequence of steps require sustained reasoning.
const planning = /\b(multi[- ]step|step[- ]by[- ]step plan|\w+[- ]week unit)\b/i;
const planScope = nearby("plan|planning", "term|unit|semester");
const scopedPlan = nearby("term|unit|semester", "plan|planning");

// Comparing alternatives and choosing between them is more work than listing differences.
const comparison = /\b(compar(?:e|ing|ison)|weigh up|evaluate|assess|contrast|pros and cons)\b/i;
const recommendation = /\b(recommend\w*|choose|pick|suggest|propose|advise|decide|which is best|which one)\b/i;

// Detailed documents, multiple sources and checks before acting need careful reading.
const document = nearby("long|full|detailed|formal|thorough|comprehensive|[0-9]+[- ]page", "report|essay|proposal|policy|document|contract|business case|lesson plan|review|assessment|brief|analysis|evaluation|paper");
const sources = nearby("three|four|multiple|several|[0-9]+", "articles|sources|reports|documents");
const beforeAction = nearby("before", "pay|paying|sign|signing|send|sending|delete|deleting");
const analysis = /\b(reconcile|analy[sz]e|evaluate|compare (?:the|three|multiple))\b/i;

// Everyday writing, explanations and open-ended requests for suggestions.
const everyday = /\b(write|rewrite|draft|compose|report|summary|summari[sz]e|explain|describe|suggest|suggestions?|recommend|brainstorm|translate|plan|help|organise|give me|make a|how does|how do|ideas|feedback|lesson|quiz)\b/i;
const suggestions = nearby("what|which|where|how", "(?:should|could|can|would) (?:i|we|you)");

export function complexity(s: RequestSignals) {
  const t = s.text.trim().replace(/’/g, "'");
  let score = 20;
  const why: string[] = [];
  function add(points: number, reason: string) {
    score += points;
    why.push(reason);
  }
  const code = programming.test(t) || building.test(t) || troubleshooting.test(t) || malfunction.test(t);
  const research = investigation.test(t) || causeFinding.test(t) || planning.test(t)
    || planScope.test(t) || scopedPlan.test(t) || (comparison.test(t) && recommendation.test(t));
  const careful = t.length > 1500 || document.test(t) || sources.test(t) || beforeAction.test(t) || analysis.test(t);
  const writing = everyday.test(t) || suggestions.test(t);
  if (code) add(30, "coding, building or troubleshooting");
  if (research) {
    add(35, "research or planning several steps");
    add(20, "needs a thorough review");
  }
  if (careful) add(30, "detailed work or careful checks");
  if (writing) add(15, "writing or explaining");
  if (!code && !research && !careful && !writing) {
    if (!s.attachments.length && t.length <= 160 && (t.split(/\s+/).length <= 8 || /^(remind me|set |add |what|when|how many|turn |convert )/i.test(t))) add(-15, "quick request");
    else add(15, "everyday request");
  }
  const requestTokens = s.requestTokens ?? Math.ceil(s.text.length / 4);
  if (requestTokens > 3000) add(15, "a lot to read in this request");
  if (requestTokens > 15000) add(20, "a very large request");
  if (s.promptTokens > 60000) add(10, "a very long conversation to read");
  if (s.attachments.some(a => /^(audio|video)/i.test(a.kind))) add(20, "audio or video attached");
  if (s.attachments.some(a => /pdf|doc|msword/i.test(a.kind))) add(10, "document attached");
  const action = /(?:^|[.!?;]\s*|\band (?:then )?)(?:(?:can|could|would|will) you |please |just |now |go ahead and |i (?:want|need) you to )*(?:send|email|message|reply to|pay|buy|order|book|transfer|delete|remove|cancel|post|publish|share(?: [^.!?\n]{1,80})? with)\b/i;
  if (s.tools.some(tool => tool.acts) && action.test(t)) add(10, "you asked for a tool to take action");
  if (s.retries > 0) add(25 * s.retries, "trying again");
  const hint = s.userHint ?? userHintFrom(t);
  if (hint === "harder") add(30, "you asked for more thought");
  if (hint === "faster") add(-25, "you asked for a quick answer");
  // Speed hints can reduce effort only as far as the task permits.
  const minimum = research ? 50 : code ? 25 : 0;
  return { score: Math.max(minimum, Math.min(100, score)), why, minimumTier: tierFor(minimum) };
}
