import { useEffect, useState } from "preact/hooks";
import { api } from "./api.ts";

type Step = { id: string; rev: number; status: "waiting" | "running" | "done" | "skipped" | "failed"; result?: string; title: string; does: string; text?: string; button: string };
export type Offer = { id: string; bot?: string; title: string; found: string; checked: string[]; source: string; remembered?: { text: string; from: string }; dismissed: boolean; open: boolean; steps: Step[] };

const STATUS = { waiting: "Needs your OK", running: "Working on it…", done: "Done", skipped: "Skipped", failed: "Didn't work" };

function StepRow({ offer, step: s, n, save }: { offer: Offer; step: Step; n: number; save: (o: Offer) => void }) {
  const [text, setText] = useState(s.text ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  // A bot rewrote it: show the new words, never the old ones over a new version.
  useEffect(() => setText(s.text ?? ""), [s.rev]);
  const act = async (what: "approve" | "skip") => {
    setBusy(true);
    setError("");
    try {
      save(await api<Offer>(`offers/${offer.id}/steps/${s.id}/${what}`, { body: what === "approve" ? { rev: s.rev, ...(s.text !== undefined ? { text } : {}) } : {} }));
    } catch (e) {
      setError((e as Error).message);
      void api<Offer>(`offers/${offer.id}`).then(save).catch(() => {});
    }
    setBusy(false);
  };
  const waiting = offer.open && (s.status === "waiting" || s.status === "failed");
  return <li class="offer-step">
    <strong>{n}. {s.title}</strong>
    <small class={s.status === "failed" ? "offer-failed" : ""}>{!offer.open && s.status === "waiting" ? "Not done" : STATUS[s.status]}</small>
    {waiting && s.text !== undefined && <textarea rows={4} value={text} onInput={(e) => setText((e.target as HTMLTextAreaElement).value)} aria-label={`Words for: ${s.title}`} />}
    {s.status !== "done" && <p class="offer-does">{s.does}</p>}
    {s.result && <p role="status">{s.result}</p>}
    {error && <p role="alert">{error}</p>}
    {waiting && <div class="head-actions">
      <button class="btn small" disabled={busy || (s.text !== undefined && !text.trim())} onClick={() => act("approve")}>{busy ? "Working…" : s.status === "failed" ? "Try again" : s.button}</button>
      <button class="btn secondary small" disabled={busy} onClick={() => act("skip")} aria-label={`Skip: ${s.title}`}>Skip</button>
    </div>}
  </li>;
}

/** What was found, and the steps that would deal with it. Each step waits for its own tap. */
export function OfferCard({ offer, changed }: { offer: Offer; changed?: () => void }) {
  const [own, setOwn] = useState<Offer | null>(null);
  const [error, setError] = useState("");
  useEffect(() => setOwn(null), [offer]);
  const o = own ?? offer;
  const save = (x: Offer) => { setOwn(x); changed?.(); };
  const dismiss = () => api<Offer>(`offers/${o.id}/dismiss`, { body: {} }).then(save).catch((e) => setError((e as Error).message));
  return <article class="head-card offer-card" aria-label={o.title}>
    <strong>{o.title}</strong>
    <p>{o.found}</p>
    {o.checked.length > 0 && <p>Already done, no OK needed:</p>}
    {o.checked.length > 0 && <ul>{o.checked.map((c) => <li key={c}>{c}</li>)}</ul>}
    {o.remembered && <p>I remembered: {o.remembered.text}<br /><small>{o.remembered.from}</small></p>}
    <small>From {o.source}{o.bot ? ` · prepared by ${o.bot}` : ""}</small>
    <ol>{o.steps.map((s, i) => <StepRow key={s.id} offer={o} step={s} n={i + 1} save={save} />)}</ol>
    {o.open ? <button class="btn secondary small offer-dismiss" onClick={dismiss} aria-label={`Dismiss all steps: ${o.title}`}>Dismiss all steps</button> : o.dismissed ? <small>Dismissed</small> : null}
    {error && <p role="alert">{error}</p>}
  </article>;
}

/** The same card inside a chat, kept up to date. */
export function ChatOffer({ id }: { id: string }) {
  const [o, setO] = useState<Offer | null | false>(null);
  useEffect(() => {
    const load = () => void api<Offer>(`offers/${id}`).then(setO).catch(() => setO((x) => x || false));
    load();
    window.addEventListener("dandroid-feed", load);
    return () => window.removeEventListener("dandroid-feed", load);
  }, [id]);
  if (o === false) return <div class="note">These suggested steps are gone.</div>;
  return o ? <div class="card chat-offer"><OfferCard offer={o} /></div> : <div class="note">Loading…</div>;
}
