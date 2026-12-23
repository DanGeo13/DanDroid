/**
 * A pace that moves inside each sentence, the way a person's does: some words are hurried, some are given room, and it's
 * never the same twice. The voice makes the whole sentence first (so its tune stays in one piece) and the app then
 * bends the speed along this plan (SpeechPlayer.kt). The voice itself doesn't change. Plain code: no AI call.
 *
 * The speed chosen in Settings stays the average. Figures are never hurried.
 */
import type { PlayItem } from "./speech-style.ts";

export type PaceVariety = "even" | "natural" | "lively";
export const PACE_VARIETIES = ["even", "natural", "lively"] as const;
/** [how far through the phrase (0 to 1), speed there (1 = the usual)] */
export type PacePoint = [number, number];

const SETTINGS = {
  natural: { spread: 0.1, lo: 0.82, hi: 1.24, drift: 0.035 },
  lively: { spread: 0.17, lo: 0.74, hi: 1.38, drift: 0.06 },
};

/** Little words people run through. */
const LITTLE = new Set("a an the and or but of to in on at for from with by as is are was were be been it it's its i i'm i've i'll you you're you've you'll your we we're they he she that that's this there there's so if then than just can could would will do does did have has had my our me".split(" "));
/** Words that carry the meaning of a sentence, so they're given room. */
const HEAVY = /^(?:not|never|no|only|really|actually|exactly|careful|important|today|tonight|tomorrow|free|sorry|best|worst|cheapest|instead|don't|can't|won't|isn't)$/;
const NUMBER = /^(?:zero|oh|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|(?:thir|four|fif|six|seven|eigh|nine)teen|(?:twen|thir|for|fif|six|seven|eigh|nine)ty|hundred|thousand|million|dollars?|cents?|percent|o'clock|first|second|third|point|a\.?m|p\.?m|january|february|march|april|june|july|august|september|october|november|december|(?:mon|tues|wednes|thurs|fri|satur|sun)day)$/;
export const isFigure = (w: string) => /\d/.test(w) || w.split("-").some((x) => NUMBER.test(x));

/** Roughly how long a word takes to say, in syllables. */
const lengthOf = (w: string) => (/\d/.test(w) ? w.replace(/\D/g, "").length * 1.5 : Math.max(1, (w.replace(/e$/, "").match(/[aeiouy]+/g) ?? []).length)) + 0.5;

/** A random number that's usually small and sometimes not (bell curve). */
const wobble = (rnd: () => number) => Math.sqrt(-2 * Math.log(1 - Math.min(0.9999, rnd()))) * Math.cos(2 * Math.PI * rnd());

/** The plan for one phrase: a few points the app joins up smoothly. Empty = one steady speed. */
export function paceCurve(text: string, variety: PaceVariety = "natural", rnd: () => number = Math.random): PacePoint[] {
  if (variety === "even") return [];
  const o = SETTINGS[variety];
  const words = text.split(/\s+/).filter((w) => /[A-Za-z0-9]/.test(w)).map((raw) => {
    const w = raw.toLowerCase().replace(/[\u2018\u2019]/g, "'").replace(/^[^a-z0-9]+|[^a-z0-9]+$/g, "");
    return { w, figure: isFigure(w), stop: /[,;:.!?]["')\]]*$/.test(raw), long: lengthOf(w) };
  });
  if (!words.length) return [];
  const clamp = (v: number) => Math.min(o.hi, Math.max(o.lo, v));
  // The whole phrase is a touch quicker or slower than the one before it.
  const drift = Math.exp(o.drift * Math.max(-2, Math.min(2, wobble(rnd))));
  if (words.length < 4) return [[0, Math.round(drift * 1000) / 1000]];

  // Bursts of one to five words, of no regular length, each at its own speed.
  const speeds: number[] = [];
  let left = 0;
  let burst = 0;
  for (const x of words) {
    if (left <= 0) {
      left = 1 + Math.floor(rnd() * 5);
      // Partly carried on from the last burst, so it wanders rather than bouncing up and down.
      burst = 0.25 * burst + wobble(rnd);
    }
    // What the word does in the sentence leans the odds; chance decides the rest.
    const lean = x.figure ? -0.7 : HEAVY.test(x.w) ? -0.9 * rnd() : LITTLE.has(x.w) ? 0.8 * rnd() : -0.4 * rnd();
    speeds.push(Math.exp(o.spread * (burst + lean)));
    left = x.stop ? 0 : left - 1;
  }
  // The average stays what was chosen in Settings.
  const time = words.reduce((n, x) => n + x.long, 0);
  const spent = words.reduce((n, x, i) => n + x.long / speeds[i], 0);
  const level = (spent / time) * drift;
  const out: PacePoint[] = [];
  let at = 0;
  words.forEach((x, i) => {
    const v = clamp(speeds[i] * level);
    out.push([Math.round(((at + x.long / 2) / time) * 1000) / 1000, Math.round((x.figure ? Math.min(v, 1) : v) * 1000) / 1000]);
    at += x.long;
  });
  return out;
}

/** What to play, with a pace plan for each phrase and breaths that aren't all the same length. */
export function withPace<T extends PlayItem>(items: T[], variety: PaceVariety, rnd: () => number = Math.random): (T & { pace?: PacePoint[] })[] {
  if (variety === "even") return items;
  return items.map((it) => {
    if (it.kind === "pause") return { ...it, ms: Math.round(it.ms * (0.8 + 0.45 * rnd())) };
    if (it.kind !== "speech") return it;
    const pace = paceCurve(it.text, variety, rnd);
    return pace.length ? { ...it, pace } : it;
  });
}
