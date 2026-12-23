import { bridge } from "./bridge.ts";

/**
 * Handing the microphone over. Android gives every other app pure silence while DanDroid holds the microphone in
 * phone-call mode, and a call on hold or a paused podcast holds it for as long as it lasts. So before you dictate
 * (Google's speech pop-up, the assistant), DanDroid lets go of it, and takes it back when you've finished.
 */
let until = 0;
export const micLent = () => Date.now() < until;
/** True if it was lent out at any time since `at`: a listen that failed then isn't a fault. */
export const micLentSince = (at: number) => until > at;

/** Calls and podcasts stop listening while DanDroid itself takes down what you say; the phone keeps the microphone usable. */
export const pauseCallsFor = (ms: number) => void (until = Date.now() + ms);

export async function lendMic(ms = 45_000) {
  until = Date.now() + ms;
  // An older app can't keep it free, only let go of it.
  await bridge("/voice/lend-mic", { ms }, 1000).catch(() => bridge("/voice/watch-stop", {}, 1000)).catch(() => {});
}

export async function micBack() {
  until = Math.min(until, Date.now());
  await bridge("/voice/lend-mic", { ms: 0 }, 1000).catch(() => {});
}
