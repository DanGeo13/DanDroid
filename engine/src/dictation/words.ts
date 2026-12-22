/** "Words I use": names, places and school words, so dictation hears and spells them right. The list is kept on this phone. */
import { collection } from "../store.ts";
import { emit } from "../events.ts";
import { looksLikeCode, looksSecret } from "../audit.ts";
import { listBots } from "../bots.ts";
import { listPlaces } from "../places.ts";
import { listItems } from "../reply-desk.ts";
import { settings } from "../settings.ts";
import { choose, ORDINARY, tidy, type OwnWord } from "./tidy.ts";

export const MAX_WORDS = 200;
/** The phone's recognizer takes about this many hints. */
export const MAX_HINTS = 100;
const store = collection<{ words: OwnWord[]; declined: string[] }>("dictation-words", { words: [], declined: [] });

/** Everyday words the phone hears all the time: turning one of these into a name would spoil ordinary sentences. */
const COMMON = new Set("a about after again all also always am an and any are as ask at away back be because been before being best better big but by call came can come could day days did do does done down each eat eight email even ever every far few find first five for four from get give go going good got great had has have he hello help her here hers hey hi him his home hour hours how i if in into is it its job just keep kids know last late left less let like list little long look lot made make man many me meet meeting message mine minute minutes more morning most mum dad much must my name need never new next night nine no not now of off ok okay old on once one only open or other our ours out over own people place please put read really right said same saw say school see send seven she should six so some son soon still stop such sure take talk tell ten text than thank thanks that the their them then there these they thing things think this those three time to today tomorrow tonight too two under until up us use very wait want was way we week well went were what when where which while who why will with work would write year yes yesterday yet you your yours sun see sea mail male there here hear two to too know no one won right write".split(" "));
const ALLOWED = /^[A-Za-z0-9\u00C0-\u024F][A-Za-z0-9\u00C0-\u024F '’.&-]{0,59}$/;

export class WordError extends Error {}
const clean = (v: unknown) => String(v ?? "").replace(/\s+/g, " ").trim();

/** Why this can't be on the list, or null. */
function problem(word: string): string | null {
  if (!word) return "Type a word or name first.";
  if (!ALLOWED.test(word) || word.split(" ").length > 5) return "Use a name or a few words, up to 60 letters.";
  if (!/[A-Za-z\u00C0-\u024F]/.test(word)) return "A word needs at least one letter.";
  if (looksSecret(word) || looksLikeCode(word)) return "That looks like a code or password, so it can't go on this list.";
  return null;
}

/** True when "often heard as" is safe: not just everyday words, a number, or the word itself. */
export function safeHeardAs(heard: string, word: string): boolean {
  const h = heard.toLowerCase();
  return !problem(heard) && !/^\d/.test(h) && h !== word.toLowerCase() && !h.split(" ").every((w) => COMMON.has(w) || w.length < 2);
}

function check(input: any): OwnWord {
  const word = clean(input?.word);
  const bad = problem(word);
  if (bad) throw new WordError(bad);
  const heardAs = [...new Set((Array.isArray(input?.heardAs) ? input.heardAs : []).map(clean).filter(Boolean) as string[])].slice(0, 5);
  const unsafe = heardAs.find((h) => !safeHeardAs(h, word));
  if (unsafe) throw new WordError(`“${unsafe}” is too common to always become “${word}”. Leave “often heard as” empty and the phone will still listen for ${word}.`);
  return heardAs.length ? { word, heardAs } : { word };
}

export const listWords = () => store.get().words;
const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

/** Adds a word, or changes one that is already there. */
export function putWord(input: any): OwnWord {
  const next = check(input);
  store.update((s) => {
    const old = s.words.find((w) => same(w.word, next.word));
    if (old) {
      old.word = next.word;
      const all = [...new Set([...(input?.replace ? [] : old.heardAs ?? []), ...(next.heardAs ?? [])])].slice(0, 5);
      if (all.length) old.heardAs = all;
      else delete old.heardAs;
    } else {
      if (s.words.length >= MAX_WORDS) throw new WordError(`The list is full (${MAX_WORDS} words). Remove one first.`);
      s.words.push(next);
    }
  });
  emit("settings.changed");
  return next;
}
export function removeWord(word: string) {
  store.update((s) => void (s.words = s.words.filter((w) => !same(w.word, clean(word)))));
  emit("settings.changed");
}

/** Names DanDroid already holds (places, bots, pronunciations, people in Reply Desk). Only suggested, never added by itself. */
export function suggestions(max = 12): string[] {
  const found = [
    ...listPlaces().map((p) => p.name),
    ...(settings().voice.pronunciations ?? []).map((p) => p.from),
    ...listBots().filter((b) => !b.hidden).map((b) => b.name),
    ...listItems({ status: "all" }).slice(0, 200).map((x) => x.sender.replace(/<[^>]*>/g, "").replace(/["(].*$/, "")),
  ].map(clean);
  const seen = new Set(listWords().map((w) => w.word.toLowerCase()));
  const out: string[] = [];
  for (const f of found) {
    const k = f.toLowerCase();
    if (seen.has(k) || problem(f) || f.split(" ").length > 3 || /\d|\./.test(f) || !/^[A-Z\u00C0-\u00DE]/.test(f) || /no.?reply|notification|support|team|service|newsletter/i.test(f) || k.split(" ").every((w) => COMMON.has(w) || ORDINARY.has(w))) continue;
    seen.add(k);
    out.push(f);
    if (out.length >= max) break;
  }
  return out;
}

/** The words given to the phone's speech service as hints. That can be Google's, which may work online; they go nowhere else. */
export const hints = () => listWords().slice(-MAX_HINTS).map((w) => w.word);

export interface HeardWords {
  text?: string;
  guesses?: unknown;
  scores?: unknown;
}
/** What was meant, from what the phone heard. Older apps send only `text`. */
export function understand(h: HeardWords): string {
  const guesses = Array.isArray(h.guesses) ? h.guesses.filter((g): g is string => typeof g === "string").map((g) => g.slice(0, 10_000)) : [];
  const scores = Array.isArray(h.scores) ? h.scores.map(Number) : undefined;
  const words = listWords();
  return tidy(guesses.length ? choose(guesses, scores?.every(Number.isFinite) ? scores : undefined, words) : String(h.text ?? ""), words);
}

/** One word or name you fixed after dictating: what to offer to remember, or null when the change was anything else. */
export function fixedWord(before: string, after: string): { word: string; heardAs?: string } | null {
  const split = (s: string) => clean(s).split(" ").filter(Boolean);
  const strip = (s: string) => s.replace(/^[^A-Za-z0-9\u00C0-\u024F]+|[^A-Za-z0-9\u00C0-\u024F]+$/g, "");
  const a = split(before), b = split(after);
  let i = 0, j = 0;
  while (i < a.length && i < b.length && a[i] === b[i]) i++;
  while (j < a.length - i && j < b.length - i && a[a.length - 1 - j] === b[b.length - 1 - j]) j++;
  const was = a.slice(i, a.length - j), now = b.slice(i, b.length - j);
  if (!was.length || !now.length || was.length > 3 || now.length > 2 || a.length < 2) return null;
  const heard = strip(was.join(" ")), word = strip(now.join(" "));
  // Names and special words only: a changed number, day, time or everyday word is an ordinary edit.
  if (!heard || problem(word) || /\d/.test(word + heard) || word.length < 3 || heard.toLowerCase() === word.toLowerCase()) return null;
  if (word.toLowerCase().split(" ").some((w) => COMMON.has(w)) || /^(?:mon|tues|wednes|thurs|fri|satur|sun)day$/i.test(word)) return null;
  if (!/[A-Z\u00C0-\u00DE]/.test(word)) return null;
  const s = store.get();
  if (s.declined.includes(word.toLowerCase())) return null;
  const old = s.words.find((w) => same(w.word, word));
  const heardAs = safeHeardAs(heard, word) ? heard : undefined;
  if (old && (!heardAs || old.heardAs?.some((h) => same(h, heardAs)))) return null;
  return heardAs ? { word, heardAs } : { word };
}
/** "No" to remembering a word: it isn't offered again. */
export function decline(word: string) {
  store.update((s) => void (s.declined = [...new Set([...s.declined, clean(word).toLowerCase()])].slice(-300)));
}
