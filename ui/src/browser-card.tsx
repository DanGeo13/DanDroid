import { useEffect, useRef, useState } from "preact/hooks";
import { api } from "./api.ts";
import { toast } from "./actions.tsx";

type Q = { id: string; label: string; section: string; kind: "text" | "choice" | "pick" | "tick"; type: string; options?: string[]; bad?: string; agree?: boolean };
export type Web = {
  id: string; host: string; title: string; secure?: boolean; state: "working" | "open" | "asking" | "needs-you" | "yours" | "closed";
  step?: string; note?: string; canTake?: boolean; filled?: string[]; optional?: number; ask?: { site: string; first: boolean; details: string[] };
  questions?: Q[]; next?: string; rev?: number; noDetails?: boolean; bot?: string; result?: { problems?: string[] };
};

const STATE = { working: "Live", open: "Live", asking: "Needs a few answers", "needs-you": "Needs you", yours: "You're in control", closed: "Closed" };
/** Few enough choices to show as buttons; more become a list. */
const CHIPS = 8;

function Question({ q, value, set, pick, busy }: { q: Q; value: string; set: (v: string) => void; pick: (v: string) => void; busy: boolean }) {
  const options = q.kind === "tick" ? ["Yes"] : q.options;
  const name = q.section ? `${q.section}: ${q.label}` : q.label;
  return <div class="web-q field" role="group" aria-label={name}>
    <strong>{name}</strong>
    {q.bad && <small class="web-bad">The page says: {q.bad}</small>}
    {options && options.length <= CHIPS ? (
      <div class="chips">{options.map((o) => <button key={o} class="chip" disabled={busy} onClick={() => pick(o)}>{q.kind === "tick" ? (q.agree ? "Tick this box for me" : "Yes") : o}</button>)}</div>
    ) : options ? (
      <select value={value} disabled={busy} aria-label={name} onChange={(e) => pick((e.target as HTMLSelectElement).value)}>
        <option value="">Choose…</option>
        {options.map((o) => <option key={o} value={o}>{o}</option>)}
      </select>
    ) : (
      <input type={["date", "email", "tel"].includes(q.type) ? q.type : "text"} inputMode={q.type === "number" ? "decimal" : undefined} value={value} aria-label={name} onInput={(e) => set((e.target as HTMLInputElement).value)} />
    )}
  </div>;
}

/** A live look at the page, only while it's on the screen. */
function Picture({ id, live, label, onOpen, stamp }: { id: string; live: boolean; label: string; onOpen: () => void; stamp: string }) {
  const [src, setSrc] = useState("");
  const box = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    let stop = false, seen = false, timer = 0, asking = false;
    const look = async () => {
      clearTimeout(timer);
      if (stop || !seen || asking || document.hidden) return;
      asking = true;
      try { const r = await api<{ jpeg: string }>(`browser/${id}/picture`); if (!stop) setSrc(`data:image/jpeg;base64,${r.jpeg}`); } catch { /* keep the last one */ }
      asking = false;
      if (!stop) timer = window.setTimeout(look, live ? 2000 : 8000);
    };
    const io = new IntersectionObserver((es) => { seen = es.some((e) => e.isIntersecting); if (seen) void look(); });
    if (box.current) io.observe(box.current);
    const back = () => void look();
    document.addEventListener("visibilitychange", back);
    return () => { stop = true; clearTimeout(timer); io.disconnect(); document.removeEventListener("visibilitychange", back); };
  }, [id, live, stamp]);
  return <button class="web-shot" ref={box} onClick={onOpen} aria-label={`Open browser: ${label}`}>{src ? <img src={src} alt="" /> : <span>Loading the page…</span>}</button>;
}

/** The page a bot has open: what it looks like now, what's filled in, what's still needed, and Take control. */
export function BrowserCard({ id, latest = true }: { id: string; latest?: boolean }) {
  const [full, setFull] = useState(false);
  const [w, setW] = useState<Web | null | false>(null);
  const [values, setValues] = useState<Record<string, string>>({});
  const [remember, setRemember] = useState(false);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [big, setBig] = useState(false);
  const [more, setMore] = useState(false);
  const working = useRef(false);
  const load = () => { if (!working.current) void api<Web>(`browser/${id}`).then(setW).catch((e) => setW((x) => ((e as { status?: number }).status === 404 ? false : x))); };
  useEffect(() => {
    load();
    const mine = (e: Event) => { if ((e as CustomEvent).detail === id) load(); };
    const seen = () => { if (!document.hidden) load(); };
    window.addEventListener("dandroid-browser", mine);
    window.addEventListener("dandroid-feed", load);
    document.addEventListener("visibilitychange", seen);
    return () => { window.removeEventListener("dandroid-browser", mine); window.removeEventListener("dandroid-feed", load); document.removeEventListener("visibilitychange", seen); };
  }, [id]);
  useEffect(() => {
    if (!big) return;
    // While the page is full size, the phone's Back closes it; then Back is the app's own again.
    const app = window as any, usual = app.mausdroidBack;
    app.mausdroidBack = () => { setBig(false); return true; };
    const key = (e: KeyboardEvent) => e.key === "Escape" && setBig(false);
    window.addEventListener("keydown", key);
    return () => { app.mausdroidBack = usual; window.removeEventListener("keydown", key); };
  }, [big]);
  const act = async (what: string, body: unknown = {}) => {
    if (working.current) return;
    working.current = true;
    setBusy(what);
    setError("");
    try {
      const r = await api<Web>(`browser/${id}/${what}`, { body });
      setW(r);
      if (r.result?.problems?.length) setError(r.result.problems.join(" "));
    } catch (e) {
      setError((e as Error).message);
    }
    working.current = false;
    setBusy("");
    load();
  };
  if (w === false) return <div class="note">This page is gone.</div>;
  if (!w) return <div class="note">Loading…</div>;
  if (w.state === "closed") return <div class="note">Closed the page: {w.title || w.host}</div>;
  // An earlier page is one line until it's tapped, unless it's waiting for the person.
  if (!latest && !full && (w.state === "open" || w.state === "working")) return <button class="web-line" aria-expanded={false} onClick={() => setFull(true)}><strong>{w.host}</strong><span class={`web-state ${w.state}`}>{STATE[w.state]}</span></button>;
  const answer = (list: { q: Q; value: string }[]) => act("answer", { answers: list.map(({ q, value }) => ({ id: q.id, label: q.label, value })), remember });
  const typed = (w.questions ?? []).filter((q) => values[q.id]?.trim()).map((q) => ({ q, value: values[q.id] }));
  const mine = w.state === "yours";
  const control = w.canTake
    ? <button class={`btn small ${w.state === "needs-you" ? "" : "secondary"}`} disabled={!!busy} onClick={() => { setBig(false); void act("take"); }}>{mine ? "Open it again" : "Take control"}</button>
    : null;
  const live = w.state === "working" || !!busy;
  return <article class="card web-card" aria-label={`Web page: ${w.host}`}>
    <header>
      <span class="web-site"><strong>{w.host}</strong>{w.title && <small>{w.title}</small>}</span>
      <span class={`web-state ${w.state}`} role="status">{STATE[w.state]}</span>
    </header>
    {!w.secure && <p class="web-bad">This page isn't secure.</p>}
    {mine
      ? <p>DanDroid can't see or touch this page until you hand it back.</p>
      : <Picture id={id} live={live} label={w.host} onOpen={() => setBig(true)} stamp={`${w.rev}${w.title}`} />}
    {w.step && !mine && <p><strong>{w.step}</strong></p>}
    {w.note && <p>{w.note}</p>}
    {!!w.filled?.length && !mine && <p><small>Filled in: {w.filled.join(", ")}</small></p>}
    {w.ask && (w.noDetails
      ? <p>Add your name and address once in Settings, under My details, and DanDroid can fill in forms like this. <a href="#" onClick={(e) => { e.preventDefault(); (window as any).mausdroidLink("details:"); }}>Open My details</a></p>
      : <p>{w.ask.details.length ? <>Can fill in: {w.ask.details.join(", ")}.</> : "Nothing here matches your saved details, but I can ask you for each answer."}{w.ask.first && <small> You only need to OK {w.ask.site} once.</small>}</p>)}
    {!mine && !!w.questions?.length && <div class="web-qs">
      {w.questions.map((q) => <Question key={q.id} q={q} busy={!!busy} value={values[q.id] ?? ""} set={(v) => setValues((x) => ({ ...x, [q.id]: v }))} pick={(v) => v && void answer([{ q, value: v }])} />)}
      <label class="web-keep"><input type="checkbox" checked={remember} onChange={(e) => setRemember((e.target as HTMLInputElement).checked)} /> Remember my answers for other forms</label>
      {w.questions.some((q) => q.kind === "text") && <button class="btn small" disabled={!!busy || !typed.length} onClick={() => void answer(typed)}>{busy === "answer" ? "Filling in…" : "Fill these in"}</button>}
    </div>}
    {!!w.optional && !mine && !!w.filled?.length && <p><small>{w.optional} optional {w.optional === 1 ? "box is" : "boxes are"} still empty.</small></p>}
    {error && <p role="alert" class="web-bad">{error}</p>}
    <div class="head-actions">
      {w.ask && <button class="btn small" disabled={!!busy} onClick={() => void act("fill")}>{busy === "fill" ? "Filling in…" : w.ask.details.length ? "Fill in my details" : "Ask me each one"}</button>}
      {w.next && !mine && <button class="btn small" disabled={!!busy} onClick={() => void act("next", { label: w.next })}>{busy === "next" ? "Pressing it…" : `Press “${w.next}”`}</button>}
      {!mine && <button class="btn secondary small" onClick={() => setBig(true)}>Open browser</button>}
      {control}
      {mine && <button class="btn small" disabled={!!busy} onClick={() => void act("back")}>Hand back</button>}
      {!mine && <button class="btn secondary small" aria-expanded={more} onClick={() => setMore(!more)}>More</button>}
      {more && !mine && w.state !== "working" && <button class="btn secondary small" disabled={!!busy} onClick={() => { void act("carry-on"); toast(`${w.bot ?? "Your bot"} is carrying on.`); }}>Let {w.bot ?? "the bot"} carry on</button>}
      {more && !mine && <button class="btn secondary small" disabled={!!busy} onClick={() => void act("close")}>Close page</button>}
    </div>
    {!w.canTake && <p><small>Taking control needs the newest DanDroid app.</small></p>}
    {big && !mine && <div class="web-big" role="dialog" aria-modal="true" aria-label={w.host}>
      <header><strong>{w.host}</strong><button class="btn secondary small" onClick={() => setBig(false)}>Close</button></header>
      <div class="web-big-page"><Picture id={id} live label={w.host} onOpen={() => {}} stamp={`${w.rev}${w.title}`} /></div>
      <footer><small>You're watching. To tap or type here, take control.</small>{control}</footer>
    </div>}
  </article>;
}
