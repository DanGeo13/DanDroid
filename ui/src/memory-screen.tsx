import { useEffect, useState } from "preact/hooks";
import { api } from "./api.ts";
import { toast } from "./actions.tsx";
import { IconBack } from "./icons.tsx";
import { useFlag } from "./flags.ts";
import { PullToRefresh } from "./mobile.tsx";
import { LayeredMemory } from "./memory-layers.tsx";

/**
 * Memory (Phase 4): the pinned core block, search (quick + deep), connections and history (LayeredMemory), plus the
 * sources MEMORY.md is made from — the "about me" notes, each bot's notes and remembered facts — which you edit here.
 * MEMORY.md itself is generated from these, so editing the notes IS editing MEMORY.md.
 */
type Kept = { id: string; text: string; from: string };
type Fact = { id: string; category: string; text: string };

export function MemoryScreen({ onBack }: { onBack: () => void }) {
  const gestures = useFlag("ui.pant");
  const [bots, setBots] = useState<{ id: string; name: string }[]>([]);
  const [scope, setScope] = useState("about-me");
  const [text, setText] = useState<string | null>(null);
  const [saved, setSaved] = useState("");
  const [facts, setFacts] = useState<Fact[]>([]);
  const [kept, setKept] = useState<Kept[]>([]);
  const [md, setMd] = useState<string | null>(null);
  const [n, setN] = useState(0);
  const unsaved = text !== null && text !== saved;
  const loadNotes = (s = scope) =>
    void api<{ text: string }>(`memory/${s}`)
      .then((x) => (setText(x.text), setSaved(x.text)))
      .catch(() => {});
  const load = async () => {
    void api<{ bots: { id: string; name: string }[] }>("state").then((x) => setBots(x.bots)).catch(() => {});
    void api<{ facts: Fact[] }>("activity").then((x) => setFacts(x.facts)).catch(() => {});
    void api<Kept[]>("remembered").then(setKept).catch(() => {});
    if (!unsaved) loadNotes();
    setN((x) => x + 1);
  };
  useEffect(() => void load(), []);
  const preview = async () => {
    const r = await fetch("api/memory-export.md", { credentials: "same-origin" });
    setMd(r.ok ? await r.text() : "Couldn't load MEMORY.md.");
  };

  return (
    <>
      <div class="topbar">
        <button class="icon-btn" onClick={onBack} aria-label="Back"><IconBack /></button>
        <h1><span>Memory<span class="sub">What your bots remember</span></span></h1>
      </div>
      <div class="page plan-page">
        <PullToRefresh enabled={gestures} onRefresh={load}>
          <button class="btn secondary small" style={{ minHeight: 48 }} onClick={() => void load()}>Refresh</button>
          <LayeredMemory key={n} />

          <section class="section">
            <h2>Remembered lately</h2>
            <p class="help">Details your bots saved, and where each came from. You can also say "forget that Kim is vegetarian" to any bot.</p>
            {kept.length ? kept.map((k) => (
              <div class="kv saved-detail" key={k.id}>
                <span>{k.text}<br /><small class="muted">{k.from}</small></span>
                <button class="btn secondary small" disabled={unsaved} aria-label={`Undo: ${k.text}`} onClick={() => void api(`remembered/${k.id}/undo`, { method: "POST" }).then(() => (toast("Undone"), load())).catch((e) => toast(`⚠️ ${(e as Error).message}`))}>Undo</button>
              </div>
            )) : <p class="muted">Nothing yet. When you mention a detail, your bot saves it and it shows here.</p>}
          </section>

          <section class="section">
            <h2>Notes</h2>
            <p class="help">Bots add a line here when you tell them something worth remembering ("about you" is shared by every bot; each bot also has its own notes). Edit or delete lines freely.</p>
            <select value={scope} onChange={(e) => {
              const s = (e.target as HTMLSelectElement).value;
              if (text !== saved && !confirm("Discard your unsaved changes?")) return;
              setScope(s);
              loadNotes(s);
            }} aria-label="Whose notes">
              <option value="about-me">About you (shared)</option>
              {bots.map((b) => <option key={b.id} value={b.id}>{b.name}'s own notes</option>)}
            </select>
            <textarea rows={10} style={{ marginTop: "8px" }} value={text ?? ""} onInput={(e) => setText((e.target as HTMLTextAreaElement).value)} aria-label="Notes" />
            <button class="btn" style={{ marginTop: "8px" }} disabled={text === saved} onClick={() => void api(`memory/${scope}`, { method: "PUT", body: { text: text ?? "" } }).then(() => (setSaved(text ?? ""), toast("Saved"))).catch((e) => toast(e.message))}>
              Save notes
            </button>
          </section>

          <section class="section">
            <h2>Remembered facts ({facts.length})</h2>
            {facts.length ? facts.map((f) => (
              <div class="kv saved-detail" key={f.id}>
                <span><small class="muted">{f.category}</small> {f.text}</span>
                <button class="btn secondary small" onClick={() => confirm(`Forget “${f.text}”?`) && void api(`memory/${f.id}`, { method: "DELETE" }).then(() => (setFacts((l) => l.filter((x) => x.id !== f.id)), toast("Forgotten")))}>Forget</button>
              </div>
            )) : <p class="muted">None yet.</p>}
          </section>

          <section class="section">
            <h2>MEMORY.md</h2>
            <p class="help">Everything above as one Markdown file. It's built from your notes and facts, so change those to change it. Lines that look like passwords or keys are never included.</p>
            <div style={{ display: "flex", gap: "6px" }}>
              <button class="btn secondary small" onClick={() => void preview()}>{md ? "Refresh preview" : "Preview"}</button>
              <a class="btn secondary small" href="api/memory-export.md" download="MEMORY.md">Download</a>
            </div>
            {md ? <pre style={{ whiteSpace: "pre-wrap", fontSize: "12px", maxHeight: "320px", overflow: "auto" }}>{md}</pre> : null}
          </section>
        </PullToRefresh>
      </div>
    </>
  );
}
