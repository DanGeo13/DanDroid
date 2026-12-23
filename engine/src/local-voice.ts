/**
 * DanDroid's on-phone voice (Phase 8): speech recognition (Parakeet or Moonshine, + Silero voice detection) and voices
 * (Piper, Kitten, Kokoro) that run inside the Android app with sherpa-onnx — free, private, offline.
 * Off by default: the phone's own recognizer and voices are used until the person switches these on.
 * If an on-phone part fails, the app falls back to the phone's own speech by itself.
 */
import { bridge, bridgeAvailable } from "./bridge.ts";
import { settings, updateSettings } from "./settings.ts";

export const VOICE_ENGINES: Record<string, string> = { "dandroid-warm": "kokoro-warm", "dandroid-kokoro": "kokoro-en", "dandroid-kitten": "kitten-nano-en", "dandroid-piper": "piper-amy" };
/** What it hears with: the accurate one, and the small one it managed with before. */
export const BIG_EARS = "parakeet-en";
const SMALL_EARS = "moonshine-tiny-en";
export const EARS = [BIG_EARS, SMALL_EARS];
export const VOICE_MODELS = [...EARS, "silero-vad", ...Object.values(VOICE_ENGINES)];

export type VoiceModelState = { id: string; kind: "stt" | "vad" | "tts"; label: string; bytes: number; installed: boolean; downloading: boolean; error?: string };
export type LocalVoiceStatus = {
  available: boolean;
  library: boolean;
  listenReady: boolean;
  /** The recognizer in use, and whether this phone has the memory for the accurate one (newer app). */
  listenModel?: string | null;
  bigEarsFit?: boolean;
  lastListenMs?: number;
  lastSpeakMs?: number;
  models: VoiceModelState[];
  engines: { name: string; label: string }[];
  download: { id: string; done: number; total: number } | null;
  freeBytes?: number;
  lastListenError?: string;
  lastSpeakError?: string;
  error?: string;
  /** What DanDroid uses now. */
  listenEngine: "phone" | "local";
  voiceEngine: string;
};

export const isLocalEngine = (e?: string | null) => Boolean(e && e in VOICE_ENGINES);

export async function status(): Promise<LocalVoiceStatus> {
  const v = settings().voice;
  const using = { listenEngine: v.listenEngine === "local" ? ("local" as const) : ("phone" as const), voiceEngine: v.ttsEngine ?? "" };
  const none = { available: false, library: false, listenReady: false, models: [], engines: [], download: null, ...using };
  if (!bridgeAvailable()) return { ...none, error: "Needs the Android app." };
  try {
    const st = await bridge<Omit<LocalVoiceStatus, "available" | "listenEngine" | "voiceEngine">>("/local-voice/status");
    // Its own listener is used as soon as it's on the phone, unless you chose the phone's in Settings.
    return { ...st, available: true, ...using, listenEngine: v.listenEngine ?? (st.listenReady ? "local" : "phone") };
  } catch (e) {
    return { ...none, error: /unknown \/local-voice/.test(String(e)) ? "Update the DanDroid app to get on-phone voice." : (e as Error).message };
  }
}

/** DanDroid can hear by itself: its own recognizer is on the phone, and you haven't chosen the phone's instead. */
export async function ownEars(): Promise<boolean> {
  if (settings().voice.listenEngine === "phone") return false;
  const st = await status();
  return Boolean(st.listenReady);
}

/** The recognizer this phone should have. */
export const bestEars = (st: LocalVoiceStatus) => (st.bigEarsFit && st.models.some((m) => m.id === BIG_EARS) ? BIG_EARS : SMALL_EARS);

async function modelId(id: string) {
  const m = VOICE_ENGINES[id] ?? (id === "listen" || id === "recognition" ? bestEars(await status()) : id);
  if (!VOICE_MODELS.includes(m)) throw new Error(`Unknown voice model "${id}". Choose one of: ${VOICE_MODELS.join(", ")}.`);
  return m;
}

export async function download(id: string) {
  const m = await modelId(id);
  await bridge("/local-voice/download", { id: m });
  return m;
}

/** Copies voice files picked on the phone (content:// links from its file picker); the app recognises each by its fingerprint. */
export async function importFiles(uris: string[]) {
  if (!Array.isArray(uris) || !uris.length) throw new Error("No files were picked.");
  if (uris.some((u) => !/^content:\/\//.test(String(u)))) throw new Error("Pick the files with the phone's file picker.");
  return bridge<{ ok: boolean; loading: string[]; skipped: string[]; needsVoiceDetection: boolean }>("/local-voice/import", { uris: uris.map(String) });
}

export async function remove(id: string) {
  const m = await modelId(id);
  await bridge("/local-voice/delete", { id: m });
  const other = EARS.includes(m) && (await status()).listenReady; // the other recognizer carries on
  // Stop using what was deleted (the phone's own speech takes over).
  updateSettings((s) => {
    if (((EARS.includes(m) && !other) || m === "silero-vad") && s.voice.listenEngine === "local") s.voice.listenEngine = "phone";
    if (s.voice.ttsEngine && VOICE_ENGINES[s.voice.ttsEngine] === m) { s.voice.ttsEngine = undefined; s.voice.voiceName = undefined; }
  });
  return m;
}

/** Switches listening to the on-phone recognizer ("local") or back to the phone's own ("phone"). */
export function setListen(engine: "phone" | "local") {
  updateSettings((s) => { s.voice.listenEngine = engine; });
}

/** Uses an on-phone voice for replies, calls and podcasts ("" or "phone" = back to the phone's own default voice). */
export function setVoice(engine: string, voiceName?: string) {
  if (engine && engine !== "phone" && !isLocalEngine(engine)) throw new Error(`Not an on-phone voice. Choose one of: ${Object.keys(VOICE_ENGINES).join(", ")}.`);
  updateSettings((s) => {
    s.voice.ttsEngine = engine && engine !== "phone" ? engine : undefined;
    s.voice.voiceName = engine && engine !== "phone" ? voiceName || undefined : undefined;
  });
}
