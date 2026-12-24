import type { PlayItem } from "./speech-style.ts";

/**
 * Small in-breaths where a person would take one: in the gap before a sentence, once enough has been said. Not every
 * time and never on a beat, and each a little longer or softer than the last. Plain code: no AI, and the voice itself
 * doesn't change (the sound is made by SpeechPlayer.kt).
 */
export interface Lungs { said: number }

const words = (t: string) => (t.match(/[A-Za-z0-9][^\s]*/g) ?? []).length;
/** Said since the last breath before another makes sense, and the shortest sentence worth breathing in for. */
const ENOUGH = 9, WORTH = 5;

export type Breath = { kind: "clip"; name: string; ms?: number; level?: number; seed?: number };

export function withBreaths<T extends PlayItem>(items: T[], lungs: Lungs, rnd: () => number = Math.random): T[] {
  const out: T[] = [];
  items.forEach((it, i) => {
    if (it.kind === "clip") { if (/^(breath|sigh|laugh)$/.test(it.name)) lungs.said = 0; out.push(it); return; }
    const next = items[i + 1];
    if (it.kind === "pause" && it.ms >= 120 && next?.kind === "speech" && items[i - 1]?.kind !== "clip") {
      const coming = words(next.text);
      // The more that's been said, and the more there is to say, the likelier. Even then, sometimes not.
      const chance = lungs.said < ENOUGH || coming < WORTH ? 0 : Math.min(0.8, (lungs.said + coming - 8) / 30);
      if (rnd() < chance) {
        const deep = Math.min(1, coming / 24);
        const ms = Math.round(200 + 130 * deep + 90 * rnd());
        // It sits in the gap that was there, so the talk doesn't slow down much.
        const breath = { ...it, kind: "clip", name: "breath", ms, level: Math.round((0.5 + 0.25 * deep + 0.25 * rnd()) * 100) / 100, seed: 1 + Math.floor(rnd() * 1e6) };
        out.push({ ...it, ms: Math.max(40, Math.round((it.ms - ms) * 0.6)) }, breath as unknown as T, { ...it, ms: 40 });
        lungs.said = 0;
        return;
      }
    }
    if (it.kind === "speech") lungs.said += words(it.text);
    out.push(it);
  });
  return out;
}
