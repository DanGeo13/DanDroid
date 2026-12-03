import { useEffect, useState } from "preact/hooks";
import { api } from "./api.ts";
import { toast } from "./actions.tsx";
import { refreshFlags } from "./flags.ts";

/**
 * Settings → Memory → Layered memory (Phase 3): the switches, what's sent with every message (and its size),
 * the pinned core memory, search (quick and deep), connections, and the version history.
 */
type Hit = { layer: string; id: string; text: string; at?: string; kind?: string };
type Edge = { from: string; rel: string; to: string; source: string };
type Layers = {
  on: { layered: boolean; pinned: boolean; history: boolean; mcp: boolean };
  capTokens: number;
  block: { text: string; tokens: number; included: number; more: number };
  core: Record<string, string>;
  sections: Record<string, string>;
  counts: { saved: number; scenes: number; links: number };
  links: Edge[];
};
const SWITCHES: [keyof Layers["on"], string, string][] = [
  ["layered", "memory.eidetic", "Layered memory: send a small memory block (max 500 tokens) instead of all your notes; bots search the rest"],
  ["pinned", "memory.lettaCoreBlock", "Pinned core memory: about you, projects, open loops, decisions — always sent, editable"],
  ["history", "memory.gbrain", "Markdown memory with history: keep MEMORY.md and a dated copy whenever it changes"],
  ["mcp", "memory.mcpService", "Shared memory over MCP for your paired devices (shared memory only)"],
];
const LAYER: Record<string, string> = { core: "Pinned", structured: "Saved", scene: "Day", chat: "Chat", graph: "Connection" };
const fail = (e: unknown) => toast((e as Error).message || "That didn't work");

export function LayeredMemory() {
  const [d, setD] = useState<Layers | null>(null);
  const [edit, setEdit] = useState<Record<string, string>>({});
  const [q, setQ] = useState("");
  const [hits, setHits] = useState<{ hits: Hit[]; graph?: Hit[] } | null>(null);
  const [link, setLink] = useState({ from: "", relation: "", to: "" });
  const [versions, setVersions] = useState<{ name: string; at: string }[]>([]);
  const [diff, setDiff] = useState<{ name: string; diff: string[] } | null>(null);
  const load = () => {
    void api<Layers>("memory/layers").then((x) => (setD(x), setEdit(x.core))).catch(() => {});
    void api<{ versions: { name: string; at: string }[] }>("memory/history").then((x) => setVersions(x.versions)).catch(() => {});
  };
  useEffect(load, []);
  const act = (p: Promise<unknown>, ok?: string) => void p.then(() => (ok && toast(ok), load())).catch(fail);
  if (!d) return null;
  const search = (deep: boolean) => void api<{ hits: Hit[]; graph?: Hit[] }>(`memory/search?q=${encodeURIComponent(q)}${deep ? "&deep=1" : ""}`).then(setHits).catch(fail);

  return (
    <div class="section">
      <h2>Layered memory</h2>
      <p class="help">Bots remember everything you save, but only a small part goes with each message, so chats stay quick and cheap. Bots search the rest when they need it.</p>
      {SWITCHES.map(([k, name, label]) => (
        <label class="toggle" key={name} style={{ alignItems: "flex-start" }}>
          <span>{label}</span>
          <input type="checkbox" checked={d.on[k]} onChange={() => act(api("features", { method: "PUT", body: { name, on: !d.on[k] } }).then(() => refreshFlags()), d.on[k] ? "Switched off" : "Switched on")} />
        </label>
      ))}

      {d.on.layered || d.on.pinned ? (
        <>
          <h3>Sent with every message</h3>
          <p class="help">
            {d.block.tokens} of {d.capTokens} tokens · {d.block.included} saved notes shown{d.block.more ? `, ${d.block.more} more found by search` : ""} · {d.counts.saved} saved, {d.counts.scenes} days of chat, {d.counts.links} connections
          </p>
          <pre style={{ whiteSpace: "pre-wrap", fontSize: "13px", maxHeight: "220px", overflow: "auto" }}>{d.block.text.trim() || "(nothing yet)"}</pre>
        </>
      ) : null}

      {d.on.pinned ? (
        <>
          <h3>Pinned core memory</h3>
          <p class="help">Keep each part short (one item per line). Bots update open loops and decisions as things change.</p>
          {Object.entries(d.sections).map(([k, label]) => (
            <label key={k} style={{ display: "block", marginBottom: "8px" }}>
              <span class="muted">{label}</span>
              <textarea rows={2} maxLength={600} value={edit[k] ?? ""} onInput={(e) => setEdit({ ...edit, [k]: (e.target as HTMLTextAreaElement).value })} />
              {edit[k] !== d.core[k] ? <button class="btn small" onClick={() => act(api("memory/core", { method: "PUT", body: { section: k, text: edit[k] ?? "" } }), "Saved")}>Save</button> : null}
            </label>
          ))}
        </>
      ) : null}

      {d.on.layered ? (
        <>
          <h3>Search memory</h3>
          <div class="inline">
            <input value={q} placeholder="e.g. dentist, Leo's school" onInput={(e) => setQ((e.target as HTMLInputElement).value)} onKeyDown={(e) => e.key === "Enter" && search(false)} />
            <button class="btn secondary small" disabled={!q.trim()} onClick={() => search(false)}>Search</button>
            <button class="btn secondary small" disabled={!q.trim()} onClick={() => search(true)}>Deep</button>
          </div>
          {hits ? (
            [...hits.hits, ...(hits.graph ?? [])].length ? (
              <ul style={{ listStyle: "none", padding: 0, margin: "6px 0" }}>
                {[...hits.hits, ...(hits.graph ?? [])].map((h) => (
                  <li key={h.id}>
                    <span class="pill">{LAYER[h.layer] ?? h.layer}</span> {h.text} {h.at ? <small class="muted">{h.at}</small> : null}
                  </li>
                ))}
              </ul>
            ) : <p class="muted">Nothing found.</p>
          ) : null}

          <h3>Connections</h3>
          <p class="help">Who and what is connected, found in your notes or added here and by bots.</p>
          {d.links.length ? (
            <ul style={{ listStyle: "none", padding: 0, margin: "6px 0" }}>
              {d.links.slice(0, 40).map((l) => (
                <li key={`${l.from}|${l.rel}|${l.to}`}>
                  {l.from} — {l.rel} — {l.to}{" "}
                  {l.source === "you" || l.source.startsWith("bot_") || l.source === "mcp" ? (
                    <button class="btn secondary small" onClick={() => act(api("memory/links", { method: "DELETE", body: { from: l.from, rel: l.rel, to: l.to } }), "Removed")}>Remove</button>
                  ) : null}
                </li>
              ))}
            </ul>
          ) : <p class="muted">None yet.</p>}
          <div style={{ display: "flex", gap: "6px", flexWrap: "wrap" }}>
            <input style={{ flex: "1 1 6em" }} placeholder="Leo" value={link.from} onInput={(e) => setLink({ ...link, from: (e.target as HTMLInputElement).value })} />
            <input style={{ flex: "1 1 6em" }} placeholder="goes to" value={link.relation} onInput={(e) => setLink({ ...link, relation: (e.target as HTMLInputElement).value })} />
            <input style={{ flex: "1 1 6em" }} placeholder="St Mary's" value={link.to} onInput={(e) => setLink({ ...link, to: (e.target as HTMLInputElement).value })} />
            <button class="btn small" disabled={!link.from || !link.relation || !link.to} onClick={() => (act(api("memory/links", { body: link }), "Added"), setLink({ from: "", relation: "", to: "" }))}>Add</button>
          </div>
        </>
      ) : null}

      {d.on.history ? (
        <>
          <h3>History</h3>
          <div style={{ display: "flex", gap: "6px", alignItems: "center" }}>
            <button class="btn secondary small" onClick={() => act(api("memory/mirror", { method: "POST" }), "Checked")}>Save a version now</button>
            <span class="muted">{versions.length} {versions.length === 1 ? "version" : "versions"} (checked every 10 minutes)</span>
          </div>
          <ul style={{ listStyle: "none", padding: 0, margin: "6px 0" }}>
            {versions.slice(0, 20).map((v) => (
              <li key={v.name}>
                <button class="btn secondary small" style={{ margin: "2px 0" }} onClick={() => void api<{ name: string; diff: string[] }>(`memory/history/${v.name}`).then(setDiff).catch(fail)}>{v.at}</button>
              </li>
            ))}
          </ul>
          {diff ? (
            <pre style={{ whiteSpace: "pre-wrap", fontSize: "12px", maxHeight: "260px", overflow: "auto" }}>
              {diff.diff.length ? diff.diff.join("\n") : "(first version)"}
            </pre>
          ) : null}
        </>
      ) : null}
    </div>
  );
}
