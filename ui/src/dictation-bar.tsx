/** While you dictate, in the message box: your voice as a moving line, with Cancel, Done and Send. */
import { useEffect, useRef } from "preact/hooks";
import { api } from "./api.ts";
import { IconSend, IconStop, IconX } from "./icons.tsx";

const BARS = 24;
export function DictationBar({ onCancel, onDone, onSend }: { onCancel: () => void; onDone: () => void; onSend: () => void }) {
  const row = useRef<HTMLDivElement>(null);
  // The real microphone level, newest on the right. It stays a row of dots while the phone can't report one.
  useEffect(() => {
    let gone = false;
    let quietest = -60;
    const levels: number[] = Array(BARS).fill(0);
    const ask = async () => {
      const db = Number((await api("voice/level").catch(() => null))?.level ?? -90);
      if (gone) return;
      if (db > -89) quietest = db < quietest ? db : quietest + 0.05;
      levels.shift();
      levels.push(db < -89 ? 0 : Math.min(1, Math.max(0, (db - quietest - 6) / 28)));
      [...(row.current?.children ?? [])].forEach((el, i) => (el as HTMLElement).style.setProperty("--v", levels[i].toFixed(2)));
      setTimeout(ask, 90);
    };
    void ask();
    return () => void (gone = true);
  }, []);
  return (
    <div class="dictating">
      <button class="send mic" aria-label="Cancel dictation" onClick={onCancel}><IconX /></button>
      <div class="dictating-line" ref={row} role="status" aria-label="Listening">{Array.from({ length: BARS }, (_, i) => <i key={i} />)}</div>
      <button class="send mic" aria-label="Done talking" onClick={onDone}><IconStop /></button>
      <button class="send" aria-label="Send what I said" onClick={onSend}><IconSend /></button>
    </div>
  );
}
