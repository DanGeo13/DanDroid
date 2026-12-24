import { useEffect, useState } from "preact/hooks";
import { api } from "./api.ts";

type Part = { id: string; kind: "heading" | "subheading" | "text" | "button" | "picture" | "shape"; text: string; x: number; y: number; w: number; h: number; colour?: string; fill?: string; align?: "left" | "center" | "right" };
type Draft = { id: string; title: string; w: number; h: number; background: string; parts: Part[]; style: string; status: "waiting" | "changing" | "approved" | "dropped"; version: number; bot?: string };

const STATUS = { waiting: "Needs your OK", changing: "Being changed", approved: "Approved", dropped: "Dropped" };
const NAMES = { heading: "Heading", subheading: "Smaller heading", text: "Text", button: "Button", picture: "Picture of", shape: "Shape" };
/** The most a line of each kind is allowed to be, as a share of the page's width. */
const BIGGEST = { heading: 11, subheading: 6.5, text: 4.2, button: 4.5, picture: 3.4, shape: 3 };

const light = (hex: string) => { const n = parseInt(hex.slice(1), 16); return ((n >> 16) * 299 + ((n >> 8) & 255) * 587 + (n & 255) * 114) / 1000 > 140; };
/** Letters sized so the words roughly fit their box, in hundredths of the page's width. */
export function sizeFor(p: Part, w: number, h: number): number {
  const high = (p.h * h) / w; // the box's height in the same units as its width
  let size = BIGGEST[p.kind];
  while (size > 1.2 && Math.ceil((p.text.length * size * 0.55) / p.w) * size * 1.2 > high) size -= 0.2;
  return Math.round(size * 10) / 10;
}

function Mock({ d, parts }: { d: Draft; parts: Part[] }) {
  return <div class="mock" role="img" aria-label={`Rough mock-up of ${d.title}`} style={{ aspectRatio: `${d.w} / ${d.h}`, background: d.background, maxWidth: d.h > d.w ? `${Math.round((26 * d.w) / d.h)}rem` : undefined }}>
    {parts.filter((p) => p.text || p.kind === "shape").map((p) => {
      const behind = p.fill ?? d.background;
      return <div key={p.id} class={`mock-${p.kind}`} style={{ left: `${p.x}%`, top: `${p.y}%`, width: `${p.w}%`, height: `${p.h}%`, fontSize: `${sizeFor(p, d.w, d.h)}cqw`, textAlign: p.align ?? (p.kind === "button" || p.kind === "picture" ? "center" : "left"), color: p.kind === "picture" ? undefined : p.colour ?? (light(behind) ? "#141413" : "#ffffff"), background: p.kind === "picture" ? undefined : p.fill }}><span>{p.text}</span></div>;
    })}
  </div>;
}

/** A design before it's made: how it's laid out, every word in it, and his OK. */
export function DesignCard({ id }: { id: string }) {
  const [d, setD] = useState<Draft | null | false>(null);
  const [text, setText] = useState<Record<string, string>>({});
  const [note, setNote] = useState("");
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    const load = () => void api<Draft>(`designs/${id}`).then(setD).catch(() => setD((x) => x || false));
    const mine = (e: Event) => { if ((e as CustomEvent).detail === id) load(); };
    load();
    window.addEventListener("dandroid-design", mine);
    return () => window.removeEventListener("dandroid-design", mine);
  }, [id]);
  // A new version replaces what was being typed over the old one.
  const version = d ? d.version : 0;
  useEffect(() => { setText({}); setNote(""); setAsking(false); }, [version]);
  if (d === false) return <div class="note">This draft is gone.</div>;
  if (!d) return <div class="note">Loading…</div>;
  const parts = d.parts.map((p) => ({ ...p, text: text[p.id] ?? p.text }));
  const texts = Object.entries(text).map(([k, v]) => ({ id: k, text: v }));
  const act = async (what: "approve" | "change" | "drop") => {
    setBusy(true);
    setError("");
    try { setD(await api<Draft>(`designs/${id}/${what}`, { body: { texts, note, version: d.version } })); } catch (e) { setError((e as Error).message); }
    setBusy(false);
  };
  const waiting = d.status === "waiting";
  return <article class="card design-card" aria-label={`Draft design: ${d.title}`}>
    <header><strong>{d.title}</strong><span role="status">{STATUS[d.status]}</span></header>
    <p><small>A rough mock-up, version {d.version}. Nothing has been made yet.{d.style ? ` Style: ${d.style}` : ""}</small></p>
    <Mock d={d} parts={parts} />
    {waiting && <><h3>Every word in it</h3><p><small>Change any of it here. Clear a line to leave it out.</small></p>
      {parts.filter((p) => p.kind !== "shape").map((p) => <div class="field" key={p.id}>
        <label for={`${id}-${p.id}`}>{NAMES[p.kind]}</label>
        <textarea id={`${id}-${p.id}`} rows={Math.min(5, Math.ceil(p.text.length / 34) || 1)} value={p.text} onInput={(e) => setText({ ...text, [p.id]: e.currentTarget.value })} />
      </div>)}
      {asking && <div class="field"><label for={`${id}-note`}>What should change?</label><textarea id={`${id}-note`} rows={2} placeholder="Bigger heading, picture on the left" value={note} onInput={(e) => setNote(e.currentTarget.value)} /></div>}
      {error && <p role="alert" class="web-bad">{error}</p>}
      <div class="head-actions">
        {asking
          ? <button class="btn small" disabled={busy || !note.trim()} onClick={() => void act("change")}>Send the change</button>
          : <button class="btn small" disabled={busy} onClick={() => void act("approve")}>Looks good, make it</button>}
        <button class="btn secondary small" disabled={busy} onClick={() => setAsking(!asking)}>{asking ? "Back" : "Change the layout"}</button>
        {!asking && <button class="btn secondary small" disabled={busy} onClick={() => void act("drop")}>Drop it</button>}
      </div></>}
  </article>;
}
