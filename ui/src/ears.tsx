import { useEffect, useState } from "preact/hooks";
import { api } from "./api.ts";

/** Whether DanDroid can hear by itself, or could after one download. */
export interface Ears { ready: boolean; /** It can hear, but a much better listener is one download away. */ better?: boolean; canGet: boolean; bytes: number; downloading: boolean; progress: number | null; error: string | null }
export const getEars = () => api<Ears>("voice/ears").catch(() => ({ ready: false, canGet: false, bytes: 0, downloading: false, progress: null, error: null }) as Ears);

const LATER = "ears-later";
/** Offer the better listener now? "Not now" is respected; it stays in Settings. */
export const offerBetter = (e: Ears) => Boolean(e.better && !e.downloading && !localStorage.getItem(LATER));

/** Asked once, before the first conversation: get DanDroid's own listener. */
export function EarsSetup({ first, onReady, onSkip, brief }: { first: Ears; /** During a conversation: short, so the buttons fit under the orb. */ brief?: boolean; onReady: () => void; onSkip: () => void }) {
  const [e, setE] = useState(first);
  const [asked, setAsked] = useState(first.downloading);
  const [failed, setFailed] = useState("");
  useEffect(() => {
    if (!asked) return;
    const t = setInterval(() => void getEars().then((n) => {
      setE(n);
      if (n.ready) onReady();
      else if (n.error && !n.downloading) setFailed(n.error), setAsked(false);
    }), 700);
    return () => clearInterval(t);
  }, [asked]);
  const get = () => {
    setFailed("");
    // It can already hear, so the conversation starts now and the better listener takes over when it's here.
    api("voice/ears", { body: first.better ? { better: true } : {} }).then(() => (first.better ? onReady() : setAsked(true)), (x) => setFailed((x as Error).message));
  };
  const mb = Math.max(1, Math.round(first.bytes / 1e6));
  return (
    <div class="voice-setup">
      {brief ? null : <h2>{first.better ? "Hear you properly" : "Let DanDroid hear you"}</h2>}
      {brief ? <p>I'm not catching your words. My better listener is a free {mb} MB download (use Wi-Fi).</p> : first.better ? <p>A far more accurate listener, so you can just talk normally. It's one {mb} MB download, free, and what you say stays on your phone. Use Wi-Fi. You can talk while it downloads; it takes over by itself.</p> : <p>It has its own listener, so it no longer relies on Google's. {first.bytes ? `It's one ${mb} MB download, free, and what` : "What"} you say stays on your phone.</p>}
      {asked ? (
        <>
          <progress max={1} value={e.progress ?? undefined} aria-label="Download" />
          <p class="muted">{e.progress !== null && e.progress >= 1 ? "Unpacking…" : "Downloading…"} We'll start as soon as it's ready.</p>
        </>
      ) : (
        <button class="btn primary" onClick={get}>{failed ? "Try again" : first.bytes ? `Download (${mb} MB)` : "Switch it on"}</button>
      )}
      {failed ? <p class="voice-fail">{failed}</p> : null}
      <button class="voice-skip" onClick={() => (first.better && localStorage.setItem(LATER, "1"), onSkip())}>{first.better ? "Not now" : "Use Google's listener this time"}</button>
    </div>
  );
}
