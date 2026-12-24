import { lendMic, micBack, micLent, micLentSince } from "./mic.ts";
import { ownEars } from "./local-voice.ts";
import { enqueueSpeech } from "./speech-queue.ts";
import { hints, understand } from "./dictation/words.ts";
import { bridge } from "./bridge.ts";
import { listenWithRetry, type ListenAttempt } from "./listen-retry.ts";
import { emit, subscribe } from "./events.ts";
import { currentRunTags, onTurnEnd, sendToBot, stopBot } from "./agent.ts";
import { getBot } from "./bots.ts";
import { readMemory } from "./memory.ts";
import { firstWords, isPreamble, quietBefore, stillGoing } from "./thinking-aloud.ts";
import { breathe, SPEECH_FALLBACK_NOTICE, say, speakable, voiceParams } from "./voice.ts";
import { CUE_GUIDE, beatMs, heardText, interruptionKind, isHoldRequest, planPhrase, silenceFor, stripCues, turnFinished, wakeFrom, type PlayItem } from "./speech-style.ts";
import { callSettings, endCall, getCall } from "./calls.ts";
import { settings, speechPrefs } from "./settings.ts";
import { MOOD_ENGINE, MOOD_GUIDE, deliver, feelingOf, type Said } from "./delivery.ts";
import { NaturalChunker, callInstruction, conversationKind, cueGuideV2, naturalHooks, pauseAfter, speakShorthand, type NaturalOpts } from "./natural-speech.ts";
import { withPace } from "./pace.ts";
import { id as newId, sleep } from "./util.ts";
import { recordVoice, tokensSince } from "./usage-ledger.ts";

/**
 * A live voice call, run by the engine (so it keeps going with the screen
 * off). Maus greets you by name for the time of day, then:
 *  - listens (the phone's speech recognition),
 *  - starts speaking as soon as the first words of its reply arrive, piece
 *    by piece, instead of waiting for the whole answer,
 *  - keeps listening in 20 ms slices while it thinks or talks: when you
 *    start speaking it stops at once (and drops the rest of that answer),
 *    then hears what you say — from your first word (a short microphone
 *    pre-roll goes to on-device recognition),
 *  - waits if you paused mid-thought ("the other thing is…"), and leaves a
 *    natural beat before answering,
 *  - "hold on a sec" puts it on hold: it then listens on the phone only for
 *    its own name ("Maus", "Maus, continue", "Maus, what about…").
 * Speech goes through the phone's voice engine (e.g. Phonon) phrase by
 * phrase, with optional delivery cues (speed, pitch, pauses, reactions).
 */

// ---------------- Greeting ----------------

const TEMPLATES = {
  late: ["Hey{ n}, you're up late. What's up?", "Hi{ n}, burning the midnight oil? What can I do?", "Hey{ n}. Late one tonight — what do you need?"],
  morning: ["Morning{, n}!", "Good morning{, n}. What can I do for you?", "Hey{ n}, how you going this morning?", "Morning{, n} — what's up?", "Hi{ n}! What's on this morning?"],
  afternoon: ["Afternoon{, n}!", "Good afternoon{, n}. What do you need?", "Hey{ n}, how's the day going?", "Hi{ n}, what's up?", "Hey{ n}, how you going?"],
  evening: ["Evening{, n}!", "Good evening{, n}. What can I do for you?", "Hey{ n}, how you going?", "Evening{, n} — how was the day?", "Hey{ n}, what's up tonight?"],
};
let lastGreeting = "";

export function partOfDay(at: Date): keyof typeof TEMPLATES {
  const h = at.getHours();
  if (h < 5) return "late";
  if (h < 12) return "morning";
  if (h < 17) return "afternoon";
  if (h < 22) return "evening";
  return "late";
}

/** "Morning, Dan!", "Hey Dan, how you going?" — varies, never the same twice in a row. */
export function greeting(name: string, at = new Date(), pick = Math.random): string {
  const list = TEMPLATES[partOfDay(at)];
  let t = list[Math.floor(pick() * list.length) % list.length];
  if (t === lastGreeting && list.length > 1) t = list[(list.indexOf(t) + 1) % list.length];
  lastGreeting = t;
  const n = name.trim();
  return t.replace("{, n}", n ? `, ${n}` : "").replace("{ n}", n ? ` ${n}` : "");
}

/** A short opener for calls Maus makes: "Morning, Dan" / "Hey Dan" / "Hi Dan". */
export function shortGreeting(name: string, at = new Date(), pick = Math.random): string {
  const part = { late: "Hi", morning: "Morning", afternoon: "Afternoon", evening: "Evening" }[partOfDay(at)];
  const list = [`${part}{, n}`, "Hey{ n}", "Hi{ n}"];
  const n = name.trim();
  return list[Math.floor(pick() * list.length) % list.length].replace("{, n}", n ? `, ${n}` : "").replace("{ n}", n ? ` ${n}` : "");
}

/** Your name: set in Calls settings, or found in what DanDroid knows about you. */
export function userName(): string {
  const set = callSettings().userName?.trim();
  if (set) return set;
  const about = readMemory("about-me");
  const m = about.match(/\b(?:my name is|i am|i'm|call me|name:)\s+([A-Z][a-z]+)/);
  return m?.[1] ?? "";
}

// ---------------- Speaking in pieces ----------------

/**
 * Cuts streamed text into speakable pieces: a sentence as soon as it ends;
 * the very first piece even earlier, at a comma, so Maus starts talking
 * quickly; long runs at a space.
 */
export { SpeechChunker } from "./speech-style.ts";
import { SpeechChunker } from "./speech-style.ts";

// ---------------- The call ----------------

type Phase = "connecting" | "listening" | "thinking" | "speaking" | "on-hold" | "ended";
/** One spoken phrase of a reply: what's shown (no cues) and what's played. */
interface Phrase {
  seq: number;
  text: string;
  items: (PlayItem & { seq: number })[];
}
interface Turn {
  id: string;
  botId: string;
  done: boolean;
  cancelled: boolean;
  spoke: boolean;
  line: number;
  off: () => void;
  phrases: Phrase[];
  /** Interrupted or on hold: new phrases are kept but not played. */
  muted: boolean;
  /** What you asked (for background work and context). */
  asked: string;
  startedAt: number;
  /** It said "let me check" and is working in the background: talking doesn't cancel it. */
  working: boolean;
  /** Voice timing for the usage ledger (Phase 8.7). Times are Date.now() values. */
  timing?: { stt?: string; silenceMs?: number; heardMs?: number; beatMs: number; firstTokenAt?: number; firstQueuedAt?: number; leadMs?: number; recorded?: boolean; player: boolean };
  /** The tool it's using now (for progress updates). */
  tool?: string;
}
/** A bot on hold: its reply and where it was interrupted. */
interface Hold {
  botId: string;
  name: string;
  turn: Turn | null;
  resumeSeq: number;
}
export interface Live {
  /** Lately said while working ("let me check"), so it doesn't repeat itself. */
  asides?: string[];
  callId: string;
  phase: Phase;
  /** Each line with when it was said, so overlapping speech keeps its order. */
  lines: { who: "you" | "maus"; text: string; interrupted?: boolean; at?: number }[];
  note: string;
  active: boolean;
  interruptions: number;
  turn: Turn | null;
  /** Per bot. */
  holds: Map<string, Hold>;
  /** The phone has the phrase player (newer app). */
  player: boolean;
  /** The phone can recognise speech on the device (pre-roll, private hold listening). */
  local: boolean;
  /** DanDroid hears by itself (its own microphone and recognizer), so a call needs none of the phone's speech service. */
  ears: boolean;
  /** The phone can go quiet without losing the reply, so a sound only ends it once it turns out to be you. */
  canHold: boolean;
  /** Quiet right now, finding out who made that sound. */
  held: boolean;
  /** You muted yourself. */
  muted: boolean;
  /** The phone gives no sound from the microphone at all. */
  blocked: boolean;
  /** Times in a row a voice was heard but no words came of it. */
  unheard: number;
  /** Don't start playing a reply before this (the beat after you finish). */
  beatUntil: number;
  /** Woken by name alone: the next thing said may be "continue". */
  woke: Hold | null;
  /** "Wait, wait": what they'd heard, kept for whatever they say next. */
  carryNote?: string;
  resumeAsked: boolean;
  firstAudioMs: number[];
  /** Voice to quiet, per interruption (ms). */
  interruptMs: number[];
  /** Jobs still running in the background while you talk. */
  background: Turn[];
  botId: string;
  /** Listening keeps failing: the screen offers a box to type a reply instead. */
  textReply: boolean;
  /** Failed listens in a row. */
  listenFailures: number;
  /** Per-attempt status of the last listens (never what was said). */
  listenLog: ListenAttempt[];
  /** How the last thing you said was heard: which recognizer and the silence window (for voice timing). */
  lastHeard?: { stt: string; silenceMs: number; tookMs?: number };
}

const live = new Map<string, Live>();
/** True while any call is on (an update must not restart DanDroid mid-call). */
export const anyLiveCall = () => live.size > 0;
/** True only while someone is on a call (ended ones are kept a few minutes for the screen). */
export const inCall = () => [...live.values()].some((l) => l.active);
export const liveCall = (callId: string) => {
  const l = live.get(callId);
  return l ? { callId, phase: l.phase, lines: l.lines.slice(-12), note: l.note, active: l.active, interruptions: l.interruptions, onHold: l.phase === "on-hold", canResumeByVoice: l.local, firstAudioMs: l.firstAudioMs.slice(-5), interruptMs: l.interruptMs.slice(-5), working: l.background.filter((t) => !t.done).length, canTypeReply: l.textReply, listenLog: l.listenLog.slice(-8), muted: l.muted, blocked: l.blocked, unheard: l.unheard } : null;
};

const changed = (l: Live) => emit("call.live", { callId: l.callId, phase: l.phase });
const setPhase = (l: Live, p: Phase) => {
  if (l.phase !== p) (l.phase = p), changed(l);
};
const BYE_START = /^(ok(ay)?[, ]+)?(bye|goodbye|good bye|see ya|see you|hang up|that's all|that is all|end (the )?call)\b/i;
/** "Bye", "OK, see you", or a short sign-off ending in bye ("never mind, bye"). */
export const isGoodbye = (t: string) => BYE_START.test(t.trim()) || (t.trim().split(/\s+/).length <= 5 && /\b(bye|goodbye|see ya|talk (to you )?later|cheers)\W*$/i.test(t.trim()));

/** Starts (or re-attaches to) the live conversation for an answered / started call. */
export function runCall(callId: string) {
  const existing = liveCall(callId);
  if (existing?.active) return existing;
  const c = getCall(callId);
  if (!c || c.state !== "active") throw new Error("This call isn't active.");
  const l: Live = { callId, phase: "connecting", lines: [], note: "", active: true, interruptions: 0, turn: null, holds: new Map(), player: false, local: false, ears: false, canHold: false, held: false, muted: false, blocked: false, unheard: 0, beatUntil: 0, woke: null, resumeAsked: false, firstAudioMs: [], interruptMs: [], background: [], botId: c.botId, textReply: false, listenFailures: 0, listenLog: [] };
  live.set(callId, l);
  void conversation(l, c.botId, c.direction === "incoming" ? c.openingLine || c.reason : "")
    .catch((e) => (l.note = (e as Error).message))
    .finally(() => finish(l));
  return liveCall(callId)!;
}

/** Mute: the call goes on, but DanDroid lets go of the microphone until you unmute. */
export async function setMuted(callId: string, on: boolean) {
  const l = live.get(callId);
  if (!l?.active) return liveCall(callId);
  l.muted = on;
  changed(l);
  if (on) await lendMic(3_600_000);
  else await micBack();
  return liveCall(callId);
}

/** You hang up. */
export async function hangUp(callId: string) {
  const l = live.get(callId);
  if (l) {
    l.active = false;
    cancelTurn(l);
  }
  await bridge("/voice/stop", {}).catch(() => {});
  if (!l) endCall(callId);
  return liveCall(callId);
}

/** Resume a held call from the screen (only needed where the phone can't listen for the name privately). */
export function resumeHold(callId: string) {
  const l = live.get(callId);
  if (l) l.resumeAsked = true;
  return liveCall(callId);
}

/** A reply typed on the call screen (when listening isn't working): the same as saying it. */
export function typedReply(callId: string, text: string) {
  const l = live.get(callId);
  const t = text.trim();
  if (!l || !l.active) throw new Error("This call isn't active.");
  if (!t) throw new Error("Type something to say.");
  cancelTurn(l);
  l.lines.push({ at: Date.now(), who: "you", text: t });
  l.listenFailures = 0;
  l.note = "";
  changed(l);
  l.beatUntil = 0;
  startTurn(l, l.botId, t, userName());
  return liveCall(callId);
}

async function finish(l: Live) {
  // The call's timing goes into the voice checks (first audio, interruptions).
  if (l.firstAudioMs.length || l.interruptMs.length || l.listenLog.some((a) => a.status === "failed")) void import("./voice-check.ts").then((vc) => vc.recordCall(l.firstAudioMs, l.interruptMs, l.listenLog)).catch(() => {});
  l.active = false;
  if (l.muted) await micBack();
  cancelTurn(l);
  for (const h of l.holds.values()) if (h.turn) dropTurn(h.turn);
  l.holds.clear();
  endCall(l.callId); // saved before anyone is told, so the two never disagree
  setPhase(l, "ended");
  await bridge("/voice/call-mode", { on: false }).catch(() => {});
  setTimeout(() => live.delete(l.callId), 10 * 60_000);
}

/** How the last spoken reply went (Settings shows it): numbers and where the sound came out, never what was said. */
let lastReply: { at: string; heardMs?: number; aiMs?: number; voiceMs?: number; played: boolean; through?: string; volume?: number } | null = null;
export const lastVoiceReply = () => lastReply;
async function noteReply(t: Turn, firstAudioMs?: number) {
  const m = t.timing!;
  lastReply = {
    at: new Date().toISOString(), heardMs: m.heardMs, aiMs: m.firstQueuedAt ? m.firstQueuedAt - t.startedAt : undefined,
    voiceMs: firstAudioMs !== undefined ? firstAudioMs + (m.leadMs ?? 0) : undefined, played: firstAudioMs !== undefined,
  };
  const mine = lastReply;
  await sleep(700); // where the sound comes out is known once it has played a moment
  const st = await bridge<{ out?: { through?: string; volume?: number } }>("/speech/state", {}).catch(() => null);
  if (st?.out) Object.assign(mine, { through: st.out.through || undefined, volume: st.out.volume });
}

/** Writes this reply's voice timing to the usage ledger, once. Numbers only. */
function recordTurnTiming(t: Turn, firstAudioMs?: number) {
  const m = t.timing;
  if (!m || m.recorded) return;
  m.recorded = true;
  if (m.player) void noteReply(t, firstAudioMs);
  const v = voiceParams();
  const heardToToken = m.firstTokenAt ? m.firstTokenAt - t.startedAt : undefined;
  const audioAt = m.firstQueuedAt !== undefined && firstAudioMs !== undefined ? m.firstQueuedAt + firstAudioMs + (m.leadMs ?? 0) : undefined;
  try {
    recordVoice({
      event: "turn",
      bot: getBot(t.botId)?.name ?? t.botId,
      stt: m.stt,
      tts: m.player ? "phrase player" : "plain",
      ttsEngine: v.engine,
      silenceMs: m.silenceMs,
      beatMs: m.beatMs,
      firstTokenMs: heardToToken,
      tokenToAudioMs: audioAt !== undefined && m.firstTokenAt ? Math.max(0, audioAt - m.firstTokenAt) : undefined,
      turnMs: audioAt !== undefined ? audioAt - t.startedAt : undefined,
      tokens: tokensSince(getBot(t.botId)?.name ?? t.botId, t.startedAt),
      noAudio: m.firstQueuedAt === undefined,
    });
  } catch {}
}

function dropTurn(t: Turn) {
  if (t.done && t.cancelled) return;
  if (!t.spoke) recordTurnTiming(t);
  t.cancelled = true;
  t.done = true;
  t.off();
  if (currentRunTags(t.botId).includes(t.id)) stopBot(t.botId);
}

function cancelTurn(l: Live) {
  const t = l.turn;
  if (!t) return;
  if (!t.cancelled) {
    dropTurn(t);
    if (l.lines[t.line]) l.lines[t.line].interrupted = true;
  }
  l.turn = null;
  l.held = false; // (stopping ends that too)
  // Nothing stale keeps playing: what's queued for that reply is cleared.
  if (l.player) void bridge("/speech/stop", {}).catch(() => {});
}

/** Plays phrases through the phone's phrase player (or plain speech on an older app). */
// Listening sounds ("mm-hmm", "hmm", "yeah"…) are rationed: at most one every 25 s across everything in a
// call (the AI's own cues, the thinking "mm", nods while you talk) and at most one per reply.
const LISTEN_SOUNDS = new Set(["mm-hmm", "uh-huh", "hmm", "yeah", "right", "oh", "ah"]);
const SOUND_GAP_MS = Number(process.env.MAUSDROID_SOUND_GAP_MS ?? 25_000);
let lastListenSoundAt = 0;
/** Takes the one allowed listening sound if it's been long enough (true = play it). */
export function allowListenSound(peek = false): boolean {
  if (!speechPrefs().reactions || Date.now() - lastListenSoundAt < SOUND_GAP_MS) return false;
  if (!peek) lastListenSoundAt = Date.now();
  return true;
}

let lungs = { turn: "", said: 0 };
export async function play(l: Pick<Live, "player"> & Partial<Pick<Live, "note">>, turnId: string, phrases: Phrase[], opts: { flush?: boolean; leadMs?: number } = {}) {
  if (!phrases.length) return;
  if (!l.player) {
    await sayAll(l, phrases, opts.flush);
    return;
  }
  const prefs = speechPrefs();
  // A reply arrives a phrase at a time: how much has been said since the last breath carries over.
  if (lungs.turn !== turnId || opts.flush) lungs = { turn: turnId, said: 0 };
  const items: (PlayItem & { seq: number })[] = breathe(withPace(phrases.flatMap((p) => p.items), prefs.paceVariety).filter((i) => {
    if (i.kind !== "clip") return true;
    if (!prefs.reactions) return false;
    // Laughs, sighs and breaths are part of what's said; listening sounds are rationed.
    return LISTEN_SOUNDS.has(i.name) ? allowListenSound() : true;
  }), lungs);
  // The beat before answering is a timed silence at the front of the queue: the first phrase is
  // made during it, and if you start talking again it's cancelled with everything else.
  if (opts.leadMs && opts.leadMs > 30 && prefs.smartWaiting) items.unshift({ kind: "pause", ms: Math.round(Math.min(opts.leadMs, 1500)), seq: phrases[0].seq });
  await enqueueSpeech({ items, turn: turnId, flush: Boolean(opts.flush), ...voiceParams() }).catch(() => sayAll(l, phrases));
}

/** Says phrases one by one; if the voice fails, stops there (the words are already on the call screen) and says so once. */
async function sayAll(l: Partial<Pick<Live, "note">>, phrases: Phrase[], flush = false) {
  for (const [i, p] of phrases.entries()) {
    if (!(await say(p.text, flush && i === 0))) {
      if (!l.note) l.note = SPEECH_FALLBACK_NOTICE;
      return;
    }
  }
}

export function makePhrase(seq: number, raw: string, cues: boolean, natural?: NaturalOpts & { pauseMs?: number }, gapMs = 0, moods?: Said): Phrase {
  const clean = speakable(raw);
  // DanDroid's own best voice: each sentence said the way it's meant (delivery.ts).
  if (cues && moods) {
    const pause = natural ? (natural.naturalPauses ? natural.pauseMs ?? 0 : 0) : gapMs;
    const items = deliver(clean, moods, 300, pause >= 60 ? pause : 0, natural ? { clip: naturalHooks(natural).clip } : {});
    return { seq, text: stripCues(raw), items: items.map((it) => ({ ...it, seq })) };
  }
  if (!natural) {
    const items: PlayItem[] = cues ? planPhrase(clean) : [{ kind: "speech", text: stripCues(clean) }];
    // The player trims silence, so the breath between sentences is put back.
    if (cues && gapMs >= 60 && items[0]?.kind === "speech") items.unshift({ kind: "pause", ms: gapMs });
    return { seq, text: stripCues(raw), items: items.map((it) => ({ ...it, seq })) };
  }
  // Natural Conversation: tones scaled, laughs only on Expressive, shorthand in words, and a short
  // silence before this phrase where a person would pause (only on the phrase player).
  const planned: PlayItem[] = cues ? planPhrase(clean, naturalHooks(natural)) : [{ kind: "speech", text: speakShorthand(stripCues(clean)) }];
  if (cues && natural.naturalPauses && natural.pauseMs && natural.pauseMs >= 60 && planned.length) planned.unshift({ kind: "pause", ms: natural.pauseMs });
  return { seq, text: stripCues(raw), items: planned.map((it) => ({ ...it, seq })) };
}

/** How the last phrase ended, which sets the breath after it. */
const endOf = (t: string) => (/[.!?…]["')\]]*\s*$/.test(t) ? "sentence" as const : /[,;:]\s*$/.test(t) ? "clause" as const : "none" as const);

async function speakLine(l: Live, text: string, flush = false) {
  l.lines.push({ at: Date.now(), who: "maus", text });
  setPhase(l, "speaking");
  await play(l, newId("line"), [makePhrase(0, text, false)], { flush });
}

/** Ends the quiet: carry on where it was, or (`stop`) drop what was being said. */
async function letGo(l: Live, how: "carry on" | "false alarm" | "stop" = "carry on") {
  if (!l.held) return;
  l.held = false;
  await (how === "stop" ? bridge("/speech/stop", {}) : bridge("/speech/release", { falseAlarm: how === "false alarm" })).catch(() => {});
}

const plainWords = (t: string) => t.toLowerCase().replace(/’/g, "'").replace(/[^a-z0-9' ]/g, " ").split(/\s+/).filter(Boolean);
/** DanDroid's own voice, picked up by the microphone: nearly all of it is in what it was just saying. */
export function isEcho(heard: string, said: string): boolean {
  const h = plainWords(heard);
  if (h.length < 3) return false;
  const s = ` ${plainWords(said).join(" ")} `;
  // In runs of three, so a few shared words ("are you", "speaking") don't count.
  let same = 0;
  for (let i = 0; i + 3 <= h.length; i++) if (s.includes(` ${h.slice(i, i + 3).join(" ")} `)) same++;
  return same / (h.length - 2) >= 0.7;
}

const NUDGE = /^(?:(?:ok(?:ay)?|hey|hi|hello|um+|so|well)[,. ]+)?(?:hello|hey|hi|you there|are you (?:still )?(?:there|speaking|talking|listening|working|thinking|here)|can you hear me|do you hear me|did you hear (?:me|that)|i (?:can't|cannot|can not|don't) hear (?:you|anything)|(?:is )?(?:anyone|anybody) there|what's (?:taking so long|happening)|come on)(?: (?:now|yet|today|maus|dandroid))?[.!?, ]*$/i;
/** "Hello? Are you there?" while waiting for an answer: not a new question, so the answer isn't started again. */
export const isNudge = (t: string) => NUDGE.test(t.trim().replace(/’/g, "'"));

/** Waits while Maus thinks or talks; returns "speech" the moment you start talking. */
async function waitWhileBusy(l: Live): Promise<"speech" | "idle"> {
  let errors = 0;
  while (l.active) {
    const busy = Boolean(l.turn && !l.turn.done);
    const bargeIn = speechPrefs().interruptByVoice;
    const st = await bridge<{ speech?: boolean; speaking?: boolean; error?: string }>("/voice/await-speech", { maxMs: 250, bargeIn, hold: l.ears && l.canHold }, 5000).catch((e) => ({ error: (e as Error).message, speech: false, speaking: false }));
    if (st.speech && (bargeIn || (!busy && !st.speaking))) return "speech";
    if (st.error) {
      // No interrupting without the microphone: just wait for Maus to finish.
      if (errors++ === 0 && !l.ears) l.note = st.error; // (with its own ears, listening says so itself)
      const s = await bridge<{ speaking?: boolean }>("/voice/state", {}).catch(() => ({ speaking: false }));
      if (!busy && !s.speaking) return "idle";
      await sleep(200);
      continue;
    }
    if (!busy && !st.speaking) return "idle";
  }
  return "idle";
}

function startTurn(l: Live, botId: string, text: string, name: string, note = "") {
  const id = newId("callturn");
  const sp = speechPrefs();
  // Natural Conversation (off by default): fuller phrases, pauses between them, reply length by kind of turn.
  const nat: (NaturalOpts & { kind: ReturnType<typeof conversationKind> }) | undefined = sp.naturalConversation
    ? { responseLength: sp.responseLength, expressiveness: sp.expressiveness, emotionalDelivery: sp.emotionalDelivery, naturalPauses: sp.naturalPauses, kind: conversationKind(text, [...l.lines].reverse().find((x) => x.who === "maus")?.text ?? "") }
    : undefined;
  const moods: Said | undefined = sp.emotionalDelivery && settings().voice.ttsEngine === MOOD_ENGINE ? { feeling: feelingOf(text), mood: "normal" } : undefined;
  const chunker = new SpeechChunker();
  const nChunker = new NaturalChunker();
  let lastBreak: "sentence" | "clause" | "topic" | "none" = "none";
  const turn: Turn = { id, botId, done: false, cancelled: false, spoke: false, line: -1, off: () => {}, phrases: [], muted: false, asked: text, startedAt: Date.now(), working: false };
  turn.timing = { heardMs: l.lastHeard?.tookMs, stt: l.lastHeard?.stt, silenceMs: l.lastHeard?.silenceMs, beatMs: Math.max(0, l.beatUntil - turn.startedAt), player: l.player };
  l.turn = turn;
  setPhase(l, "thinking");
  let lastSound = Date.now();
  let acked = false;
  const speakPiece = (piece: string, pauseMs = 0) => {
    if (turn.cancelled) return;
    // It has just said this itself.
    if (acked && !turn.phrases.length && !turn.done && isPreamble(stripCues(piece))) return;
    lastSound = Date.now();
    const ph = makePhrase(turn.phrases.length, piece, l.player, nat && { ...nat, pauseMs: turn.phrases.length ? pauseMs : 0 }, turn.phrases.length && sp.naturalPauses ? pauseAfter(endOf(turn.phrases[turn.phrases.length - 1].text), sp.beat) : 0, moods);
    if (!ph.text && !ph.items.length) return;
    turn.phrases.push(ph);
    if (ph.text) {
      if (turn.line < 0) {
        l.lines.push({ at: Date.now(), who: "maus", text: ph.text });
        turn.line = l.lines.length - 1;
      } else l.lines[turn.line].text += ` ${ph.text}`;
    }
    turn.spoke = true;
    if (turn.muted) return; // interrupted or on hold: kept for "continue", not played
    setPhase(l, "speaking");
    const leadMs = ph.seq === 0 ? l.beatUntil - Date.now() : 0;
    if (turn.timing && turn.timing.firstQueuedAt === undefined) {
      turn.timing.firstQueuedAt = Date.now();
      // The beat is a silent pause at the front of the queue (see play()): sound starts after it.
      turn.timing.leadMs = l.player && leadMs > 30 && speechPrefs().smartWaiting ? Math.round(Math.min(leadMs, 1500)) : 0;
    }
    void play(l, id, [ph], { leadMs });
    if (ph.seq === 0 && l.player) void trackFirstAudio(l, id, turn);
    // Plain speech (older app): the phone doesn't report when sound starts, so only the AI's timing is kept.
    else if (ph.seq === 0) recordTurnTiming(turn);
  };
  let earlyTimer: NodeJS.Timeout | null = null;
  let idleTimer: NodeJS.Timeout | null = null;
  const speakNatural = (p: { text: string; after: "sentence" | "clause" | "topic" | "none" }) => {
    speakPiece(p.text, pauseAfter(lastBreak, sp.beat));
    lastBreak = p.after;
  };
  const unsub = subscribe((e) => {
    if (turn.cancelled || e.botId !== botId || !currentRunTags(botId).includes(id)) return;
    // The tool it's using, for progress updates ("still checking your calendar…").
    const msg = (e as any).message;
    if (e.type === "message" && msg?.role === "tool") turn.tool = String(msg.tool?.name ?? "");
    if (e.type !== "message.delta") return;
    lastSound = Date.now();
    if (turn.timing && turn.timing.firstTokenAt === undefined && e.delta) turn.timing.firstTokenAt = Date.now();
    if (nat) {
      for (const p of nChunker.push(String(e.delta ?? ""))) speakNatural(p);
      // Fuller first phrase, but never a long silence: after ~900 ms say what's there.
      if (!turn.spoke && !earlyTimer) earlyTimer = setTimeout(() => {
        if (turn.spoke || turn.cancelled) return;
        for (const p of nChunker.early()) speakNatural(p);
      }, Number(process.env.MAUSDROID_NATURAL_EARLY_MS ?? 900));
      // The stream paused (a tool, a slow model): say finished sentences that were waiting to be joined.
      if (idleTimer) clearTimeout(idleTimer);
      idleTimer = setTimeout(() => {
        if (!turn.cancelled && !turn.done) for (const p of nChunker.idle()) speakNatural(p);
      }, 700);
      return;
    }
    for (const piece of chunker.push(String(e.delta ?? ""))) speakPiece(piece);
    // A whole first sentence sounds best. If it's slow to arrive, start with the first few words anyway.
    if (!turn.spoke && !earlyTimer) earlyTimer = setTimeout(() => {
      if (turn.spoke || turn.cancelled) return;
      const first = chunker.early();
      if (first) speakPiece(first);
    }, 600);
  });
  // A slow job: say so quickly, keep working, and give a short progress update now and then.
  const prefs0 = speechPrefs();
  const said = l.asides ??= [];
  const aside = (t: string) => {
    said.push(t);
    if (said.length > 8) said.shift();
    lastSound = Date.now();
    void sayAside(l, t);
  };
  const ack = setTimeout(() => {
    if (turn.spoke || turn.done || turn.cancelled || turn.muted || !prefs0.delegate) return;
    turn.working = true;
    acked = true;
    aside(firstWords(text, said));
  }, Math.max(1800, l.beatUntil - Date.now() + 1500));
  // A tiny "mm" shortly after you stop, only if the answer hasn't started yet (cancelled otherwise).
  const microAck = setTimeout(() => {
    if (turn.spoke || turn.done || turn.cancelled || turn.muted || !l.player || !allowListenSound()) return;
    void enqueueSpeech({ items: [{ kind: "clip", name: "hmm", seq: 0 }], turn: `micro:${id}`, ...voiceParams() }).catch(() => {});
  }, Math.max(1200, l.beatUntil - Date.now() + 900));
  const progressMs = Number(process.env.MAUSDROID_CALL_PROGRESS_MS ?? 15_000);
  // Quiet for too long and the answer isn't finished: say so. This counts real silence, so it also covers a reply that
  // began ("Let me check.") and then went quiet while a tool ran.
  let updates = 0;
  let looking = false;
  const progress = setInterval(async () => {
    if (turn.done || turn.cancelled || turn.muted || !prefs0.delegate || looking) return;
    if (!turn.working && !turn.spoke) return;
    if (l.held || (l.turn && l.turn !== turn && !l.turn.done)) return void (lastSound = Date.now());
    if (Date.now() - lastSound < quietBefore(updates) * (progressMs / 15_000)) return;
    looking = true;
    const st = await bridge<{ speaking?: boolean }>("/speech/state", {}, 3000).catch(() => null);
    looking = false;
    if (turn.done || turn.cancelled || turn.muted) return;
    if (st?.speaking) return void (lastSound = Date.now());
    aside(stillGoing(turn.tool ?? "", updates++, said));
  }, Math.min(1000, progressMs / 5));
  const offEnd = onTurnEnd((b, reply, info) => {
    if (b !== botId || !(info?.tags ?? []).includes(id) || turn.done) return;
    turn.done = true;
    turn.off();
    if (turn.cancelled) return;
    if (nat) for (const p of nChunker.flush()) speakNatural(p);
    else {
      const rest = chunker.flush();
      if (rest) speakPiece(rest);
    }
    // A reply that didn't stream (some AIs) is spoken in phrases.
    if (!turn.spoke) {
      const whole = reply?.trim().replace(/\s*\(Forecast by Open-Meteo\.\)$/, "") || // (the credit is in the chat)
        (info?.failed ? "Sorry, something went wrong there." : "Done.");
      if (nat) {
        const c = new NaturalChunker();
        for (const p of [...c.push(`${whole}\n`), ...c.flush()]) speakNatural(p);
      } else {
        const c = new SpeechChunker();
        for (const p of [...c.push(`${whole}\n`), c.flush()].filter(Boolean)) speakPiece(p);
      }
    }
  });
  const timer = setTimeout(() => {
    if (turn.done) return;
    turn.done = true;
    turn.off();
    speakPiece("Sorry, that's taking me a while. I'll message you when it's done.");
  }, 120_000);
  turn.off = () => {
    unsub();
    offEnd();
    clearTimeout(timer);
    clearTimeout(ack);
    clearTimeout(microAck);
    clearInterval(progress);
    if (earlyTimer) clearTimeout(earlyTimer);
    if (idleTimer) clearTimeout(idleTimer);
  };
  const how = callInstruction(name, note, l.player, nat);
  sendToBot(botId, text, "call", [], id, moods ? how.replace(nat ? cueGuideV2(nat) : CUE_GUIDE, () => MOOD_GUIDE) : how);
}

/** A short aside ("let me check", "still looking…"): spoken, shown, not part of the reply. */
async function sayAside(l: Live, text: string) {
  if (!l.active || l.phase === "on-hold") return;
  l.lines.push({ at: Date.now(), who: "maus", text });
  changed(l);
  await play(l, newId("aside"), [makePhrase(0, text, false)]);
}

/** How long from queuing the first phrase until it was heard (shown on the call screen). */
async function trackFirstAudio(l: Live, turnId: string, turn?: Turn) {
  for (let i = 0; i < 100 && l.active && !turn?.cancelled; i++) {
    await sleep(150);
    const st = await bridge<{ current?: { turn: string } | null; firstAudioMs?: number }>("/speech/state", {}).catch(() => null);
    if (st?.current?.turn === turnId && (st.firstAudioMs ?? -1) >= 0) {
      l.firstAudioMs.push(st.firstAudioMs!);
      if (turn) recordTurnTiming(turn, st.firstAudioMs!);
      return;
    }
  }
  // Never confirmed playing (stopped first, or an older app): keep what was measured.
  if (turn) recordTurnTiming(turn);
}

/** The first phrase of the sentence that was playing, so "continue" starts that sentence again. */
export function sentenceStart(phrases: { seq: number; text: string }[], seq: number): number {
  let i = phrases.findIndex((p) => p.seq === seq);
  if (i < 0) return phrases.length ? phrases[0].seq : 0;
  while (i > 0 && !/[.!?…]["')\]]*$/.test(phrases[i - 1].text.trim())) i--;
  return phrases[i].seq;
}

type Heard = { tookMs?: number; blocked?: boolean; text?: string; guesses?: string[]; scores?: number[]; missed?: boolean; error?: string; nods?: number; code?: number; message?: string };
/**
 * One listen: after an interruption, on-device with a pre-roll so the first word is kept. A recoverable
 * failure (codes 8, 11, 13 or a timeout) is retried twice with a short wait, then the phone's other
 * speech option is tried; `message` is set only when all of that failed.
 */
export async function listen(l: Pick<Live, "local"> & Partial<Pick<Live, "listenLog" | "active" | "lastHeard" | "ears">>, opts: { preroll?: number; silenceMs?: number; timeoutSec?: number; /** One try with the first option only. */ once?: boolean } = {}): Promise<Heard> {
  const silenceMs = opts.silenceMs ?? silenceFor(speechPrefs().beat);
  const timeoutSec = opts.timeoutSec ?? 30;
  const wait = (timeoutSec + 10) * 1000;
  const words = hints();
  const options: { name: string; run: () => Promise<Heard> }[] = [];
  // DanDroid's own on-phone recognizer (Settings → Voice → On-phone voice) goes first when chosen. In a call it is
  // fed from the call's open microphone, pre-roll included: switching to a second microphone after your voice was
  // detected used to cut off the start of every sentence, which garbled what was heard. (An app too old for this
  // ignores `engine` and uses the phone's on-device recognizer from the same microphone, which also keeps the start.)
  if ((l.ears || settings().voice.listenEngine === "local") && l.local) {
    options.push({
      name: "DanDroid on-phone recognizer",
      run: () => bridge<Heard>("/voice/listen-local", { engine: "moonshine", prerollMs: Math.max(opts.preroll || 0, 500), silenceMs, timeoutSec, words }, wait).catch((e) => ({ error: (e as Error).message }) as Heard),
    });
  } else if (settings().voice.listenEngine === "local") {
    options.push({
      name: "DanDroid on-phone recognizer",
      run: () => bridge<Heard>("/voice/listen", { soft: true, silenceMs, timeoutSec, service: settings().voice.recognizer ?? "", listenEngine: "local", words }, wait).catch((e) => ({ text: "", missed: false, error: (e as Error).message })),
    });
  }
  // On-device recognition from DanDroid's own microphone whenever the phone has it: it doesn't depend on
  // the phone's default speech app (which can be an assistant like Grok that won't listen) and makes no beeps.
  if (l.local) {
    options.push({
      name: "on-device",
      run: async () => {
        const nod = speechPrefs().natural && allowListenSound(true) ? { backchannel: true, ...voiceParams() } : {};
        const r = await bridge<Heard>("/voice/listen-local", { prerollMs: opts.preroll || 300, silenceMs, timeoutSec, words, ...nod }, wait).catch((e) => ({ error: (e as Error).message }) as Heard);
        if (r.nods) lastListenSoundAt = Date.now(); // the phone nodded while you talked: that counts
        return r;
      },
    });
  }
  options.push({
    name: "phone speech service",
    run: () => bridge<Heard>("/voice/listen", { soft: true, silenceMs, timeoutSec, service: settings().voice.recognizer ?? "", words }, wait).catch((e) => ({ text: "", missed: false, error: (e as Error).message })),
  });
  const res = await listenWithRetry(opts.once ? options.slice(0, 1) : options, { ...(opts.once ? { retries: 0 } : {}), stop: () => l.active === false || micLent() });
  const okAttempt = [...res.attempts].reverse().find((a) => a.status === "ok");
  if (okAttempt && l.listenLog) l.lastHeard = { stt: okAttempt.option, silenceMs, tookMs: (res.reply as Heard).tookMs };
  if (l.listenLog) {
    l.listenLog.push(...res.attempts);
    if (l.listenLog.length > 30) l.listenLog.splice(0, l.listenLog.length - 30);
  }
  // The likeliest guess, without the ums, and your own names spelled right (plain code, no AI).
  const reply = res.reply.text ? { ...res.reply, text: understand(res.reply) } : res.reply;
  return res.message ? { ...reply, message: res.message } : reply;
}

/**
 * Waits up to maxMs for you to start talking, using the call's open microphone. "unknown" when the
 * phone can't tell (older app): then the recognizer just listens as before.
 */
async function waitForVoice(l: Live, maxMs: number): Promise<"voice" | "quiet" | "unknown"> {
  const until = Date.now() + Math.max(0, maxMs);
  while (l.active && Date.now() < until) {
    const st = await bridge<{ speech?: boolean; error?: string }>("/voice/await-speech", { maxMs: Math.min(4000, Math.max(50, until - Date.now())), bargeIn: false }, 8000).catch((e) => ({ error: (e as Error).message, speech: false }));
    if (st.error) return "unknown";
    if (st.speech) return "voice";
  }
  return "quiet";
}

/** Waits for a thought that trailed off ("the other thing is…") to finish. */
async function finishThought(l: Live, text: string): Promise<string> {
  let full = text;
  let nodded = false;
  for (let k = 0; k < 3 && l.active && !turnFinished(full); k++) {
    setPhase(l, "listening");
    // A long thought with a pause: a soft "mm-hmm" now and then, as a listener would (once per turn).
    if (!nodded && l.player && full.split(/\s+/).length >= 15 && allowListenSound()) {
      nodded = true;
      void enqueueSpeech({ items: [{ kind: "clip", name: "mm-hmm", seq: 0 }], turn: "nod", ...voiceParams() }).catch(() => {});
    }
    const more = await listen(l, { preroll: 300, silenceMs: 1200, timeoutSec: l.ears ? 2 : 8 });
    const t = (more.text ?? "").trim();
    if (!t) break;
    full = `${full} ${t}`;
  }
  return full;
}

/** "Hold on a sec": stop, keep this bot's reply and place, then wait for its name. */
async function holdOn(l: Live, botId: string, botName: string) {
  const turn = l.turn && !l.turn.cancelled ? l.turn : null;
  let resumeSeq = 0;
  if (turn) {
    turn.muted = true;
    // Where it was stopped (when you started talking, or now).
    const st = l.player ? await bridge<{ stopped?: { turn: string; seq: number } | null }>("/speech/stop", {}).catch(() => null) : null;
    const where = st?.stopped?.turn === turn.id ? st.stopped : null;
    // Not started yet: from the beginning. Interrupted: from the start of that sentence.
    resumeSeq = where ? sentenceStart(turn.phrases, where.seq) : turn.phrases.length && turn.spoke ? turn.phrases[0].seq : 0;
    l.turn = null;
  }
  const hold: Hold = { botId, name: botName, turn, resumeSeq };
  l.holds.set(botId, hold);
  await bridge("/speech/clear-stopped", {}).catch(() => {});
  await speakLine(l, l.local ? `Sure, take your time. Just say "${botName}" when you're ready.` : "Sure. Tap Resume when you're ready.", true);
  await waitWhileBusy(l);
  setPhase(l, "on-hold");
  // On hold: only this bot's name is listened for, on the phone itself. Anything else said is dropped
  // there and never reaches the transcript, a speech service or any bot.
  while (l.active && l.holds.get(botId) === hold) {
    if (micLent()) {
      await sleep(200); // you're dictating something else
      continue;
    }
    if (l.resumeAsked) {
      l.resumeAsked = false;
      return resume(l, hold, "continue");
    }
    if (!l.local) {
      await sleep(400);
      continue;
    }
    const r = await bridge<{ text?: string }>("/voice/hold-listen", { name: botName, timeoutSec: 20 }, 35_000).catch((e) => {
      l.note = (e as Error).message;
      return { text: "" };
    });
    const heard = (r.text ?? "").trim();
    if (!heard) continue;
    const w = wakeFrom(heard, botName);
    if (!w) continue; // its name in passing ("I told Maus…"): still on hold
    l.lines.push({ at: Date.now(), who: "you", text: heard });
    changed(l);
    return resume(l, hold, w.action, w.question);
  }
}

/** Off hold: continue the interrupted reply, answer a new question, or just listen. */
async function resume(l: Live, hold: Hold, action: "wake" | "continue" | "ask", question?: string) {
  l.holds.delete(hold.botId);
  const t = hold.turn;
  if (action === "continue" && t && !t.cancelled) {
    t.muted = false;
    l.turn = t;
    const rest = t.phrases.filter((p) => p.seq >= hold.resumeSeq);
    // It starts talking straight away: the breath before the first phrase belongs to the sentence before it.
    if (rest[0]?.items[0]?.kind === "pause" && rest[0].items.length > 1) rest[0] = { ...rest[0], items: rest[0].items.slice(1) };
    setPhase(l, rest.length || !t.done ? (rest.length ? "speaking" : "thinking") : "listening");
    if (rest.length) await play(l, t.id, rest, { flush: true });
    else if (t.done) await speakLine(l, "That was everything I had.", true);
    return;
  }
  if (action === "wake") {
    // Just the name: listen; "continue" next picks the reply up again (the turn is kept until then).
    l.woke = t && !t.cancelled ? hold : null;
    await speakLine(l, "Yes?", true);
    return;
  }
  if (t) dropTurn(t); // a new question: the rest of the interrupted reply is dropped
  if (action === "continue") return void (await speakLine(l, "Sorry, I'd finished that one. What's next?", true));
  if (question) {
    l.beatUntil = Date.now() + beatFor(question);
    startTurn(l, hold.botId, question, userName());
  }
}

/** Quiet this long on a call: let the recognizer check for itself. */
const CHECK_AFTER_MS = Number(process.env.MAUSDROID_CALL_CHECK_MS) || 6000; // (tests shorten it)

/** With its own ears a call just waits quietly, and ends after this long without a word. */
const EARS_QUIET_MS = Number(process.env.MAUSDROID_CALL_QUIET_MS) || 5 * 60_000;

async function conversation(l: Live, botId: string, reason: string) {
  const bot = getBot(botId);
  const botName = bot?.name ?? "Maus";
  const name = userName();
  await bridge("/voice/call-mode", { on: true }).catch(() => {});
  // Newer app: phrase player and on-device listening.
  const prefs = speechPrefs();
  const can = await bridge<{ canHold?: boolean }>("/speech/state", {}).catch(() => null);
  l.player = prefs.natural && Boolean(can);
  l.canHold = Boolean(can?.canHold);
  l.local = l.player && Boolean(await bridge<{ onDevice?: boolean }>("/voice/local-available", {}).then((r) => r.onDevice).catch(() => false));
  l.ears = l.player && (await ownEars().catch(() => false));
  if (l.ears) {
    l.local = true;
    void bridge("/voice/warm-ears", {}).catch(() => {});
  }
  if (l.player) void bridge("/speech/warm", voiceParams()).catch(() => {});
  // You started it, so you go first: no greeting to sit through. (Calls from the bot still say why they rang.)
  if (!l.ears || reason) await speakLine(l, reason ? `${shortGreeting(name)}, it's ${botName}. ${reason}` : greeting(name), true);
  // Ending for quiet is timed, not counted: the phone's recognizer gives up after a few seconds of
  // silence, and those quick give-ups aren't you going away. "Still there?" after 45 s of real quiet,
  // goodbye 30 s after that — and talking over the goodbye keeps the call going.
  const askAfter = Number(process.env.MAUSDROID_CALL_QUIET_MS) || 45_000; // (tests shorten it)
  const byeAfter = Math.round((askAfter * 2) / 3);
  let quietSince = Date.now();
  let askedThere = false;
  let carried: "speech" | null = null;
  let saidSorry = false;
  let failures = 0;
  while (l.active) {
    const waitStart = Date.now();
    await letGo(l); // nothing below asked for quiet any more
    if (micLent() || l.muted) {
      await sleep(200); // you're dictating something else, or muted: the call waits
      quietSince = Date.now();
      continue;
    }
    const w = carried ?? (await waitWhileBusy(l));
    carried = null;
    if (!l.active) break;
    if (Date.now() - waitStart > 400) quietSince = Date.now(); // Maus was talking: quiet counts from now
    let interrupted: Turn | null = null;
    let stoppedAt: { seq: number; fraction: number } | null = null;
    // It goes quiet while it finds out what the sound was, and loses nothing: the answer is still being got ready.
    const gentle = l.ears && l.canHold;
    let begun = false; // it had started saying the reply
    let overIt = false; // its voice was coming out at the time
    if (w === "speech") {
      if (gentle) {
        l.held = true;
        const st = await bridge<{ stopped?: { turn: string; seq: number } | null; fraction?: number }>("/speech/hold", {}).catch(() => null);
        overIt = Boolean(st?.stopped);
        if (st?.stopped && l.turn && st.stopped.turn === l.turn.id) stoppedAt = { seq: st.stopped.seq, fraction: Number(st.fraction ?? 0) };
      }
      // A background job that's now speaking its answer counts as the reply being interrupted.
      const speakingJob = [...l.background].reverse().find((b) => b.spoke && !b.cancelled);
      if (!(l.turn && !l.turn.cancelled) && speakingJob) {
        l.background = l.background.filter((b) => b !== speakingJob);
        l.turn = speakingJob;
      }
      const t = l.turn && !l.turn.cancelled ? l.turn : null;
      if (t && t.working && !t.spoke) {
        // It's working on a job in the background: talking doesn't cancel it.
        l.background.push(t);
        l.turn = null;
      } else if (t) {
        // Stop and keep quiet, but keep the reply until we know what you said.
        interrupted = t;
        begun = t.spoke;
        if (!gentle) {
          t.muted = true;
          stoppedAt = await stopInfo(l, t);
        }
      } else if (!gentle && l.lines.at(-1)?.who === "maus") l.lines[l.lines.length - 1].interrupted = true;
      l.interruptions++;
      void bridge<{ interruptMs?: number }>("/speech/state", {})
        .then((st) => {
          if ((st.interruptMs ?? -1) < 0) return;
          l.interruptMs.push(st.interruptMs!);
          try {
            recordVoice({ event: "interrupt", bot: getBot(l.botId)?.name ?? l.botId, tts: l.player ? "phrase player" : "plain", ttsEngine: voiceParams().engine, interruptMs: st.interruptMs });
          } catch {}
        })
        .catch(() => {});
    }
    if (!gentle || w !== "speech") setPhase(l, "listening");
    let heardVoice = w === "speech";
    let r: Heard;
    if (l.ears) {
      // Its own voice detector listens all the time, however softly you talk: nothing to wait for first. Short goes, so
      // a job that finishes in the background can speak up. After a cut-in, a few seconds decide if it was really you.
      r = await listen(l, { preroll: w === "speech" ? 1000 : 300, timeoutSec: w === "speech" ? (gentle ? 1 : 3) : 8 });
      l.blocked = Boolean(r.blocked);
      if ((r.text ?? "").trim()) l.unheard = 0;
      else if (r.missed) l.unheard++, changed(l);
      if (l.blocked && l.active && !micLentSince(waitStart)) {
        l.note = r.error ?? "";
        changed(l);
        await sleep(1500); // the screen says what to do; it picks up by itself once there's sound
        if (Date.now() - quietSince > EARS_QUIET_MS) break;
        continue;
      }
    } else if (w === "idle" && l.local) {
      // Wait for your voice first (the microphone is already open), then start the recognizer with
      // a long pre-roll — so it never times out on silence, and the start of your question is kept.
      const limit = (askedThere ? byeAfter : askAfter) - (Date.now() - quietSince);
      const v = await waitForVoice(l, Math.min(limit, CHECK_AFTER_MS));
      if (!l.active) break;
      heardVoice = v === "voice";
      if (v !== "quiet") r = await listen(l, { preroll: v === "voice" ? 1500 : 0 });
      // Still quiet: a soft voice (or a microphone that turns everything down) may never sound "loud enough" to be
      // noticed. Let the recognizer itself have a go now and then. Hearing nothing is normal here, not a fault.
      else if (limit > CHECK_AFTER_MS) {
        r = await listen(l, { preroll: 1500, timeoutSec: 8, once: true });
        if (r.error || !(r.text ?? "").trim()) r = { text: "" };
      } else r = { text: "" };
    } else r = await listen(l, { preroll: w === "speech" ? 500 : 0 });
    if (!l.active) break;
    if (r.error && micLentSince(waitStart)) continue;
    if (r.error && !r.missed) {
      if (interrupted) cancelTurn(l);
      const why = r.message ?? r.error;
      l.note = why;
      failures = ++l.listenFailures;
      if (/permission/i.test(r.error) || failures >= 4) {
        // Gives up cleanly: says why, then hangs up (no stuck call).
        await speakLine(l, `Sorry${name ? ` ${name}` : ""}, I can't hear you. ${why}`);
        await waitWhileBusy(l);
        break;
      }
      // Not silent: say it once, offer typing, and keep trying to listen.
      l.textReply = true;
      changed(l);
      if (failures === 1) {
        await speakLine(l, "Sorry, I'm having trouble hearing you. You can type your reply on the screen, and I'll keep trying to listen.");
        await waitWhileBusy(l);
      } else await sleep(1000);
      continue;
    }
    if (l.listenFailures) l.textReply = false;
    l.listenFailures = 0;
    failures = 0;
    let text = (r.text ?? "").trim();
    if (gentle && w === "speech") {
      const t = interrupted ?? l.background.find((b) => !b.done && !b.cancelled) ?? null;
      const saying = l.lines.filter((x) => x.who === "maus").slice(-2).map((x) => x.text).join(" ");
      if (!text || (overIt && isEcho(text, saying))) {
        // A noise, or its own voice in the microphone: carry on as if nothing happened.
        await letGo(l, overIt ? "false alarm" : "carry on");
        continue;
      }
      if (t && !t.done && !t.spoke && isNudge(text)) {
        l.lines.push({ at: Date.now(), who: "you", text });
        changed(l);
        continue; // the answer is on its way; asking again would only start it from the beginning
      }
    } else if (text && l.ears && Date.now() - waitStart < 4000 && isEcho(text, l.lines.at(-1)?.who === "maus" ? l.lines.at(-1)!.text : "")) continue; // the tail of its own last words
    if (!text && l.ears) {
      // A cough or a door, not you: pick the reply up again where it stopped.
      if (interrupted && !interrupted.cancelled) {
        // Nothing was cut off when it had just finished what it had to say: then there's nothing to repeat.
        const from = stoppedAt ? sentenceStart(interrupted.phrases, stoppedAt.seq) : begun ? Infinity : 0; // (written meanwhile, but not heard: all of it)
        if (from < Infinity || !interrupted.done) await resume(l, { botId, name: botName, turn: interrupted, resumeSeq: from }, "continue");
        else cancelTurn(l);
      } else if (Date.now() - quietSince > EARS_QUIET_MS) break; // nobody there: ends without a fuss
      continue;
    }
    if (!text) {
      if (interrupted) cancelTurn(l);
      // You spoke but it couldn't make out the words: ask again (at most every 20 s) instead of counting it as quiet.
      // Once until you're heard again, and it doesn't reset the quiet timer (so background noise can't keep a call open).
      if (heardVoice && r.missed && !r.error && !saidSorry) {
        saidSorry = true;
        await speakLine(l, "Sorry, I didn't catch that. Say it again?");
        continue;
      }
      const quiet = Date.now() - quietSince;
      if (!askedThere && quiet >= askAfter) {
        askedThere = true;
        quietSince = Date.now();
        await speakLine(l, "Are you still there?");
        continue;
      }
      if (askedThere && quiet >= byeAfter) {
        await speakLine(l, `I'll let you go${name ? `, ${name}` : ""}. Talk soon!`);
        // Talking over the goodbye keeps the call going.
        if ((await waitWhileBusy(l)) === "speech" && l.active) {
          askedThere = false;
          quietSince = Date.now();
          carried = "speech";
          continue;
        }
        break;
      }
      continue;
    }
    askedThere = false;
    saidSorry = false;
    quietSince = Date.now();
    l.note = "";
    if (speechPrefs().holdByVoice && isHoldRequest(text)) {
      l.lines.push({ at: Date.now(), who: "you", text });
      changed(l);
      if (!l.turn) await letGo(l, "stop");
      l.held = false; // (holding on stops the voice itself)
      await holdOn(l, botId, botName);
      continue;
    }
    // What talking over it meant: just listening ("yeah", "go on"), stop and listen ("wait, wait"),
    // drop it ("cancel that"), or something new (a correction or request).
    const working = l.background.filter((t) => !t.done && !t.cancelled);
    const kind = interrupted || working.length ? interruptionKind(text) : "content";
    if (kind === "backchannel") {
      if (l.held) await letGo(l);
      else if (interrupted && !interrupted.cancelled) await resume(l, { botId, name: botName, turn: interrupted, resumeSeq: stoppedAt ? sentenceStart(interrupted.phrases, stoppedAt.seq) : 0 }, "continue");
      continue; // no new request to the AI
    }
    // Really you, with something to say: now what it was saying ends.
    if (l.held) {
      if (!interrupted && l.lines.at(-1)?.who === "maus") l.lines[l.lines.length - 1].interrupted = true;
      await letGo(l, "stop");
    }
    let note = "";
    if (interrupted) {
      const { heard, unheard } = heardText(interrupted.phrases, stoppedAt);
      // Playback-aware: the AI knows exactly what you heard before you cut in.
      note = `(You were interrupted mid-reply. They heard: "${heard || "nothing yet"}". They did NOT hear: "${unheard || "—"}". Don't repeat what they heard; answer what they said now.)`;
    }
    if (kind === "yield") {
      l.lines.push({ at: Date.now(), who: "you", text });
      changed(l);
      if (interrupted) cancelTurn(l);
      l.carryNote = note; // used with whatever they say next
      continue; // stop talking and listen
    }
    if (kind === "cancel") {
      l.lines.push({ at: Date.now(), who: "you", text });
      if (interrupted) cancelTurn(l);
      for (const t of working) dropTurn(t);
      l.background = [];
      await speakLine(l, "Okay, I've stopped that.");
      continue;
    }
    if (working.length) note = `${note}${note ? " " : ""}(You're still working in the background on: "${working.map((t) => t.asked).join('", "')}". If this changes that, take it into account.)`;
    if (l.carryNote) (note = `${l.carryNote} ${note}`.trim()), (l.carryNote = "");
    // Woken by name alone: "continue" picks the reply up again; anything else is a new turn.
    const woke = l.woke;
    l.woke = null;
    if (woke?.turn && /^(?:please\s+)?(?:continue|carry on|go on|keep going|go ahead|resume|where were we|you were saying)\b/i.test(text)) {
      l.lines.push({ at: Date.now(), who: "you", text });
      await resume(l, woke, "continue");
      continue;
    }
    if (woke?.turn) dropTurn(woke.turn);
    if (interrupted) cancelTurn(l);
    if (speechPrefs().smartWaiting) text = await finishThought(l, text);
    if (!l.active) break;
    l.lines.push({ at: Date.now(), who: "you", text });
    changed(l);
    if (isGoodbye(text)) {
      await speakLine(l, `Bye${name ? ` ${name}` : ""}! Talk soon.`);
      await waitWhileBusy(l);
      break;
    }
    l.beatUntil = Date.now() + beatFor(text);
    l.background = l.background.filter((t) => !t.done && !t.cancelled);
    startTurn(l, botId, text, name, note);
  }
}

/** Where the reply was when you cut in: which phrase, and how much of it you'd heard. */
async function stopInfo(l: Live, t: Turn): Promise<{ seq: number; fraction: number } | null> {
  if (!l.player) return null;
  const st = await bridge<{ stopped?: { turn: string; seq: number } | null; fraction?: number }>("/speech/stop", {}).catch(() => null);
  return st?.stopped?.turn === t.id ? { seq: st.stopped.seq, fraction: Number(st.fraction ?? 0) } : null;
}

/** The beat before answering, scaled by the setting (quick / normal / relaxed). */
export function beatFor(text: string): number {
  const p = speechPrefs();
  if (!p.smartWaiting) return 0;
  return Math.round(beatMs(text) * (p.beat === "quick" ? 0.6 : p.beat === "relaxed" ? 1.5 : 1));
}
