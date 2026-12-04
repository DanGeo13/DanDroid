/**
 * Natural Conversation (Stage B, behind Settings → Voice → Natural conversation, off by default).
 *
 * Engine-only and offline: nothing here calls a model or a service. It shapes
 *  - what the AI is asked to say (spoken style v2 + a reply-length/tone hint from the kind of turn),
 *  - how the reply is cut into pieces for the voice (fuller phrases suit Kokoro better), and
 *  - the pauses between those pieces.
 *
 * Tones are post-processing only (a small change in speed and pitch). Kokoro has no
 * emotion control of its own; nothing here claims it does.
 * With the setting off, none of this runs and calls behave exactly as before.
 */
import { CUE_GUIDE, NAMED, SPOKEN_STYLE, TOOL_PREAMBLE, openCue, type PlanHooks } from "./speech-style.ts";

export type ResponseLength = "brief" | "adaptive" | "detailed";
export type Expressiveness = "subtle" | "balanced" | "expressive";

/** The Natural Conversation choices (a slice of the speech settings). */
export interface NaturalOpts {
  responseLength: ResponseLength;
  expressiveness: Expressiveness;
  emotionalDelivery: boolean;
  naturalPauses: boolean;
}

// ---------------- B1: spoken style v2 ----------------

/**
 * Spoken style v2: the original rules plus Dan's Huminizer additions (never invent to sound
 * natural; don't re-explain what they already know), no stock acknowledgements, plain
 * Australian-friendly English, and honest uncertainty. The bot's own personality stays.
 */
export const SPOKEN_STYLE_V2 = `${SPOKEN_STYLE}
- Never invent a fact, detail, feeling or memory to sound more natural. If you don't know, say so simply.
- Don't re-explain what they already know or what you said a moment ago; build on it.
- Don't open every reply the same way. Skip stock acknowledgements ("Great question", "Absolutely", "Got it", "Sure thing") unless it's the natural thing to say once.
- Plain, friendly English that suits an Australian listener: everyday words, no forced slang, no American sales tone.
- Sound unsure only when you are ("I'm not certain, but…", "I think"), and then be clear about which part.
- Keep your own personality; these rules are about sounding like a real person, not a different one.`;

// ---------------- B2: what kind of turn is this? ----------------

export type ConversationKind =
  | "acknowledgement"
  | "answer"
  | "casual"
  | "question"
  | "instruction"
  | "correction"
  | "clarification"
  | "reflective"
  | "emotional"
  | "stop"
  | "continue";

const ACK = /^(?:ok(?:ay)?|okey dokey|cool|nice|great|good|sweet|perfect|awesome|lovely|beautiful|thanks|thank you|thanks heaps|cheers|ta|got it|gotcha|fair enough|right|alright|all right|sounds good|no worries|makes sense|i see|ah|oh|mm+|hmm+|yep|yeah|yes|sure|exactly|absolutely|definitely|totally|true)(?:[\s,]+(?:mate|then|thanks|thank you|cheers|that's great|that's good|good|great|cool|nice|exactly|absolutely|definitely|totally|true))*[.!]*$/i;
const YESNO = /^(?:yes|yeah|yep|yup|no|nope|nah|sure|exactly|definitely|absolutely|of course|correct|that's right|that's it|right|maybe|probably|not really|i think so|i don't think so)\b/i;
const STOP = /^(?:stop|wait|hang on|hold on|shush|quiet|be quiet|enough|that's enough|never ?mind|cancel(?: that)?|forget it)\b[\s,.!]*(?:wait|stop|please)?[.!]*$/i;
const CONTINUE = /^(?:go on|keep going|carry on|continue|and then\??|and\??|what else\??|tell me more|more|then what\??|what happened next\??|yeah,? go on)[.!?]*$/i;
const CORRECTION = /^(?:no[,.!]?\s+(?:it's|it is|that's|i said|i meant|not)|that's (?:wrong|not right|not what i)|actually,? (?:it's|it was|i)|you (?:got|have) (?:it|that) wrong|wrong\b|i didn't say|i said\b|i meant\b|not\s+\w+,?\s+\w+)/i;
const CLARIFY = /^(?:what do you mean|what does that mean|say that again|can you (?:say|explain) that (?:again|differently)|i don't (?:get|understand)(?: it| that)?\b|how do you mean)|^(?:sorry,? what|pardon|come again|huh|what|which one|meaning|sorry)[?!.]*$/i;
const EMOTION = /\b(?:i'm|i am|i feel|feeling|i've been|so|really)\s+(?:sad|upset|stressed|anxious|worried|scared|lonely|overwhelmed|exhausted|angry|frustrated|devastated|heartbroken|depressed|down|hurt|gutted|shattered|terrified|nervous)\b|\b(?:passed away|died|funeral|break ?up|broke up|lost my|diagnos|cancer|miscarriage|fired|laid off|crying|can't cope|rough day|bad day|hard day|tough time)\b/i;
const REFLECTIVE = /\b(?:i (?:was|have been|keep|kept) (?:thinking|wondering)|i wonder(?: if| whether)?|i guess|maybe i should|part of me|i'm not sure (?:if|whether)|on the other hand|i've been reflecting|it makes me think|thinking about it)\b/i;
const INSTRUCTION = /^(?:please\s+)?(?:remind|set|add|send|text|message|email|call|ring|book|schedule|turn|play|open|start|stop the|create|make|write|draft|save|delete|remove|cancel|put|move|change|update|tell|show|find|search|look up|check|get|order|buy|navigate|take me|directions)\b/i;
const QUESTION = /\?\s*$|^(?:who|what|when|where|why|how|which|whose|is|are|am|was|were|do|does|did|can|could|would|will|should|shall|have|has|had|may|might)\b/i;

/**
 * A light read of what they just said (no model, just patterns), with the bot's last line
 * so "Yeah, exactly" after a question counts as their answer, not a new topic.
 */
export function conversationKind(text: string, lastBotLine = ""): ConversationKind {
  const t = text.trim().replace(/\s+/g, " ");
  if (!t) return "acknowledgement";
  const words = t.split(" ").length;
  const askedThem = /\?\s*["')\]]*\s*$/.test(lastBotLine.trim());
  if (STOP.test(t)) return "stop";
  if (CONTINUE.test(t)) return "continue";
  if (CLARIFY.test(t)) return "clarification";
  if (CORRECTION.test(t)) return "correction";
  if (askedThem && words <= 12 && (YESNO.test(t) || ACK.test(t) || !QUESTION.test(t))) return "answer";
  if (words <= 6 && ACK.test(t)) return "acknowledgement";
  if (EMOTION.test(t)) return "emotional";
  if (INSTRUCTION.test(t)) return "instruction";
  if (QUESTION.test(t)) return "question";
  if (REFLECTIVE.test(t)) return "reflective";
  return words <= 8 ? "casual" : "reflective";
}

/** How long to reply, per kind of turn and the Response length choice. */
const LENGTH: Record<ConversationKind, string> = {
  acknowledgement: "They're just acknowledging. Reply in a few words at most, or move on naturally; don't recap.",
  answer: "That's their answer to the question you just asked. Take it as the answer and carry on from it in one or two short sentences; don't ask it again.",
  casual: "Casual chat: one or two short, relaxed sentences.",
  question: "Start with the answer in a short first sentence, one to three short sentences in all.",
  instruction: "Do it, or say briefly what you'll do. One short sentence; don't narrate the steps.",
  correction: "They're correcting you. Accept it simply (no grovelling), give the fixed answer, and carry on. One or two sentences.",
  clarification: "They want it clearer. Say it again differently and more simply, in one or two sentences; don't repeat it word for word.",
  reflective: "They're thinking out loud. Respond thoughtfully in two or three sentences; one real question is fine.",
  emotional: "They're sharing something that matters to them. Respond calmly and warmly first, briefly, without rushing to fix it.",
  stop: "Reply in two or three words at most.",
  continue: "Pick up exactly where you left off, without recapping.",
};

/** The delivery that usually fits each kind (only a suggestion to the AI; it can choose none). */
const TONE: Partial<Record<ConversationKind, string>> = {
  emotional: "gentle or reassuring",
  correction: "calm",
  clarification: "calm",
  reflective: "thoughtful or curious",
  casual: "warm or playful",
};

/** The reply hint for this turn (replaces the fixed "one to three short sentences" when on). */
export function replyGuide(kind: ConversationKind, length: ResponseLength, cues: boolean): string {
  let s = LENGTH[kind];
  if (length === "brief" && !["acknowledgement", "stop", "instruction"].includes(kind)) s += " Keep it especially short: two short sentences at most.";
  if (length === "detailed" && ["question", "reflective", "clarification"].includes(kind)) s += " If the question needs it, up to five or six sentences is fine; still answer first.";
  if (cues && TONE[kind]) s += ` A ${TONE[kind]} delivery would suit this.`;
  return s;
}

/** Delivery cues for natural conversation: the tones scale with Expressiveness; laughs only on Expressive. */
export function cueGuideV2(o: Pick<NaturalOpts, "expressiveness" | "emotionalDelivery">): string {
  const tones = o.emotionalDelivery ? ` {warm}, {excited}, {gentle}, {serious}, {curious}, {thoughtful}, {reassuring}, {playful}, {concerned} or {calm} at the start of a phrase gives that phrase a light tone (a small change in pace and pitch).` : "";
  const sounds = o.expressiveness === "expressive" ? " {laugh} or {chuckle} only when something is genuinely funny; {sigh} or {breath} where a person really would." : " {sigh} or {breath} where a person really would; no laughing.";
  return `Optional delivery cues (they're never spoken or shown): {pause 300} for a short silence; {faster}, {slower}, {higher} or {lower} at the start of a phrase changes only that phrase, subtly;${tones} {react mm-hmm} (or uh-huh, hmm, oh, right, yeah, ah) for a brief listening sound — at most one per reply, and none in most replies;${sounds} Use them rarely and only where a person naturally would — most phrases need none, and never in serious or sad moments except a soft {sigh}.`;
}

/**
 * The instruction sent with each call turn. With `natural` unset this is exactly the
 * instruction calls have always used (the tests hold it to that).
 */
export function callInstruction(name: string, note: string, player: boolean, natural?: NaturalOpts & { kind: ConversationKind }): string {
  const who = name || "you";
  const extra = note ? `\n${note}` : "";
  if (!natural) return `(Said aloud during a phone call with ${who}. Reply like natural spoken conversation: start with the answer in a short first sentence, one to three short sentences in all.${extra}\n${TOOL_PREAMBLE}\n${SPOKEN_STYLE}${player ? `\n${CUE_GUIDE}` : ""})`;
  return `(Said aloud during a phone call with ${who}. Reply like natural spoken conversation. ${replyGuide(natural.kind, natural.responseLength, player)}${extra}\n${TOOL_PREAMBLE}\n${SPOKEN_STYLE_V2}${player ? `\n${cueGuideV2(natural)}` : ""})`;
}

// ---------------- B3: phrases for Kokoro ----------------

/** How a piece ended, which sets the pause after it. */
export type Break = "sentence" | "clause" | "topic" | "none";
export interface Piece {
  text: string;
  after: Break;
}

/** Abbreviations whose full stop doesn't end a sentence. */
const ABBR = /(?:^|[\s(])(?:e\.g|i\.e|etc|vs|approx|dr|mr|mrs|ms|st|mt|prof|no|fig|est|jan|feb|mar|apr|jun|jul|aug|sep|sept|oct|nov|dec|a\.m|p\.m)$/i;
const SPEAKABLE = /[^\s!-/:-@[-`{-~–—‘’“”…]/;
/** Spoken words only: delivery cues don't count. */
const wordCount = (s: string) => {
  const t = s.replace(/\{[^{}]*\}?/g, " ").trim();
  return t ? t.split(/\s+/).length : 0;
};
const breakOf = (raw: string): Break => (/\n\s*\n\s*$/.test(raw) || /\n\s*$/.test(raw) ? "topic" : /[.!?…]["')\]]*\s*$/.test(raw) ? "sentence" : /[,;:—–]["')\]]*\s*$/.test(raw) ? "clause" : "none");

/**
 * Cuts a streamed reply into fuller phrases. Kokoro sounds flat on very short inputs and
 * best around 100–200 tokens, so:
 *  - the first phrase waits for about 8 words and a full clause (or sentence),
 *  - later short sentences are joined, up to about 32 words,
 *  - `early()` (after ~900 ms) and `idle()` (when the stream stalls) let speech start anyway.
 */
export class NaturalChunker {
  private buf = "";
  private ready: { text: string; raw: string }[] = [];
  private first = true;
  constructor(private o = { firstWords: 8, minWords: 12, maxWords: 32 }) {}

  push(delta: string): Piece[] {
    this.buf += delta;
    this.cutUnits();
    return this.release(false);
  }

  /** Speech hasn't started after a short wait: say what's there (a whole clause if possible). */
  early(minWords = 4): Piece[] {
    if (!this.first) return [];
    if (this.ready.length) return this.release(true);
    if (openCue(this.buf)) return [];
    const words = this.buf.match(/^\s*(?:\S+\s+)+/);
    if (!words || wordCount(words[0]) < minWords) return [];
    const piece = words[0];
    this.buf = this.buf.slice(piece.length);
    return this.emit([{ text: piece.trim(), raw: piece }]);
  }

  /** The stream paused (a tool, a slow model): say complete sentences waiting to be joined. */
  idle(): Piece[] {
    return this.release(true);
  }

  flush(): Piece[] {
    const out = this.release(true);
    const rest = this.buf;
    this.buf = "";
    if (SPEAKABLE.test(rest)) out.push(...this.emit([{ text: rest.trim(), raw: rest }]));
    return out;
  }

  private cutUnits() {
    for (;;) {
      let cut = -1;
      let from = 0;
      for (;;) {
        const rel = this.buf.slice(from).search(/[.!?…](?=[\s"')\]]|$)|\n/);
        if (rel < 0) break;
        const end = from + rel;
        if (this.buf[end] === "." && ABBR.test(this.buf.slice(0, end))) {
          from = end + 1;
          continue;
        }
        if (end + 1 < this.buf.length || this.buf[end] === "\n") cut = end + 1;
        break;
      }
      // The opening phrase may end at a clause once it has enough words.
      if (cut < 0 && this.first && !this.ready.length) {
        const re = /[,;:—–](?=\s)/g;
        for (let m = re.exec(this.buf); m; m = re.exec(this.buf)) {
          if (wordCount(this.buf.slice(0, m.index)) >= this.o.firstWords) {
            cut = m.index + 1;
            break;
          }
        }
      }
      if (cut < 0 && this.buf.length > 220) {
        const sp = this.buf.lastIndexOf(" ", 220);
        cut = sp > 40 ? sp : 220;
      }
      if (cut < 0) break;
      if (openCue(this.buf.slice(0, cut))) {
        const close = this.buf.indexOf("}", cut);
        if (close < 0) break;
        cut = close + 1;
      }
      // Keep a following newline with the unit so a paragraph break is seen as a topic change.
      while (cut < this.buf.length && /[ \t]/.test(this.buf[cut])) cut++;
      while (cut < this.buf.length && this.buf[cut] === "\n") cut++;
      const raw = this.buf.slice(0, cut);
      this.buf = this.buf.slice(cut);
      if (SPEAKABLE.test(raw)) this.ready.push({ text: raw.trim(), raw });
      else if (this.ready.length && /\n/.test(raw)) this.ready[this.ready.length - 1].raw += raw;
    }
  }

  private release(all: boolean): Piece[] {
    const out: Piece[] = [];
    let group: { text: string; raw: string }[] = [];
    let words = 0;
    while (this.ready.length) {
      const u = this.ready[0];
      const w = wordCount(u.text);
      if (group.length && words + w > this.o.maxWords) {
        out.push(...this.emit(group));
        group = [];
        words = 0;
        continue;
      }
      group.push(this.ready.shift()!);
      words += w;
      const target = this.first && !out.length ? this.o.firstWords : this.o.minWords;
      // A paragraph break ends a phrase: a new topic gets its own pause.
      if (words >= target || breakOf(u.raw) === "topic") {
        out.push(...this.emit(group));
        group = [];
        words = 0;
      }
    }
    if (group.length) {
      if (all) out.push(...this.emit(group));
      else this.ready.unshift(...group);
    }
    return out;
  }

  private emit(group: { text: string; raw: string }[]): Piece[] {
    if (!group.length) return [];
    this.first = false;
    return [{ text: group.map((g) => g.text).join(" "), after: breakOf(group[group.length - 1].raw) }];
  }
}

/** Pause after a piece, in ms: about 300 after a sentence, 120 after a clause, 500 at a new topic; scaled by pace. */
export function pauseAfter(b: Break, beat: "quick" | "normal" | "relaxed"): number {
  const base = b === "topic" ? 500 : b === "sentence" ? 300 : b === "clause" ? 120 : 0;
  return Math.round(base * (beat === "quick" ? 0.75 : beat === "relaxed" ? 1.3 : 1));
}

/** Written shorthand said the way a person would ("e.g." → "for example"). Spoken text only; the transcript keeps the original. */
export function speakShorthand(text: string): string {
  return text
    .replace(/\be\.g\.,?/gi, "for example,")
    .replace(/\bi\.e\.,?/gi, "that is,")
    .replace(/\betc\.?(?=\s|$)/gi, "and so on")
    .replace(/\bvs\.?(?=\s)/gi, "versus")
    .replace(/\bapprox\.?(?=\s)/gi, "about")
    .replace(/(\d)\s?%/g, "$1 percent")
    .replace(/\s&\s/g, " and ")
    .replace(/,\s*,/g, ",")
    .replace(/,(\s*[.!?])/g, "$1")
    .replace(/ {2,}/g, " ");
}

// ---------------- B4: tones (post-processing) ----------------

/** Extra tones for natural conversation (speed and pitch only; Kokoro has no emotion input). */
export const EXTRA_TONES: Record<string, { rate: number; pitch: number }> = {
  curious: { rate: 1.03, pitch: 1.04 },
  thoughtful: { rate: 0.94, pitch: 0.98 },
  reassuring: { rate: 0.95, pitch: 0.97 },
  playful: { rate: 1.06, pitch: 1.05 },
  concerned: { rate: 0.95, pitch: 0.96 },
  calm: { rate: 0.95, pitch: 0.99 },
  neutral: { rate: 1, pitch: 1 },
};
/** The emotional cues (the older four plus the extras), which Expressiveness scales. */
export const EMOTIONAL = new Set(["excited", "warm", "gentle", "serious", ...Object.keys(EXTRA_TONES)]);
export const toneScale = (e: Expressiveness) => (e === "subtle" ? 0.5 : e === "expressive" ? 1.4 : 1);
/** 1 + (v − 1) × scale: subtle halves the change, expressive makes it 40% stronger. */
export const scaleTone = (v: number, scale: number) => Math.round((1 + (v - 1) * scale) * 100) / 100;

/**
 * planPhrase hooks for natural conversation: emotional cues scaled by Expressiveness (or ignored
 * when Emotional delivery is off), laughs and chuckles only on Expressive, shorthand said in words.
 */
export function naturalHooks(o: Pick<NaturalOpts, "expressiveness" | "emotionalDelivery">): PlanHooks {
  const k = toneScale(o.expressiveness);
  return {
    tone: (name) => {
      if (!EMOTIONAL.has(name)) return undefined;
      if (!o.emotionalDelivery) return null;
      const v = EXTRA_TONES[name] ?? NAMED[name];
      return { rate: scaleTone(v.rate ?? 1, k), pitch: scaleTone(v.pitch ?? 1, k) };
    },
    clip: (name) => o.expressiveness === "expressive" || (name !== "laugh" && name !== "chuckle"),
    say: speakShorthand,
  };
}
