/**
 * How each sentence is said, from what it says and what was just said to the bot: good news sounds pleased, bad news is
 * gentle, a warning is serious, a figure is steady. Plain rules on the phone: no AI call, nothing sent anywhere.
 *
 * Only DanDroid's own best voice can do this (its moods are ways of speaking it was trained on, see LocalVoice.kt).
 * Every other voice keeps the older delivery. The AI's own cues ({gentle}…) always win over these rules.
 */
import { NOT_THE_END, planPhrase, type PlanHooks, type PlayItem } from "./speech-style.ts";
import { conversationKind } from "./natural-speech.ts";

export type Mood = "normal" | "steady" | "excited" | "gentle" | "serious" | "curious";
export const MOOD_ENGINE = "dandroid-warm";

/** Speed that goes with each mood (the mood itself changes the tune and timing). */
const SPEED: Record<Mood, number> = { normal: 1, steady: 0.97, excited: 1.04, gentle: 0.96, serious: 0.95, curious: 1 };

/** The AI's tone cues → moods. */
export const CUE_MOOD: Record<string, Mood> = {
  excited: "excited", playful: "excited", warm: "normal", neutral: "normal", gentle: "gentle", reassuring: "gentle", concerned: "gentle",
  serious: "serious", calm: "steady", thoughtful: "steady", curious: "curious",
};

const SAD = /\b(?:i'm (?:so |really |very )?sorry (?:to hear|that|for your|you)|sorry to hear|that(?:'s| is| sounds| must be) (?:so |really |very |pretty )?(?:hard|tough|awful|rough|sad|upsetting|difficult|painful)|passed away|died|funeral|condolences|heartbreaking|take (?:your time|care of yourself)|be kind to yourself|it's okay to|i'm here)\b/i;
const BAD = /\b(?:unfortunately|sadly|i'm afraid|bad news|didn't go through|missed out|cancelled|can't make it)\b/i;
const WARN = /\b(?:be careful|careful|warning|can(?:'t|not) be undone|can not be undone|overdue|scam|phishing|suspicious|urgent|emergency|danger(?:ous)?|don't (?:click|share|pay|tap)|important|final notice|last chance|allerg(?:y|ic)|failed|declined)\b/i;
const GOOD = /\b(?:congratulations|congrats|well done|good on you|(?:great|good|lovely|wonderful|amazing|brilliant|fantastic) (?:news|job|work|effort)|(?:that's|that is|how) (?:\w+ )?(?:amazing|brilliant|fantastic|wonderful|awesome|lovely|great|exciting)|you (?:did it|nailed it|got (?:it|the job)|won|passed)|happy birthday|so (?:happy|excited|proud)|can't wait|woohoo|yay|hooray)\b/i;
const NOT = /\b(?:not|isn't|wasn't|no|never|hardly|don't|doesn't|didn't|nothing|without)\b(?:\s+\w+){0,3}\s*$/i;
const HAPPY = /\b(?:i (?:got|won|passed|did it|finished|aced)|guess what|great news|good news|so (?:happy|excited|proud|stoked)|can't wait|we won|got the job|engaged|pregnant|amazing|awesome|woohoo|yay)\b/i;
const FIGURES = /\b(?:dollars?|cents|percent|o'clock|a\.m\.|p\.m\.|kilometres|degrees|zero)\b|\d/gi;

/** `re` matches, and isn't turned round by a "not" just before it ("that's not great news"). */
function says(re: RegExp, t: string): boolean {
  const m = re.exec(t);
  return Boolean(m && !NOT.test(t.slice(0, m.index)) && !/\b(?:not|isn't|wasn't|nothing)\b/i.test(m[0]));
}

export type Feeling = "low" | "up" | "";
/** How the person seems to be feeling, from what they just said. */
export function feelingOf(theirs = ""): Feeling {
  if (!theirs.trim()) return "";
  if (conversationKind(theirs) === "emotional" || says(SAD, theirs)) return "low";
  return says(HAPPY, theirs) ? "up" : "";
}

/** The mood for one sentence, with how the person feels and the sentence before. */
export function moodOf(sentence: string, feeling: Feeling = "", before: Mood = "normal"): Mood {
  const t = sentence.replace(/[\u2018\u2019]/g, "'");
  if (says(SAD, t)) return "gentle";
  if (says(WARN, t)) return "serious";
  // Someone having a hard time never gets a bouncy voice, whatever the words.
  if (feeling === "low") return "gentle";
  if (says(BAD, t)) return "gentle";
  if (says(GOOD, t)) return "excited";
  if (/!["')\]]*\s*$/.test(t) && feeling === "up") return "excited";
  // Straight after bad news or a warning, ease back rather than jump.
  if (/\?["')\]]*\s*$/.test(t)) return before === "gentle" ? "gentle" : "curious";
  if ((t.match(FIGURES) ?? []).length >= 2) return "steady";
  if (before === "gentle" || before === "serious") return "steady";
  return "normal";
}

/** Sentences, keeping "Dr." and unfinished cues whole. */
export function sentences(text: string): string[] {
  const out: string[] = [];
  let from = 0;
  for (const m of text.matchAll(/[.!?\u2026]+["')\]]*(?=\s|$)/g)) {
    const end = (m.index ?? 0) + m[0].length;
    if (m[0] === "." && end < text.length && NOT_THE_END.test(text.slice(from, m.index))) continue;
    if (text.slice(from, end).trim()) out.push(text.slice(from, end).trim());
    from = end;
  }
  if (text.slice(from).trim()) out.push(text.slice(from).trim());
  return out;
}

/** The breath after a sentence: a short one after "Oh, nice.", a longer one after a long sentence or before something hard. */
export function breathAfter(said: string, next: Mood, base = 300): number {
  const words = said.trim().split(/\s+/).length;
  const k = words <= 3 ? 0.6 : words >= 16 ? 1.25 : words >= 9 ? 1.05 : 0.85;
  return Math.round(base * k * (next === "gentle" || next === "serious" ? 1.3 : 1));
}

export interface Said {
  /** How the person seems to be feeling. */
  feeling: Feeling;
  /** The mood of the last thing said. */
  mood: Mood;
  /** The last sentence said. */
  last?: string;
}

/**
 * One piece of a reply → what to play, each sentence in its own mood. `state` carries the mood on to the next piece.
 * `gap` is the usual pause between sentences (0 = none), and `before` the usual pause before this piece.
 */
export function deliver(piece: string, state: Said, gap = 300, before = 0, hooks: PlanHooks = {}): PlayItem[] {
  const out: PlayItem[] = [];
  for (const s of sentences(piece)) {
    for (const it of planPhrase(s, { ...hooks, moods: CUE_MOOD })) {
      if (it.kind !== "speech") {
        out.push(it);
        continue;
      }
      const mood = (it.mood as Mood | undefined) ?? moodOf(it.text, state.feeling, state.mood);
      // A speed the AI asked for ({slower}) stays; the mood brings its own tune, so no pitch shifting.
      const rate = Math.round(SPEED[mood] * (it.mood ? 1 : it.rate ?? 1) * 100) / 100;
      const prev = out[out.length - 1];
      // Neighbours said the same way stay in one breath group: the voice links them better than we can.
      if (prev?.kind === "speech" && prev.mood === mood && (prev.rate ?? 1) === rate && `${prev.text} ${it.text}`.split(/\s+/).length <= 24) prev.text += ` ${it.text}`;
      else {
        const usual = prev?.kind === "speech" ? gap : prev ? 0 : before;
        if (usual) out.push({ kind: "pause", ms: breathAfter(state.last ?? "", mood, usual) });
        out.push({ kind: "speech", text: it.text, mood, ...(rate !== 1 ? { rate } : {}) });
      }
      state.last = it.text;
      state.mood = mood;
    }
  }
  return out;
}

/** What the AI is told when this voice will say its reply. */
export const MOOD_GUIDE = `Your reply is said by a voice that can change its tone. Start a sentence with {excited}, {gentle}, {serious}, {curious}, {warm} or {calm} when that's how a person would say it, given how they feel and what you're telling them; change it when the content changes, and leave plain facts without one. If they sound low, be gentle; if they share good news, be pleased with them first. {pause 300} makes a short silence and {breath} or {sigh} fits before something hard. Cues are never spoken or shown.
- The voice leans on the end of a sentence, so put the word that matters most last ("The cheapest one is the Kmart one" rather than "Kmart has the cheapest one").
- Vary the rhythm: a very short sentence, then a longer one.`;
