import { withBreaths, type Lungs } from "./breaths.ts";
import { enqueueSpeech } from "./speech-queue.ts";
import { bridge, bridgeAvailable } from "./bridge.ts";
import { onTurnEnd, sendToBot } from "./agent.ts";
import { getBot, listBots } from "./bots.ts";
import { settings, speechPrefs } from "./settings.ts";
import { CUE_GUIDE, SPOKEN_STYLE, atPace, planPhrase, plainForSpeech, pronounce, stripCues, type PlayItem } from "./speech-style.ts";
import { NaturalChunker, pauseAfter } from "./natural-speech.ts";
import { MOOD_ENGINE, MOOD_GUIDE, deliver, feelingOf, type Said } from "./delivery.ts";
import { withPace } from "./pace.ts";
import { spokenWords } from "./spoken-words.ts";
import { notifyUser } from "./notify.ts";
import { emit } from "./events.ts";
import type { Attachment } from "./files.ts";

/**
 * Voice and the digital assistant. Speech in and out use the phone's own
 * speech recognition and voice (free, works with any bot, including your
 * Claude / ChatGPT / Gemini subscriptions). API and local voices can be added
 * later as other engines.
 */

/** Makes a reply nicer to listen to: no Markdown symbols or long links. */
export function speakable(text: string): string {
  return text
    .replace(/```[\s\S]*?```/g, " (code) ")
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
    .replace(/https?:\/\/\S+/g, "a link")
    // Table rules, headings, quotes and bullets; a table's cells become a short list.
    .replace(/^[\s|:-]*-{3,}[\s|:-]*$/gm, "")
    .replace(/^\s*(?:#{1,6}|>)\s+/gm, "")
    .replace(/^\s*[-•*]\s+/gm, "")
    .replace(/^\s*\|\s*|\s*\|\s*$/gm, "")
    .replace(/\s*\|\s*/g, ", ")
    .replace(/[*`]/g, "")
    .replace(/_+/g, " ")
    // Each line is its own thought: without a stop, a list runs into one long sentence.
    .replace(/([^\s.!?:,;])[ \t]*\n\s*/g, "$1. ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 3000);
}

/** The words as they're said: prices, dates and shorthand in full, then your pronunciations. */
const toSay = (text: string) => pronounce(plainForSpeech(speakable(stripCues(text).split("\n").map(spokenWords).join("\n"))));

/** The voice chosen in Settings: speed, engine (e.g. Kokoro), voice and pitch. */
export function voiceParams() {
  const v = settings().voice;
  return { rate: atPace(v.rate, v.ttsEngine), engine: v.ttsEngine ?? "", voice: v.voiceName ?? "", pitch: v.pitch ?? 1 };
}

/** What the person is told when the phone can't speak: the words stay on screen. */
export const SPEECH_FALLBACK_NOTICE = "I couldn't speak that out loud, so it's shown on the screen instead.";
let speechNoticed = false;
/** Speaking failed everywhere: say so once (not per sentence) and keep the text on screen. Returns true the first time. */
export function speechFailed(): boolean {
  if (speechNoticed) return false;
  speechNoticed = true;
  emit("voice.notice", { message: SPEECH_FALLBACK_NOTICE });
  return true;
}
/** Speaking worked again: a later failure is worth one new notice. */
export const speechWorked = () => void (speechNoticed = false);

let playerSeen: { ok: boolean; at: number } | null = null;
/** The phone has the phrase player (newer app); checked again after a minute if not. */
async function hasPlayer(): Promise<boolean> {
  if (playerSeen && (playerSeen.ok || Date.now() - playerSeen.at < 60_000)) return playerSeen.ok;
  const ok = await bridge("/speech/state", {}, 3000).then(() => true).catch(() => false);
  playerSeen = { ok, at: Date.now() };
  return ok;
}

/** Adds the in-breaths, or takes them all out when they're switched off in Settings. */
export const breathe = <T extends PlayItem>(items: T[], lungs: Lungs): T[] => (speechPrefs().breaths ? withBreaths(items, lungs) : items.filter((i) => i.kind !== "clip" || i.name !== "breath"));

/** Text → what the phrase player plays: phrases with any delivery cues (pauses, speed, pitch, reactions). */
export function speechItems(text: string, o: { engine?: string; theirs?: string } = {}) {
  // A sentence at a time (very short ones together), with the pause a person would leave: the player trims silence.
  const c = new NaturalChunker({ firstWords: 3, minWords: 5, maxWords: 32 });
  const tidy = text.replace(/^[\s|:-]*-{3,}[\s|:-]*$/gm, "").replace(/```[\s\S]*?```/g, " (code) ");
  const pieces = [...c.push(`${tidy}\n`), ...c.flush()];
  const { reactions, naturalPauses, beat, emotionalDelivery } = speechPrefs();
  const moods = emotionalDelivery && (o.engine ?? settings().voice.ttsEngine) === MOOD_ENGINE;
  const state: Said = { feeling: feelingOf(o.theirs), mood: "normal" };
  let gap = 0;
  return pieces.flatMap((p, seq) => {
    // A heading or list item with no full stop still ends like a sentence.
    const said = speakable(p.text);
    const whole = p.after === "topic" && /[A-Za-z0-9)]$/.test(said) ? `${said}.` : said;
    const items = (moods ? deliver(whole, state, naturalPauses ? pauseAfter("sentence", beat) : 0, naturalPauses ? gap : 0) : planPhrase(whole)).filter((i) => reactions || i.kind !== "clip");
    if (naturalPauses && gap && items[0]?.kind === "speech") items.unshift({ kind: "pause", ms: gap });
    if (items.length) gap = pauseAfter(p.after, beat);
    return items.map((it) => ({ ...it, seq }));
  });
}

/**
 * Speaks text; with wait=true returns only when the phone has finished speaking (for calls).
 * Returns false when speaking failed (the text stays on screen, and the person is told once).
 */
export async function speak(text: string, wait = false, voiceOverride?: { engine?: string; voice?: string }, theirs = ""): Promise<boolean> {
  if (!bridgeAvailable() || !text.trim()) return true;
  const vp = { ...voiceParams(), ...(voiceOverride ?? {}), ...(voiceOverride?.engine !== undefined ? { rate: atPace(settings().voice.rate, voiceOverride.engine) } : {}) };
  // Natural speech: phrase by phrase through the voice engine (e.g. Phonon), with delivery cues.
  if (speechPrefs().natural && (await hasPlayer())) {
    const items = speechItems(text, { engine: vp.engine, theirs });
    if (!items.length) return true;
    const ok = await enqueueSpeech({ items: breathe(withPace(items, speechPrefs().paceVariety), { said: 0 }), turn: "read", flush: true, ...vp }).then(() => true).catch(() => false);
    if (ok) {
      if (wait) for (let i = 0; i < 900; i++) {
        await new Promise((r) => setTimeout(r, 200));
        const st = await bridge<{ speaking?: boolean }>("/speech/state", {}).catch(() => ({ speaking: false }));
        if (!st.speaking) break;
      }
      speechWorked();
      return true;
    }
  }
  // The next option once; if that fails too, the text on screen is all there is (no more tries).
  const spoke = await bridge("/voice/speak", { text: toSay(text), ...vp, wait }, wait ? 180_000 : 60_000).then(() => true).catch(() => false);
  if (spoke) speechWorked();
  else speechFailed();
  return spoke;
}

/** Adds a piece to what's being said, without waiting (calls speak replies as they arrive). */
export async function say(text: string, flush = false): Promise<boolean> {
  const t = toSay(text);
  if (!bridgeAvailable() || !t) return true;
  const ok = await bridge("/voice/say", { text: t, ...voiceParams(), flush }, 15_000).then(() => true).catch(() => false);
  if (ok) speechWorked();
  else speechFailed();
  return ok;
}

/** You're about to talk: stops a reply being read out, so the microphone hears you. Calls and podcasts look after themselves. */
export async function hush(): Promise<boolean> {
  if (!bridgeAvailable() || (await import("./call-session.ts")).inCall()) return false;
  const st = await bridge<{ speaking?: boolean; current?: { turn?: string } | null }>("/speech/state", {}, 1000).catch(() => null);
  if (st && (!st.speaking || (st.current && st.current.turn !== "read"))) return false;
  await bridge("/voice/stop", {}, 1000).catch(() => {});
  return true;
}

/** Messages you said aloud are answered out loud (setting: "voice" / "always" / "never"). */
const spokenTo = new Map<string, string>();
/** Tone cues for the AI, to suit the voice that will read the reply. */
export const cueGuide = () => (settings().voice.ttsEngine === MOOD_ENGINE && speechPrefs().emotionalDelivery ? MOOD_GUIDE : CUE_GUIDE);
/** What the person last said to the assistant: the app posts the reply to be read out on its own, a moment later. */
let lastAsked = { text: "", at: 0 };
export const justAsked = () => (Date.now() - lastAsked.at < 180_000 ? lastAsked.text : "");
export function sendByVoice(botId: string, text: string) {
  // The answer will be heard: spoken style, with optional delivery cues (never shown in the chat).
  const p = speechPrefs();
  const hint = p.natural ? `(Said aloud; your reply is read out.\n${SPOKEN_STYLE}\n${cueGuide()})` : undefined;
  const msg = sendToBot(botId, text, "voice", [], undefined, hint);
  // DanDroid's own voices take a moment to load: do it while the answer is written.
  if (/^dandroid-/.test(settings().voice.ttsEngine ?? "") && bridgeAvailable()) void bridge("/speech/warm", voiceParams()).catch(() => {});
  spokenTo.set(msg.id, text);
  return msg;
}

onTurnEnd((_botId, reply, info) => {
  const mode = settings().voice.readReplies;
  const ids = info.msgIds ?? [];
  const theirs = ids.map((id) => spokenTo.get(id) ?? "").join(" ").trim();
  const asked = ids.map((id) => spokenTo.delete(id)).some(Boolean);
  if (mode === "always" || (mode === "voice" && asked)) void speak(reply, false, undefined, theirs);
});

export function assistantBot() {
  const id = settings().assistant.botId;
  const bots = listBots().filter((b) => !b.hidden);
  return (id && getBot(id)) || bots.find((b) => b.pinned) || bots[0];
}

/**
 * The assistant asks a bot and waits for the answer (up to `waitMs`). Long
 * jobs keep running; the person gets a notification when they finish.
 */
export interface ScreenContext {
  app?: string;
  url?: string;
  text?: string;
}

export function askAssistant(text: string, attachments: Attachment[] = [], screen?: ScreenContext, waitMs = 75_000): Promise<{ botId: string; botName: string; reply: string | null }> {
  const bot = assistantBot();
  if (!bot) throw new Error("Create a bot first.");
  return new Promise((resolve) => {
    let done = false;
    let asked = "";
    const off = onTurnEnd((_botId, reply, info) => {
      if (!info.msgIds?.includes(asked) || done) return;
      done = true;
      off();
      clearTimeout(t);
      resolve({ botId: bot.id, botName: bot.name, reply });
    });
    const t = setTimeout(() => {
      if (done) return;
      done = true;
      off();
      resolve({ botId: bot.id, botName: bot.name, reply: null });
      // Still working: send the answer as a notification when it's ready.
      const later = onTurnEnd((_botId, reply, info) => {
        if (!info.msgIds?.includes(asked)) return;
        later();
        void notifyUser({ title: `${bot.emoji} ${bot.name}`, body: reply.slice(0, 400) || "Finished.", botId: bot.id, priority: "high" });
      });
    }, waitMs);
    // What was on screen when the assistant was opened (only when the person allows it).
    const parts = [text];
    if (screen && (screen.text || screen.url || screen.app)) {
      parts.push(
        `\n[Screen context — what the person was looking at when they asked${screen.app ? `, in ${screen.app}` : ""}${screen.url ? `, page ${screen.url}` : ""}. Use it only if relevant; it may include private info.]${screen.text ? `\n${screen.text.slice(0, 6000)}` : ""}`,
      );
    }
    const sp = speechPrefs();
    lastAsked = { text, at: Date.now() };
    asked = sendToBot(bot.id, parts.join("\n"), "assistant", attachments, undefined, settings().assistant.speak && sp.natural ? `(Your reply is read out.\n${SPOKEN_STYLE}\n${cueGuide()})` : undefined).id;
  });
}
