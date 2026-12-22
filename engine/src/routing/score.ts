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
const programming = /\b(code|coding|programming|scripts?|macros?|functions?|debug|bugs?|refactor|deploy|regex|sql|algorithm|architecture|python|typescript|javascript|implement|build)\b/i;
const software = /\b(apps?|websites?|web pages?)\b/i;
const building = nearby("make|create|design|develop|write|construct|generate", "app|website|web page|tool|program|bot|extension|spreadsheet|database|api|game|feature");

// Fault descriptions and spreadsheet errors can be just a few characters long.
const troubleshooting = /\b(errors?|[a-z]{1,3}\d{2,5}|40[01349]|50[0234]|blank (?:pages?|screens?)|after (?:the |an )?update|repair|\w+error|formulas?|fix|troubleshoot|broken|crash(?:es|ed|ing)?|stack[- ]?traces?|traceback|exceptions?|fails?|failed|failing|freezes|freezing|frozen|not working)\b|#(?:REF|VALUE|DIV\/0|NAME|N\/A|NUM|NULL|SPILL|CALC)\b/i;
const malfunction = nearby("won't|doesn't|can't|isn't|cannot|stopped|not", "work|working|load|loading|open|opening|start|starting|sync|syncing|respond|responding|run|running|connect|connecting|charge|charging|print|printing|pair|pairing|turn on");
const deviceFault = nearby("printer|phone|tablet|laptop|computer|router|wi[- ]?fi|device|says?|shows?|reports?", "offline|disconnected|unavailable");
const repeatedFault = /\b(keeps? (?:saying|showing|telling me)|even though (?:it(?:'s| is)|they're|i'm) connected)\b/i;

// Investigations ask for underlying causes, even without the word research.
const investigation = /\b(research|evidence|investigat(?:e|ion|ing)|audit|strateg(?:y|ies|ic)|figure out|look into|find the cause|weigh up|root causes?|what(?:'s| is| could be) causing|what causes?|what caused|in-depth analysis)\b/i;
const causeFinding = nearby("work out|figure out|find out|determine|explain|identify|understand|diagnose", "why|cause|causes");

// Plans spanning a unit, term or sequence of steps require sustained reasoning.
const planning = /\b(multi[- ]step|step[- ]by[- ]step plan|\w+[- ]week unit)\b/i;
const planWord = /\b(plans?|planning|strateg(?:y|ies|ic)|program(?:me)?s?)\b/i;
const span = /\b(whole[- ]school|long[- ]term|(?:several|multiple|many|few|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|\d+|multi)(?:[- ](?:weeks|terms|years|months)|-(?:week|term|year|month)(?![- ]olds?\b)))\b/i;
const planScope = nearby("plan|planning", "term|unit|semester");
const scopedPlan = nearby("term|unit|semester", "plan|planning");

// Comparing alternatives and choosing between them is more work than listing differences.
const comparison = /\b(compar(?:e|ing|ison)|weigh up|evaluate|assess|contrast|pros and cons)\b/i;
const recommendation = /\b(recommend\w*|choose|pick|suggest|propose|advise|decide|which is best|which one)\b/i;

// Detailed documents, multiple sources and checks before acting need careful reading.
const document = nearby("long|full|detailed|formal|thorough|comprehensive|[0-9]+[- ]page", "applications?|submissions?|reports?|proposals?|letters?|essay|proposal|policy|document|contract|business case|lesson plan|review|assessment|brief|analysis|evaluation|paper");
const sources = nearby("both|two|three|four|five|multiple|several|all|[0-9]+", "articles|sources|reports|documents|quotes|quotations|contracts|offers|files|estimates");
const beforeAction = nearby("before", "pay|paying|sign|signing|send|sending|delete|deleting");
const analysis = /\b(reconcile|analy[sz]e|evaluate|detailed comparison)\b/i;

const detailedCheck = nearby("detailed|thorough|full|careful|comprehensive", "comparison|checks?|reviews?|breakdown");
const review = nearby("review|compare|check|read|assess|analyse", "quotes|documents|contracts|files|reports|proposals");

// Short social replies can include a name.
const social = /^(?:hi|hey|hello|good (?:morning|afternoon|evening)|thanks|thank you|cheers|ok(?:ay)?|yes|no|yep|got it|sure|sounds good|great|done|understood)(?:,? (?:there|please|very much|a lot|[a-z]+))?$/i;
const acknowledgement = /^(?:thanks|thank you|great|ok(?:ay)?|cheers|yes|yep)(?:,? +)(?:that(?:'s| is) )?(?:perfect|great|fine|helpful|brilliant|all good|got it|cheers|thanks|thank you|sounds good|works for me)$/i;

// Simple commands and single calendar, location or status facts.
const command = /^(?:set(?! up\b)|add|remind|schedule|turn (?:on|off)|turn .+ (?:on|off)|call|text|mute|wake)\b/i;
const fact = /^(?:(?:what(?:'s| is) |what )?(?:the |my |our |today's )?(?:time|date|weather|next (?:class|event|meeting|lesson|appointment))(?: is it)?(?: (?:in|at|for|on|today|tomorrow|now|like)\b.*)?$|(?:where|when) (?:is|are|does|do) |(?:where|when)'s |who(?:'s| is) on duty|is .+ on time$|how many (?:days|hours|minutes|weeks) (?:until|till|to|in) )/i;

const forecast = /^(?:is it raining|will it rain)(?: (?:in|at|on|today|tomorrow|tonight|now|here|this|later)\b.*)?$/i;
const calendar = /^what(?:'s| is) (?:on (?:today|tomorrow|this week)|(?:the )?date (?:this |next )?(?:mon|tues|wednes|thurs|fri|satur|sun)day)$/i;
const distance = /^how (?:far is .+ from .+|long (?:does it take )?to drive to .+)$/i;

// Arithmetic, conversions and single-word language questions.
const arithmetic = /^(?:calculate |what(?:'s| is) |how much is )?(?:(?:half|a quarter) of |[$£€]?\d+(?:\.\d+)?\s*(?:[+*/×÷x-]|plus|minus|times|divided by|(?:%| percent) of)\s*)[$£€]?\d+(?:\.\d+)?$/i;
const quantity = /^how many [a-z]+ (?:are )?in (?:a|an|one|\d+) [a-z]+$/i;
const conversion = /^(?:convert |how much is |how many \w+ in )?[$£€]?(?:\d+(?:\.\d+)?|one|two|three|four|five|six|seven|eight|nine|ten)\s*(?:[a-z°]+ )?(?:to|in|into) [a-z°]+$/i;
const language = /^(?:(?:spell|how do (?:you|i) spell|define|definition of) [\w'-]+|what does [\w'-]+ mean)$/i;

function simple(text: string) {
  const q = text.replace(/[.!?]+$/, "").replace(/^(?:(?:can|could|would) you |please )+/i, "");
  if (/[?!;]|\b(and|then|why|should|could|would|compare|difference|explain|write|draft|plan|better|best|versus|vs)\b/i.test(q)) return false;
  return social.test(q) || acknowledgement.test(q) || command.test(q) || fact.test(q)
    || forecast.test(q) || calendar.test(q) || distance.test(q)
    || arithmetic.test(q) || quantity.test(q) || conversion.test(q) || language.test(q);
}

export function complexity(s: RequestSignals) {
  const t = s.text.trim().replace(/’/g, "'");
  let score = 20;
  const why: string[] = [];
  function add(points: number, reason: string) {
    score += points;
    why.push(reason);
  }
  const technical = software.test(t);
  const code = (technical && /\b(why|build|create|make|modify|update|change|develop)\b/i.test(t))
    || programming.test(t) || building.test(t) || troubleshooting.test(t) || malfunction.test(t)
    || deviceFault.test(t) || repeatedFault.test(t);
  const research = investigation.test(t) || causeFinding.test(t) || planning.test(t)
    || (planWord.test(t) && span.test(t)) || planScope.test(t) || scopedPlan.test(t) || (comparison.test(t) && recommendation.test(t));
  const careful = detailedCheck.test(t) || review.test(t) || t.length > 1500
    || document.test(t) || sources.test(t) || beforeAction.test(t) || analysis.test(t);
  const requestTokens = s.requestTokens ?? Math.ceil(s.text.length / 4);
  const quick = !technical && !code && !research && !careful && !s.attachments.length && requestTokens <= 3000
    && t.length <= 160 && t.split(/\s+/).length <= 12 && simple(t);
  if (code) add(30, "coding, building or troubleshooting");
  if (research) {
    add(35, "research or planning several steps");
    add(20, "needs a thorough review");
  }
  if (careful) add(30, "detailed work or careful checks");
  if (quick) add(-15, "quick request");
  else if (!code && !research && !careful) {
    const writing = /\b(write|rewrite|draft|compose|summari[sz]e|explain|describe|translate)\b/i.test(t);
    add(15, writing ? "writing or explaining" : "everyday request");
  }
  if (requestTokens > 3000) add(15, "a lot to read in this request");
  if (requestTokens > 15000) add(20, "a very large request");
  if (s.attachments.some(a => /^(audio|video)/i.test(a.kind))) add(20, "audio or video attached");
  if (s.attachments.some(a => /pdf|doc|msword/i.test(a.kind))) add(10, "document attached");
  const action = /(?:^|[.!?;]\s*|\band (?:then )?)(?:(?:can|could|would|will) you |please |just |now |go ahead and |i (?:want|need) you to )*(?:send|email|message|reply to|pay|buy|order|book|transfer|delete|remove|cancel|post|publish|share(?: [^.!?\n]{1,80})? with)\b/i;
  if (s.tools.some(tool => tool.acts) && action.test(t)) add(10, "you asked for a tool to take action");
  if (s.retries > 0) add(25 * s.retries, "trying again");
  const hint = s.userHint ?? userHintFrom(t);
  if (hint === "harder") add(30, "you asked for more thought");
  if (hint === "faster") add(-25, "you asked for a quick answer");
  // Speed hints can reduce effort only as far as the task permits.
  const deep = research && (recommendation.test(t) || /\b(plans?|planning|strateg(?:y|ies|ic)|what should|which should)\b/i.test(t));
  const minimum = deep ? 75 : research || code || careful ? 50
    : technical ? 25 : quick || hint === "faster" || s.routineId ? 0 : 25;
  return { score: Math.max(minimum, Math.min(100, score)), why, minimumTier: tierFor(minimum) };
}
