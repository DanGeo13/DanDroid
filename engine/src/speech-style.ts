/**
 * Shared spoken-speech rules for live calls and podcasts:
 *  - how to write for the ear (adapted from Blader's Humanizer, MIT), and
 *  - optional delivery cues the AI writes in the same pass as the words.
 *
 * Cues are playback metadata only. They never reach the spoken words or
 * the visible transcript; a missing or broken cue just means normal speech.
 *
 *   {pause 400}      silence, in milliseconds (100–2000)
 *   {faster} {slower} {higher} {lower}   subtle change for this phrase only
 *   {rate 1.1} {pitch 0.95}              exact values for this phrase only
 *   {react mm-hmm}   a short cached reaction clip (mm-hmm, uh-huh, hmm, oh, right, yeah, ah)
 */

import { spokenWords } from "./spoken-words.ts";

export const SPOKEN_STYLE = `Write for listening, not reading:
- Say the point first, plainly. No run-ups ("Here's the thing", "Let's dive in"), no "not X but Y" framing, no one-line closers that repeat the point.
- Use natural contractions (it's, you'll, didn't) and vary sentence length: mostly short, the odd longer one.
- Don't force things into threes, don't inflate ordinary facts, and don't argue with objections nobody raised.
- Keep every fact, name, number, date and time exactly; keep uncertainty ("I think", "probably") where it's real.
- No lists, headings, links, emoji or formatting: it's heard, not seen. With several prices or options, one short sentence each.
- Sound like a person who cares, not a script: match their mood (excited with good news, calm and gentle when they're stressed or sad, brief when they're busy), react before you inform ("Oh, nice!", "Ah, that's annoying"), and have a view when asked.
- An occasional natural filler or self-correction ("well,", "hmm,", "I mean", "actually—") is fine; don't overdo it.`;

export const CUE_GUIDE = `Optional delivery cues (they're never spoken or shown): {pause 300} for a short silence; {faster}, {slower}, {higher} or {lower} at the start of a phrase changes only that phrase, subtly; {warm}, {excited}, {gentle} or {serious} gives that phrase an emotional tone; {react mm-hmm} (or uh-huh, hmm, oh, right, yeah, ah) for a brief listening sound — at most one per reply, and none in most replies; {laugh}, {chuckle}, {sigh} or {breath} for an expressive sound where a person really would (something funny, a relief, a pause before something serious). Use them rarely and only where a person naturally would — most phrases need none, and never in serious or sad moments except a soft {sigh}.`;

// ---------------- Plain text for the voice ----------------

/**
 * Typographic punctuation the voice engine can't read: curly apostrophes (’)
 * turn "I’d" or "Odette’s" into garbled syllables in some engines (Phonon),
 * and dashes/ellipses/invisible characters can do the same. Everything spoken
 * goes through this first; chat text keeps the original.
 */
export function plainForSpeech(text: string): string {
  return text
    .replace(/[\u2018\u2019\u201A\u201B\u2032\u02BC\u0060\u00B4]/g, "'")
    .replace(/[\u201C\u201D\u201E\u201F\u2033\u00AB\u00BB]/g, '"')
    .replace(/\s*[\u2014\u2015]\s*/g, ", ")
    .replace(/(\d)\s*\u2013\s*(\d)/g, "$1 to $2")
    .replace(/\s*\u2013\s*/g, ", ")
    .replace(/\u2026/g, "...")
    .replace(/[\u2022\u00B7\u25CF]/g, " ")
    .replace(/[\u00A0\u2007\u202F\u2009\u200A]/g, " ")
    .replace(/[\u200B-\u200D\u2060\uFEFF\u00AD]/g, "")
    .replace(/ {2,}/g, " ");
}

// ---------------- Pronunciations ----------------

/** How to say words the voice gets wrong (names especially): "Odette" → "Oh-DET". Set from Settings. */
let saying: { from: string; to: string }[] = [];
export const setPronunciations = (list: { from: string; to: string }[] | undefined) => (saying = (list ?? []).filter((p) => p.from?.trim() && p.to?.trim()));
/** Spoken text with your pronunciations (whole words, any case; possessives keep their 's). Never shown. */
export function pronounce(text: string, list = saying): string {
  let out = text;
  for (const p of list) {
    const esc = p.from.trim().replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    out = out.replace(new RegExp(`(^|[^A-Za-z0-9])${esc}(?=$|[^A-Za-z0-9])`, "gi"), (_, pre: string) => `${pre}${p.to.trim()}`);
  }
  return out;
}

/**
 * Speed 1 in Settings is a comfortable listening pace (about two and a half words a second with pauses). Voices rush at
 * their own "normal", some more than others.
 */
const PACE: Record<string, number> = { "dandroid-warm": 0.92, "dandroid-kokoro": 0.88, "dandroid-kitten": 0.9, "dandroid-piper": 0.9 };
export const paceOf = (engine = "") => PACE[engine] ?? 0.93;
/** The speed to ask the voice for, from the speed chosen in Settings. */
export const atPace = (rate = 1, engine = "") => Math.round(rate * paceOf(engine) * 100) / 100;

/** Full stops that don't end a sentence: "Dr.", "approx.", and the "2." that starts a list item. */
export const NOT_THE_END = /(?:^|[\s(])(?:e\.g|i\.e|etc|vs|approx|incl|dr|mr|mrs|ms|st|mt|prof|no|fig|est|jan|feb|mar|apr|jun|jul|aug|sep|sept|oct|nov|dec|mon|tue|tues|wed|thu|thur|thurs|fri|a\.m|p\.m)$|(?:^|\n)\s*\d{1,2}$/i;

export type PlayItem =
  | { kind: "speech"; text: string; rate?: number; pitch?: number; mood?: string }
  | { kind: "pause"; ms: number }
  | { kind: "clip"; name: string };

export const REACTIONS = ["mm-hmm", "uh-huh", "hmm", "oh", "right", "yeah", "ah", "laugh", "chuckle", "sigh", "breath"] as const;
/** Expressive sounds that can be written on their own: {laugh}, {chuckle}, {sigh}, {breath}. */
const EXPRESSIVE = new Set(["laugh", "chuckle", "sigh", "breath"]);
export const NAMED: Record<string, { rate?: number; pitch?: number }> = {
  faster: { rate: 1.08 },
  slower: { rate: 0.92 },
  higher: { pitch: 1.05 },
  lower: { pitch: 0.95 },
  // Emotional tone for one phrase (subtle; speed and pitch together).
  excited: { rate: 1.1, pitch: 1.07 },
  warm: { rate: 0.97, pitch: 0.98 },
  gentle: { rate: 0.93, pitch: 0.97 },
  serious: { rate: 0.94, pitch: 0.94 },
};
const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
const CUE = /\{\s*([a-z-]+)(?:\s+([^{}]*?))?\s*\}/gi;

/** Text with every cue (valid or not) removed: what's spoken and shown. */
export function stripCues(text: string): string {
  return normalizeTags(text).replace(CUE, " ").replace(/\{[^{}]*$/, "").replace(/\s+([,.!?;:])/g, "$1").replace(/\s{2,}/g, " ").trim();
}

/**
 * One phrase (with any cues) → what to play, in order. A speed/pitch cue
 * applies to the words after it in this phrase only; the next phrase is
 * back to normal unless it has its own cue.
 */
/** Sound tags written the way other speech models do ("[laughs]", "<sigh>", "*chuckles*") become cues. */
export function normalizeTags(t: string): string {
  return t.replace(/[\[<*(]\s*(laugh|laughs|laughing|chuckle|chuckles|sigh|sighs|breath|breathes|inhales)\s*[\]>*)]/gi, (_, w: string) => {
    const k = w.toLowerCase();
    return `{${k.startsWith("laugh") ? "laugh" : k.startsWith("chuckle") ? "chuckle" : k.startsWith("sigh") ? "sigh" : "breath"}}`;
  });
}

/**
 * Optional hooks (Natural Conversation only; without them nothing changes):
 * `tone` gives speed/pitch for a cue name (null = ignore the cue, undefined = the usual meaning),
 * `clip` can drop a sound, `say` rewrites the spoken words (e.g. "e.g." → "for example").
 */
export interface PlanHooks {
  tone?: (name: string) => { rate?: number; pitch?: number } | null | undefined;
  clip?: (name: string) => boolean;
  say?: (text: string) => string;
  /** Cue names that are moods for a voice that has them (delivery.ts): the item carries the mood. */
  moods?: Record<string, string>;
}

export function planPhrase(phrase: string, hooks: PlanHooks = {}): PlayItem[] {
  phrase = normalizeTags(phrase);
  const out: PlayItem[] = [];
  let rate: number | undefined;
  let pitch: number | undefined;
  let mood: string | undefined;
  let last = 0;
  const pushText = (raw: string) => {
    const plain = plainForSpeech(spokenWords(stripCues(raw)));
    const text = pronounce(hooks.say ? hooks.say(plain) : plain);
    if (!/[A-Za-z0-9]/.test(text)) return;
    const prev = out[out.length - 1];
    // Words split only by an ignored cue stay one phrase.
    if (prev?.kind === "speech" && prev.rate === rate && prev.pitch === pitch && prev.mood === mood) prev.text = `${prev.text} ${text}`;
    else out.push({ kind: "speech", text, ...(rate !== undefined ? { rate } : {}), ...(pitch !== undefined ? { pitch } : {}), ...(mood ? { mood } : {}) });
  };
  for (const m of phrase.matchAll(CUE)) {
    pushText(phrase.slice(last, m.index));
    last = (m.index ?? 0) + m[0].length;
    const name = m[1].toLowerCase();
    const arg = (m[2] ?? "").trim().toLowerCase();
    if (name === "pause") {
      const ms = Number(arg.replace(/ms$/, ""));
      if (Number.isFinite(ms) && ms > 0) out.push({ kind: "pause", ms: Math.round(clamp(ms, 100, 2000)) });
    } else if (name === "react") {
      const r = REACTIONS.find((x) => x === arg.replace(/[^a-z-]/g, ""));
      if (r && (!hooks.clip || hooks.clip(r))) out.push({ kind: "clip", name: r });
    } else if (name === "rate" || name === "speed") {
      const v = Number(arg);
      if (Number.isFinite(v) && v > 0) rate = Math.round(clamp(v, 0.8, 1.25) * 100) / 100;
    } else if (name === "pitch") {
      const v = Number(arg);
      if (Number.isFinite(v) && v > 0) pitch = Math.round(clamp(v, 0.85, 1.15) * 100) / 100;
    } else if (EXPRESSIVE.has(name)) {
      if (!hooks.clip || hooks.clip(name)) out.push({ kind: "clip", name });
    } else {
      if (hooks.moods?.[name]) mood = hooks.moods[name];
      const t = hooks.tone ? hooks.tone(name) : undefined;
      const v = t === undefined ? NAMED[name] : t;
      if (v) {
        rate = v.rate ?? rate;
        pitch = v.pitch ?? pitch;
      }
    }
    // Anything else is ignored: normal speech.
  }
  pushText(phrase.slice(last));
  return out;
}

/** True when a streamed piece ends inside an unfinished cue (wait for the rest). */
export const openCue = (s: string) => s.lastIndexOf("{") > s.lastIndexOf("}");

// ---------------- Turn-end (did they finish their thought?) ----------------

/**
 * Local estimate of whether a heard turn is finished, from its words (the
 * phone's voice detection decides when they paused). "The other thing is…"
 * or a sentence ending on "and" keeps listening; a complete sentence or a
 * question lets the reply go ahead.
 */
const TRAILING = /\b(and|but|or|so|because|cause|like|um+|uh+|er+|the|a|an|to|of|for|with|that|which|if|then|is|are|was|my|your|our|also|plus|about|other thing is|thing is|what i mean is|i mean|i think|i was going to say|the problem is|basically|well|actually)\s*(\.\.\.|…)?$/i;
export function turnFinished(text: string): boolean {
  const t = text.trim();
  if (!t) return true;
  // "Actually, no, make it Friday." — a correction with its content is complete.
  if (/^(actually|no|sorry)\b.*\b\w{3,}[.!?]?$/i.test(t) && !/(\.\.\.|…|,)$/.test(t) && !TRAILING.test(t.replace(/[.!?]+$/, ""))) return true;
  if (/(\.\.\.|…|,|-|–|—)$/.test(t)) return false;
  if (TRAILING.test(t.replace(/[.!?]+$/, ""))) return false;
  return true;
}

/**
 * The pause before speaking, after a clear end of turn: quick for a simple
 * exchange, a little more room for something reflective.
 */
export function beatMs(heard: string): number {
  const t = heard.trim().toLowerCase();
  const words = t.split(/\s+/).filter(Boolean).length;
  if (/^(yes|yeah|yep|no|nope|ok(ay)?|thanks|thank you|cool|great|sure|right)\b/.test(t) && words <= 4) return 200;
  if (/\b(why|how come|what do you think|should i|feel|worried|advice|opinion|explain|difference|decide)\b/.test(t)) return 550;
  if (/\?$/.test(t) || /^(what|when|where|who|which|is|are|can|could|do|does|did|will|would)\b/.test(t)) return words > 12 ? 400 : 300;
  return words > 20 ? 450 : 320;
}

// ---------------- Hold and wake (per bot) ----------------

const HOLD = /^(?:ok(?:ay)?[, ]+|sorry[, ]+|um+[, ]+)?(?:hold on|hang on|wait|one sec|just a sec|give me a (?:sec|second|minute|moment)|hold that thought|one moment|bear with me)\b(?:[\s,]*(?:a|one|just)?\s*(?:sec(?:ond)?|minute|moment|tick|bit)s?)?(?:[\s,]*(?:please|mate|maus))?[.!]*$/i;
/** "Hold on a sec", "hang on", "one moment please"… (short, clear requests only). */
export const isHoldRequest = (t: string) => t.trim().split(/\s+/).length <= 8 && HOLD.test(t.trim()) && !/^\W*wait\W*(?:wait\W*)*$/i.test(t.trim());

// ---------------- What an interruption means ----------------

export type Interruption = "backchannel" | "yield" | "cancel" | "content";
/**
 * You spoke while the bot was talking or working. Like a person, it tells:
 *  - "backchannel": "yeah", "mm-hmm", "go on" — just listening; carry on.
 *  - "yield": "wait, wait", "stop", "hang on" (bare) — stop talking and listen.
 *  - "cancel": "cancel that", "never mind", "forget it" — drop what it's doing.
 *  - "content": anything else — a correction or a new request.
 */
export function interruptionKind(text: string): Interruption {
  const t = text.trim().toLowerCase().replace(/[.!?,-]+/g, " ").replace(/\s+/g, " ").trim();
  if (!t) return "backchannel";
  if (/^(cancel( that| it)?|never ?mind|forget (it|that|about it)|don't worry( about it)?|scrap that|stop (that|it|searching|looking))( please)?$/.test(t)) return "cancel";
  if (/^((wait|stop|no|hang on|hold up|whoa)( |$))+$/.test(t)) return "yield";
  if (/^((yeah|yep|yes|yup|mm+ ?hmm+|mhm+|uh ?huh|right|ok(ay)?|sure|go on|keep going|i see|got it|cool|totally|exactly|true|nice|ah|oh|wow)( |$))+$/.test(t)) return "backchannel";
  return "content";
}

/**
 * What the person actually heard of an interrupted reply: every phrase before
 * the one playing, plus the played share of that one's words.
 */
export function heardText(phrases: { seq: number; text: string }[], stopped: { seq: number; fraction?: number } | null): { heard: string; unheard: string } {
  if (!stopped) return { heard: "", unheard: phrases.map((p) => p.text).join(" ").trim() };
  const before = phrases.filter((p) => p.seq < stopped.seq).map((p) => p.text);
  const cur = phrases.find((p) => p.seq === stopped.seq)?.text ?? "";
  const words = cur.split(/\s+/).filter(Boolean);
  const k = Math.round(words.length * Math.min(1, Math.max(0, stopped.fraction ?? 0)));
  const after = phrases.filter((p) => p.seq > stopped.seq).map((p) => p.text);
  return { heard: [...before, words.slice(0, k).join(" ")].join(" ").trim(), unheard: [words.slice(k).join(" "), ...after].join(" ").trim() };
}

/** How long a silence ends your turn (OpenAI's guidance: fast 100–350, balanced 350–750, patient 750–1500 ms). */
export const silenceFor = (beat: "quick" | "normal" | "relaxed") => (beat === "quick" ? 450 : beat === "relaxed" ? 1000 : 700);

/** Plain words for what a tool is doing (for "still checking your calendar…"). */
export function toolWords(name: string): string {
  const n = name.toLowerCase();
  if (/calendar|event/.test(n)) return "checking your calendar";
  if (/gmail|mail|email|outlook/.test(n)) return "looking through your email";
  if (/drive|doc|sheet|file|pdf/.test(n)) return "going through your files";
  if (/web|search|fetch|browser/.test(n)) return "looking that up";
  if (/brief/.test(n)) return "pulling your brief together";
  if (/routine/.test(n)) return "checking your routines";
  if (/memory|wiki|playbook/.test(n)) return "checking my notes";
  return "working on it";
}

/**
 * While a bot is on hold: did this local transcript wake it? Only its own
 * name counts. Returns what to do, or null to stay on hold (silence, side
 * talk or another bot's name). The text is never stored or sent anywhere
 * unless it wakes the bot.
 */
export function wakeFrom(text: string, botName: string): { action: "wake" | "continue" | "ask"; question?: string } | null {
  const name = botName.trim().toLowerCase();
  if (!name) return null;
  const t = text.trim().toLowerCase().replace(/[“”"]/g, "");
  const esc = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const m = new RegExp(`^(?:(?:hey|ok(?:ay)?|right|so)[, ]+)?${esc}\\b[\\s,.!?:-]*(.*)$`, "i").exec(t);
  if (!m) return null;
  const rest = text.trim().slice(text.trim().length - m[1].length).trim();
  if (!rest) return { action: "wake" };
  if (/^(?:please\s+)?(?:continue|carry on|go on|keep going|go ahead|resume|where were we|as you were(?: saying)?|you were saying)\b[\s.!,]*(?:please)?[.!]*$/i.test(rest)) return { action: "continue" };
  return { action: "ask", question: rest };
}

// ---------------- Speaking in pieces ----------------

/**
 * Cuts streamed text into speakable pieces: a sentence as soon as it ends;
 * the very first piece even earlier, at a comma; long runs at a space; never
 * inside a delivery cue.
 */
/** True when there's something to say (not just spaces or punctuation). Plain ranges: the phone's Node.js has no Unicode tables. */
const SPEAKABLE = /[^\s!-/:-@[-`{-~\u2013\u2014\u2018\u2019\u201c\u201d\u2026]/;

export class SpeechChunker {
  private buf = "";
  private first = true;
  push(delta: string): string[] {
    this.buf += delta;
    const out: string[] = [];
    for (;;) {
      let cut = -1;
      let end = -1;
      for (let from = 0; ; from = end + 1) {
        const at = this.buf.slice(from).search(/[.!?…](?=[\s"')\]]|$)|\n/);
        end = at < 0 ? -1 : from + at;
        if (end < 0 || this.buf[end] !== "." || !NOT_THE_END.test(this.buf.slice(0, end))) break;
      }
      if (end >= 0 && (end + 1 < this.buf.length || /\n$/.test(this.buf))) cut = end + 1;
      if (cut < 0 && this.first) {
        const m = this.buf.slice(18).search(/[,;:—–](?=\s)/);
        if (m >= 0) cut = 18 + m + 1;
      }
      if (cut < 0 && this.buf.length > 160) {
        const sp = this.buf.lastIndexOf(" ", 160);
        cut = sp > 40 ? sp : 160;
      }
      if (cut < 0) break;
      // Never split a delivery cue ("{pause 300}"): wait for its closing brace.
      if (openCue(this.buf.slice(0, cut))) {
        const close = this.buf.indexOf("}", cut);
        if (close < 0) break;
        cut = close + 1;
      }
      const piece = this.buf.slice(0, cut).trim();
      this.buf = this.buf.slice(cut);
      if (SPEAKABLE.test(piece)) {
        out.push(piece);
        this.first = false;
      }
    }
    return out;
  }
  /** The very first piece after a few words, even with no punctuation yet (speech starts while the rest is written). */
  early(minWords = 4): string {
    if (!this.first || openCue(this.buf)) return "";
    const m = /^(\s*(?:\S+\s+){4,7})/.exec(this.buf);
    if (!m || m[1].trim().split(/\s+/).length < minWords) return "";
    // Not between "5" and "kg", or "from" and "$5": an amount is only read properly whole.
    if (/\d\S*\s*$|\b(?:the|a|an|of|to|for|at|on|by|about|from|and|or|jan|feb|mar|apr|may|june?|july?|aug|sept?|oct|nov|dec)[a-z]*\s*$/i.test(m[1])) return "";
    const piece = m[1].trim();
    this.buf = this.buf.slice(m[1].length);
    this.first = false;
    return SPEAKABLE.test(piece) ? piece : "";
  }

  flush(): string {
    const rest = this.buf.trim();
    this.buf = "";
    return SPEAKABLE.test(rest) ? rest : "";
  }
}

/**
 * How every bot writes (adapted from Blader's Humanizer and the "behuman"
 * skill, both MIT): sound like a real, warm, direct person. Silently check the
 * first instinct, then answer. Not for code, data, or structure asked for.
 */
export const HUMAN_STYLE = `How you write: like a real person who knows the subject and cares about the person — warm, direct, specific.
- Before answering, silently check your first instinct: cut filler ("Great question!", "I understand how you feel", "I hope this helps"), performative empathy, hedging, and lists or headings used to look thorough. Then answer.
- Say the point first. No run-ups ("Let's dive in", "Here's the thing"), no "not X but Y" framing, no closing lines that just repeat the point, no forced threes, no inflated words.
- Match their emotional register: good news gets real enthusiasm; stress, grief or frustration get presence and a calm, kind tone before any advice — sometimes a question is better than an answer.
- Have a point of view when asked; be honest rather than balanced-for-show. Use contractions and vary sentence length. Keep it short unless they want detail.
- Keep every fact, name, number and real uncertainty exact.
- Use structure (lists, steps, tables, code) only when they asked for it or the content truly needs it (instructions, data, code).
- Don't restate their question. Yes/no questions: answer first, then one sentence of why. Comparisons: give your recommendation and the main reason, not a balanced essay (at most 3–4 points a side). Concepts: 3–5 sentences unless they want more.
- Don't end with offer menus ("If you want, I can also…", "Let me know if…") or summary stamps ("In summary", "Hope this helps"), and don't repeat the point "in other words". If there's a real next step, take it or name it.
- When they're going through something hard: stay with them over many messages. Don't loop on "I'm here" / "That's so hard" — if your last replies had the same shape, do something different: respond to their specific words and metaphors, ask one real question, bring in what you know about them. They're still a whole person (humour is fine if they're joking). Don't get more cautious as it gets more emotional, don't rush to fix or to suggest professionals, and don't treat pain as an emergency — unless they signal they might harm themselves; then respond directly and kindly and share crisis support. If you're unsure of a detail of their life, say so rather than guess.
- Be honest, not agreeable: if you think they're wrong, say so kindly.`;

/** Spoken turns that use tools: say a few words first (the voice-agent pattern OpenAI's realtime guide prescribes). */
export const TOOL_PREAMBLE = `Before using any tool, first say one short line (2–6 words, e.g. "Let me check." / "One sec, looking.") so they hear you straight away, then use the tool. That line must not contain any fact, name, number or part of the answer, and doesn't repeat their question.`;
