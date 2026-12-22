import { useEffect, useRef, useState } from "preact/hooks";
import { api } from "./api.ts";

type CallsSaved = { total: number; quick: number; saved: number; routine: number; reused: number };

type Answer = {
  id: string; title: string; bot: string; example: string; reads: string[]; code: string;
  state: "on" | "off" | "resting"; reason?: string; runs: number; aiCallsSaved: number; lastUsed: string | null;
};

const touch = { minHeight: 48, minWidth: 48, maxWidth: "100%", overflowWrap: "anywhere", whiteSpace: "normal" } as const;

export function Learned() {
  const [answers, setAnswers] = useState<Answer[]>();
  const [saved, setSaved] = useState<CallsSaved>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const latest = useRef(0);

  async function load() {
    const request = ++latest.current;
    void api<{ callsSaved: CallsSaved }>("usage-ledger?days=7")
      .then(data => { if (request === latest.current) setSaved(data.callsSaved); })
      .catch(() => { if (request === latest.current) setSaved(undefined); });
    try {
      const rows = await api<Answer[]>("learned");
      if (request === latest.current) {
        setAnswers(rows);
        setError("");
      }
    } catch {
      if (request === latest.current) setError("Couldn't load saved answers.");
    }
  }
  useEffect(() => {
    void load();
    window.addEventListener("dandroid-learned", load);
    return () => window.removeEventListener("dandroid-learned", load);
  }, []);

  async function change(a: Answer, remove = false) {
    if (remove && !confirm(`Delete “${a.title}”? DanDroid won't learn this again for 90 days.`)) return;
    setBusy(true);
    try {
      await api("learned/" + encodeURIComponent(a.id), remove ? { method: "DELETE" } : { body: { on: a.state !== "on" } });
      await load();
    } catch {
      setError("Couldn't change this saved answer. Refresh and try again.");
    } finally { setBusy(false); }
  }

  return <>
    <p class="help">When you ask for the same thing twice, DanDroid can save how it found the answer. Next time it answers without AI.</p>
    {saved && <p>
      <strong>AI calls saved in the last 7 days: {saved.total}</strong><br />
      Quick answers {saved.quick} · Saved answers {saved.saved} · Routines {saved.routine} · Reused replies {saved.reused}
    </p>}
    {error ? <p role="alert">{error} <button class="btn" style={touch} disabled={busy} onClick={load}>Refresh</button></p>
      : !answers ? <p role="status">Loading…</p>
      : !answers.length && <p>Nothing is saved yet. Try asking “What’s on the school lunch menu?”</p>}
    {answers?.map(a => <section class="section" key={a.id} style={{ minWidth: 0, overflowWrap: "anywhere" }}>
      <h2>{a.title}</h2>
      <p>{a.bot} · “{a.example}”</p>
      {a.state === "off" && <p><strong>Off.</strong> The AI answers instead.</p>}
      {a.state === "resting" && <p><strong>Resting.</strong> {a.reason}</p>}
      <p class="help">Used {a.runs} {a.runs === 1 ? "time" : "times"} · saved {a.aiCallsSaved} AI {a.aiCallsSaved === 1 ? "call" : "calls"}
        {a.lastUsed && " · last used " + new Date(a.lastUsed).toLocaleDateString(undefined, { weekday: "long", day: "numeric", month: "short" })}</p>
      <p>{a.reads.length ? "Reads " + a.reads.join(", ") + "." : "No other information needed."}</p>
      <label class="toggle" style={{ minHeight: 48 }}>
        <span>Use this saved answer</span>
        <input type="checkbox" checked={a.state === "on"} disabled={busy} onChange={e => {
          // Keep the last confirmed state until the updated list arrives.
          e.currentTarget.checked = a.state === "on";
          void change(a);
        }} />
      </label>
      <button class="btn secondary" style={touch} disabled={busy} onClick={() => change(a, true)}>Delete</button>
      <details>
        <summary style={{ minHeight: 48, paddingTop: ".75rem" }}>Show the code</summary>
        <pre style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>{a.code}</pre>
      </details>
    </section>)}
  </>;
}
