import { bridge, bridgeAvailable } from "./bridge.ts";

/** What the phone is doing right now, as Android reports it (PhoneAudio.kt). Nothing here is guessed. */
export interface PhoneState {
  /** DanDroid is open on the screen. */
  visible: boolean;
  /** Earbuds, headphones and Bluetooth audio connected now. */
  devices: { name: string; kind: "wired" | "bluetooth" }[];
  /** A phone or app call is ringing or going on. */
  inCall: boolean;
  /** An app is using the microphone (dictation, a voice note). */
  recording: boolean;
  /** DanDroid is already saying something (a reply, a podcast). */
  speaking: boolean;
}

/** null when there's no phone, or its app is too old to say. */
export async function phoneState(): Promise<PhoneState | null> {
  if (!bridgeAvailable()) return null;
  return bridge<PhoneState>("/audio/state", {}, 3000).catch(() => null);
}
