import { useEffect, useState } from "preact/hooks";
import { api } from "./api.ts";

/** Whether DanDroid can hear by itself, or could after one download. */
export interface Ears { ready: boolean; canGet: boolean; bytes: number; downloading: boolean; progress: number | null; error: string | null }
export const getEars = () => api<Ears>("voice/ears").catch(() => ({ ready: false, canGet: false, bytes: 0, downloading: false, progress: null, error: null }) as Ears);

/** Asked once, before the first conversation: get DanDroid's own listener. */
export function EarsSetup({ first, onReady, onSkip }: { first: Ears; onReady: () => void; onSkip: () => void }) {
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
    api("voice/ears", { body: {} }).then(() => setAsked(true), (x) => setFailed((x as Error).message));
  };
  const mb = Math.max(1, Math.round(first.bytes / 1e6));
  return (
    <div class="voice-setup">
      <h2>Let DanDroid hear you</h2>
      <p>It has its own listener, so it no longer relies on Google's. {first.bytes ? `It's one ${mb} MB download, free, and what` : "What"} you say stays on your phone.</p>
      {asked ? (
        <>
          <progress max={1} value={e.progress ?? undefined} aria-label="Download" />
          <p class="muted">{e.progress !== null && e.progress >= 1 ? "Unpacking…" : "Downloading…"} We'll start as soon as it's ready.</p>
        </>
      ) : (
        <button class="btn primary" onClick={get}>{failed ? "Try again" : first.bytes ? `Download (${mb} MB)` : "Switch it on"}</button>
      )}
      {failed ? <p class="voice-fail">{failed}</p> : null}
      <button class="voice-skip" onClick={onSkip}>Use Google's listener this time</button>
    </div>
  );
}
