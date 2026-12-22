import { useEffect, useState } from "preact/hooks";
import { api } from "./api.ts";
import { toast } from "./actions.tsx";

type Word = { word: string; heardAs?: string[] };

/** "Words I use": names and places dictation should listen for and spell your way. Suggestions are only added when you tap them. */
export function WordsIUse() {
  const [d, setD] = useState<{ words: Word[]; suggestions: string[]; max: number } | null>(null);
  const [word, setWord] = useState("");
  const [heard, setHeard] = useState("");
  const load = () => void api<any>("dictation/words").then(setD).catch(() => setD(null));
  useEffect(load, []);
  if (!d) return null;
  const act = (p: Promise<unknown>, done?: () => void) => void p.then(() => (done?.(), load())).catch((e) => toast(`⚠️ ${(e as Error).message}`));
  const add = (w: string, as = "", done?: () => void) =>
    act(api("dictation/words", { body: { word: w, heardAs: as.split(",").map((x) => x.trim()).filter(Boolean) } }), done);
  return (
    <div class="section" id="words-i-use">
      <h2>Words I use</h2>
      <p class="help">Names, places and school words. When you talk to DanDroid, it listens for these and spells them your way. The list is kept on this phone and given to your phone's speech app (usually Google's) as hints.</p>
      {d.words.map((w) => (
        <div class="toggle" key={w.word}>
          <span style={{ overflowWrap: "anywhere" }}>
            <strong>{w.word}</strong>
            {w.heardAs?.length ? <span class="muted"> · often heard as “{w.heardAs.join("”, “")}”</span> : null}
          </span>
          <button class="btn secondary small" aria-label={`Remove ${w.word}`} onClick={() => act(api(`dictation/words/${encodeURIComponent(w.word)}`, { method: "DELETE" }))}>Remove</button>
        </div>
      ))}
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (word.trim()) add(word, heard, () => (setWord(""), setHeard("")));
        }}
      >
        <div class="field">
          <label for="own-word">Word or name</label>
          <input id="own-word" maxLength={60} placeholder="Odette" value={word} onInput={(e) => setWord((e.target as HTMLInputElement).value)} />
        </div>
        <div class="field">
          <label for="own-heard">Often heard as (optional)</label>
          <input id="own-heard" maxLength={200} placeholder="oh debt" value={heard} onInput={(e) => setHeard((e.target as HTMLInputElement).value)} />
        </div>
        <button class="btn small" type="submit" disabled={!word.trim() || d.words.length >= d.max}>Add word</button>
      </form>
      {d.words.length >= d.max ? <p class="help">The list is full ({d.max} words). Remove one to add another.</p> : null}
      {d.suggestions.length && d.words.length < d.max ? (
        <>
          <p class="help" style={{ marginTop: ".8rem" }}>From your places, bots and messages. Tap to add:</p>
          <div class="inline" style={{ gap: ".4rem", flexWrap: "wrap" }}>
            {d.suggestions.map((s) => <button class="btn secondary small" key={s} onClick={() => add(s)}>+ {s}</button>)}
          </div>
        </>
      ) : null}
    </div>
  );
}
