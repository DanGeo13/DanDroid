import { useEffect, useState } from "preact/hooks";
import { api } from "./api.ts";
import { toast } from "./actions.tsx";
import { ScreenHeader } from "./nav/header.tsx";
import { useFlag } from "./flags.ts";

/**
 * Yours → Settings → Advanced → Indexers: your Torznab indexers (address + API key, kept encrypted on the phone), and Prowlarr's
 * indexers (Prowlarr inside DanDroid, an experiment, or a Prowlarr on another device). API keys are typed
 * once and never shown again. Nothing is searched or downloaded here: Test only asks a feed what it offers.
 */
type Indexer = { id: string; name: string; url: string; apiPath: string; enabled: boolean; source: "manual" | "prowlarr"; hasKey: boolean; lastTest?: { at: string; ok: boolean; detail: string } };
type Conn = { mode: "builtin" | "remote" | null; url?: string; hasKey: boolean };
type Builtin = { stage: "not-installed" | "installing" | "installed" | "starting" | "running" | "error"; progress?: number; message?: string; version?: string; log?: string; enabled: boolean; url: string };
type PIndexer = { id: number; name: string; definition: string; protocol: string; privacy: string; enabled: boolean; torznab: string; inMyList: boolean };
type Entry = { definition: string; name: string; description?: string; protocol: string; privacy: string; language?: string };
type Field = { name: string; label: string; type: string; advanced: boolean; secret: boolean; login?: boolean; help?: string; value?: unknown; options?: { value: unknown; name: string }[] };

const fail = (e: unknown) => toast(`Couldn't do that: ${(e as Error).message}`);
const val = (e: Event) => (e.target as HTMLInputElement).value;

export function Indexers({ onBack }: { onBack: () => void }) {
  const [list, setList] = useState<Indexer[] | null>(null);
  const [adding, setAdding] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const load = () => api<{ indexers: Indexer[] }>("indexers").then((r) => setList(r.indexers)).catch(fail);
  useEffect(() => void load(), []);

  const act = async (id: string, fn: () => Promise<unknown>) => {
    setBusy(id);
    try {
      await fn();
    } catch (e) {
      fail(e);
    } finally {
      setBusy(null);
      void load();
    }
  };
  const test = (ix: Indexer) =>
    act(ix.id, async () => {
      const r = await api<{ ok: boolean; detail: string }>(`indexers/${ix.id}/test`, { method: "POST" });
      toast(r.ok ? r.detail : `Not working: ${r.detail}`);
    });

  return (
    <div class="screen">
      <ScreenHeader title="Indexers" sub="Torznab feeds, kept on this phone" onBack={onBack} />
      <section class="card">
        <h3>Your indexers</h3>
        <p class="help">Each one is a Torznab address and its API key. The key is kept encrypted on this phone and never shown again. Test only asks the feed what it offers; nothing is searched or downloaded.</p>
        {list === null ? <p class="help">Loading…</p> : list.length === 0 ? <p class="help">None yet.</p> : null}
        {(list ?? []).map((ix) => (
          <div class="ix-row" key={ix.id}>
            <div class="ix-what">
              <strong>{ix.name}</strong>
              <small>
                {ix.url}
                {ix.apiPath !== "/api" ? ` (${ix.apiPath})` : ""}
                {ix.source === "prowlarr" ? " · from Prowlarr" : ""}
                {ix.hasKey ? "" : " · no API key"}
              </small>
              {ix.lastTest ? <small class={ix.lastTest.ok ? "" : "warn-text"}>{ix.lastTest.ok ? "✓ " : "✗ "}{ix.lastTest.detail}</small> : null}
            </div>
            <label class="toggle">
              <span>{ix.enabled ? "On" : "Off"}</span>
              <input type="checkbox" checked={ix.enabled} disabled={busy === ix.id} onChange={() => act(ix.id, () => api(`indexers/${ix.id}`, { method: "PUT", body: { enabled: !ix.enabled } }))} />
            </label>
            <div class="inline">
              <button class="btn secondary" disabled={busy === ix.id} onClick={() => void test(ix)}>
                {busy === ix.id ? "Testing…" : "Test"}
              </button>
              <button
                class="btn secondary"
                disabled={busy === ix.id}
                onClick={() => {
                  const key = prompt(`New API key for ${ix.name} (leave empty to keep the saved one)`);
                  if (key) void act(ix.id, () => api(`indexers/${ix.id}`, { method: "PUT", body: { apiKey: key } }));
                }}
              >
                Change key
              </button>
              <button class="btn secondary" disabled={busy === ix.id} onClick={() => confirm(`Remove ${ix.name}? Its saved key is deleted too.`) && void act(ix.id, () => api(`indexers/${ix.id}`, { method: "DELETE" }))}>
                Remove
              </button>
            </div>
          </div>
        ))}
        {adding ? (
          <AddForm onDone={() => (setAdding(false), void load())} />
        ) : (
          <button class="btn" onClick={() => setAdding(true)}>
            Add indexer
          </button>
        )}
      </section>
      <ProwlarrSection onSaved={() => void load()} />
    </div>
  );
}

function AddForm({ onDone }: { onDone: () => void }) {
  const [busy, setBusy] = useState(false);
  const save = async (form: HTMLFormElement) => {
    const f = new FormData(form);
    setBusy(true);
    try {
      const ix = await api<Indexer>("indexers", { method: "POST", body: { name: f.get("name"), url: f.get("url"), apiKey: f.get("key"), apiPath: f.get("path") || "/api" } });
      const r = await api<{ ok: boolean; detail: string }>(`indexers/${ix.id}/test`, { method: "POST" }).catch(() => null);
      toast(r ? (r.ok ? `Added. ${r.detail}` : `Added, but the test failed: ${r.detail}`) : "Added.");
      onDone();
    } catch (e) {
      fail(e);
    } finally {
      setBusy(false);
    }
  };
  return (
    <form onSubmit={(e) => (e.preventDefault(), void save(e.currentTarget))}>
      <div class="field">
        <label for="ix-name">Name (optional)</label>
        <input id="ix-name" name="name" maxLength={80} placeholder="My indexer" />
      </div>
      <div class="field">
        <label for="ix-url">Torznab address</label>
        <input id="ix-url" name="url" required maxLength={300} inputMode="url" autoCapitalize="off" placeholder="http://192.168.1.20:9696/1" />
      </div>
      <div class="field">
        <label for="ix-key">API key</label>
        <input id="ix-key" name="key" type="password" autoComplete="off" maxLength={200} />
      </div>
      <div class="field">
        <label for="ix-path">API path</label>
        <input id="ix-path" name="path" maxLength={80} value="/api" autoCapitalize="off" />
      </div>
      <div class="inline">
        <button class="btn" disabled={busy}>
          {busy ? "Adding…" : "Add and test"}
        </button>
        <button type="button" class="btn secondary" disabled={busy} onClick={onDone}>
          Cancel
        </button>
      </div>
    </form>
  );
}

// ---------------- Prowlarr ----------------

function ProwlarrSection({ onSaved }: { onSaved: () => void }) {
  const builtinOn = useFlag("prowlarr.builtin");
  const [conn, setConn] = useState<Conn | null>(null);
  const [builtin, setBuiltin] = useState<Builtin | null>(null);
  const load = () =>
    api<{ connection: Conn; builtin: Builtin }>("prowlarr")
      .then((r) => (setConn(r.connection), setBuiltin(r.builtin)))
      .catch(fail);
  useEffect(() => void load(), []);
  // While installing or starting, follow the progress.
  const moving = builtin?.stage === "installing" || builtin?.stage === "starting";
  useEffect(() => {
    if (!moving) return;
    const t = window.setInterval(() => void load(), 2000);
    return () => window.clearInterval(t);
  }, [moving]);

  const post = (path: string) => api(path, { method: "POST" }).catch(fail).finally(() => void load());
  const connected = Boolean(conn?.mode && conn.url && conn.hasKey);

  return (
    <section class="card">
      <h3>Prowlarr</h3>
      <p class="help">Prowlarr knows hundreds of indexers. Add them here, then save the ones you want to your list (through their Torznab feed).</p>
      {builtinOn && builtin ? (
        <div class="ix-builtin">
          <strong>Prowlarr inside DanDroid (experiment)</strong>
          <small>{builtin.message ?? { "not-installed": "Not installed.", installing: "Installing…", installed: `Installed${builtin.version ? ` (${builtin.version})` : ""}. Not running.`, starting: "Starting…", running: "Running.", error: "Something went wrong." }[builtin.stage]}</small>
          {builtin.progress !== undefined ? <progress max={100} value={builtin.progress} /> : null}
          {builtin.log ? (
            <details>
              <summary>What Prowlarr printed</summary>
              <pre class="ix-log">{builtin.log}</pre>
            </details>
          ) : null}
          <div class="inline">
            {builtin.stage === "not-installed" ? (
              <button class="btn" onClick={() => confirm("Download Prowlarr (about 100 MB) and its Linux system libraries from their official sites?") && void post("prowlarr/builtin/install")}>
                Install
              </button>
            ) : null}
            {builtin.stage === "installed" || builtin.stage === "error" ? (
              <button class="btn" onClick={() => void post("prowlarr/builtin/start")}>
                Start
              </button>
            ) : null}
            {builtin.stage === "running" || builtin.stage === "starting" ? (
              <button class="btn secondary" onClick={() => void post("prowlarr/builtin/stop")}>
                Stop
              </button>
            ) : null}
            {builtin.stage !== "not-installed" && !moving ? (
              <button class="btn secondary" onClick={() => confirm("Remove Prowlarr and the indexers saved in it? Your own list is kept.") && void post("prowlarr/builtin/uninstall")}>
                Remove
              </button>
            ) : null}
          </div>
        </div>
      ) : (
        <p class="help">To run Prowlarr on this phone, turn on "Prowlarr inside DanDroid" in Settings → AI → Optional features (an experiment; it may not start on every phone).</p>
      )}
      {connected ? (
        <ProwlarrIndexers conn={conn!} onDisconnect={() => void post("prowlarr/disconnect")} onSaved={onSaved} />
      ) : conn && builtin?.stage !== "running" ? (
        <RemoteForm onDone={() => void load()} />
      ) : null}
    </section>
  );
}

function RemoteForm({ onDone }: { onDone: () => void }) {
  const [busy, setBusy] = useState(false);
  const save = async (form: HTMLFormElement) => {
    const f = new FormData(form);
    setBusy(true);
    try {
      await api("prowlarr/connect", { method: "POST", body: { url: f.get("url"), apiKey: f.get("key") } });
      toast("Connected to Prowlarr");
      onDone();
    } catch (e) {
      fail(e);
    } finally {
      setBusy(false);
    }
  };
  return (
    <details>
      <summary>Use a Prowlarr on another device</summary>
      <form onSubmit={(e) => (e.preventDefault(), void save(e.currentTarget))}>
        <div class="field">
          <label for="pr-url">Prowlarr's address</label>
          <input id="pr-url" name="url" required maxLength={300} inputMode="url" autoCapitalize="off" placeholder="http://192.168.1.20:9696" />
        </div>
        <div class="field">
          <label for="pr-key">API key (Prowlarr → Settings → General)</label>
          <input id="pr-key" name="key" type="password" autoComplete="off" maxLength={200} required />
        </div>
        <button class="btn" disabled={busy}>
          {busy ? "Connecting…" : "Connect"}
        </button>
      </form>
    </details>
  );
}

function ProwlarrIndexers({ conn, onDisconnect, onSaved }: { conn: Conn; onDisconnect: () => void; onSaved: () => void }) {
  const [list, setList] = useState<PIndexer[] | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState<number | null>(null);
  const [browsing, setBrowsing] = useState(false);
  const load = () =>
    api<{ indexers: PIndexer[] }>("prowlarr/indexers")
      .then((r) => (setList(r.indexers), setProblem(null)))
      .catch((e) => setProblem((e as Error).message));
  useEffect(() => void load(), [conn.url]);
  const act = async (id: number, fn: () => Promise<unknown>, done?: string) => {
    setBusy(id);
    try {
      await fn();
      if (done) toast(done);
    } catch (e) {
      fail(e);
    } finally {
      setBusy(null);
      void load();
    }
  };

  return (
    <div>
      <p class="help">
        Connected to {conn.mode === "builtin" ? "the Prowlarr on this phone" : conn.url}.{" "}
        {conn.mode === "remote" ? (
          <button class="btn secondary" onClick={onDisconnect}>
            Disconnect
          </button>
        ) : null}
      </p>
      {problem ? <p class="help warn-text">{problem}</p> : list === null ? <p class="help">Loading…</p> : list.length === 0 ? <p class="help">Prowlarr has no indexers yet.</p> : null}
      {(list ?? []).map((ix) => (
        <div class="ix-row" key={ix.id}>
          <div class="ix-what">
            <strong>{ix.name}</strong>
            <small>
              {ix.definition} · {ix.privacy || "?"} · {ix.protocol}
              {ix.inMyList ? " · in your list" : ""}
            </small>
          </div>
          <label class="toggle">
            <span>{ix.enabled ? "On" : "Off"}</span>
            <input type="checkbox" checked={ix.enabled} disabled={busy === ix.id} onChange={() => act(ix.id, () => api(`prowlarr/indexers/${ix.id}`, { method: "PUT", body: { enabled: !ix.enabled } }))} />
          </label>
          <div class="inline">
            <button class="btn secondary" disabled={busy === ix.id} onClick={() => void act(ix.id, () => api(`prowlarr/indexers/${ix.id}/test`, { method: "POST" }), `${ix.name} is working`)}>
              Test
            </button>
            {ix.inMyList ? null : (
              <button class="btn secondary" disabled={busy === ix.id} onClick={() => void act(ix.id, () => api(`prowlarr/indexers/${ix.id}/save`, { method: "POST" }).then(onSaved), "Saved to your list")}>
                Save to my list
              </button>
            )}
            <button class="btn secondary" disabled={busy === ix.id} onClick={() => confirm(`Remove ${ix.name} from Prowlarr?`) && void act(ix.id, () => api(`prowlarr/indexers/${ix.id}`, { method: "DELETE" }))}>
              Remove
            </button>
          </div>
        </div>
      ))}
      {browsing ? (
        <Catalogue prowlarrUrl={conn.url} onClose={() => setBrowsing(false)} onAdded={() => (setBrowsing(false), void load())} />
      ) : problem ? null : (
        <button class="btn" onClick={() => setBrowsing(true)}>
          Add from Prowlarr's catalogue
        </button>
      )}
    </div>
  );
}

function Catalogue({ prowlarrUrl, onClose, onAdded }: { prowlarrUrl?: string; onClose: () => void; onAdded: () => void }) {
  const [q, setQ] = useState("");
  const [found, setFound] = useState<{ total: number; items: Entry[] } | null>(null);
  const [picked, setPicked] = useState<string | null>(null);
  useEffect(() => {
    const t = window.setTimeout(() => void api<{ total: number; items: Entry[] }>(`prowlarr/catalogue?q=${encodeURIComponent(q)}`).then(setFound).catch(fail), 300);
    return () => window.clearTimeout(t);
  }, [q]);
  if (picked) return <NewIndexer definition={picked} prowlarrUrl={prowlarrUrl} onCancel={() => setPicked(null)} onAdded={onAdded} />;
  return (
    <div>
      <div class="field">
        <label for="cat-q">Search Prowlarr's catalogue</label>
        <input id="cat-q" value={q} maxLength={80} placeholder="Name" onInput={(e) => setQ(val(e))} />
      </div>
      {found ? (
        <p class="help">
          {found.items.length < found.total && q ? `${found.items.length} shown` : `${found.total} in the catalogue`}
          {found.items.length >= 60 ? " (type to narrow it down)" : ""}
        </p>
      ) : (
        <p class="help">Loading…</p>
      )}
      {(found?.items ?? []).map((x) => (
        <button class="ix-pick" key={x.definition} onClick={() => setPicked(x.definition)}>
          <strong>{x.name}</strong>
          <small>
            {x.privacy || "?"} · {x.protocol}
            {x.language ? ` · ${x.language}` : ""}
            {x.description ? ` · ${x.description}` : ""}
          </small>
        </button>
      ))}
      <button class="btn secondary" onClick={onClose}>
        Close
      </button>
    </div>
  );
}

function NewIndexer({ definition, prowlarrUrl, onCancel, onAdded }: { definition: string; prowlarrUrl?: string; onCancel: () => void; onAdded: () => void }) {
  const [entry, setEntry] = useState<{ name: string; description?: string; privacy: string; needsLogin: boolean; fields: Field[] } | null>(null);
  const [values, setValues] = useState<Record<string, unknown>>({});
  const [name, setName] = useState("");
  const [busy, setBusy] = useState<"test" | "add" | null>(null);
  useEffect(() => {
    void api<{ name: string; description?: string; privacy: string; needsLogin: boolean; fields: Field[] }>(`prowlarr/catalogue/${encodeURIComponent(definition)}`)
      .then((e) => (setEntry(e), setName(e.name)))
      .catch((e) => (fail(e), onCancel()));
  }, [definition]);
  if (!entry) return <p class="help">Loading…</p>;
  if (entry.needsLogin)
    return (
      <div>
        <h4>{entry.name}</h4>
        <p class="help warn-text">This indexer signs in with a password, cookie or code. DanDroid never handles those, so add it in Prowlarr's own page{prowlarrUrl ? " (open it in your browser)" : ""}. Once it's there, you can test, switch and save it here.</p>
        {prowlarrUrl ? (
          <a class="btn secondary" href={prowlarrUrl} target="_blank" rel="noopener">
            Open Prowlarr's page
          </a>
        ) : null}
        <button class="btn secondary" onClick={onCancel}>
          Back
        </button>
      </div>
    );
  const shown = entry.fields.filter((f) => !f.advanced && !f.login);
  const value = (f: Field) => (Object.hasOwn(values, f.name) ? values[f.name] : f.value);
  const put = (n: string, v: unknown) => setValues((x) => ({ ...x, [n]: v }));
  const run = async (what: "test" | "add") => {
    setBusy(what);
    try {
      const body = { definition, values, name };
      if (what === "test") {
        await api("prowlarr/indexers/test-new", { method: "POST", body });
        toast("Prowlarr says it works");
      } else {
        await api("prowlarr/indexers", { method: "POST", body });
        toast(`${name} added to Prowlarr`);
        onAdded();
      }
    } catch (e) {
      fail(e);
    } finally {
      setBusy(null);
    }
  };
  return (
    <div>
      <h4>{entry.name}</h4>
      {entry.description ? <p class="help">{entry.description}</p> : null}
      <div class="field">
        <label for="ni-name">Name</label>
        <input id="ni-name" value={name} maxLength={80} onInput={(e) => setName(val(e))} />
      </div>
      {shown.map((f) =>
        f.type === "checkbox" ? (
          <label class="toggle" key={f.name}>
            <span>{f.label}</span>
            <input type="checkbox" checked={Boolean(value(f))} onChange={(e) => put(f.name, (e.target as HTMLInputElement).checked)} />
          </label>
        ) : f.type === "select" && f.options ? (
          <div class="field" key={f.name}>
            <label>{f.label}</label>
            <select value={String(value(f) ?? "")} onChange={(e) => put(f.name, f.options!.find((o) => String(o.value) === (e.target as HTMLSelectElement).value)?.value)}>
              {f.options.map((o) => (
                <option value={String(o.value)}>{o.name}</option>
              ))}
            </select>
            {f.help ? <small class="help">{f.help}</small> : null}
          </div>
        ) : (
          <div class="field" key={f.name}>
            <label>{f.label}</label>
            <input
              type={f.secret ? "password" : f.type === "number" ? "number" : "text"}
              autoComplete="off"
              autoCapitalize="off"
              value={f.secret ? (values[f.name] as string) ?? "" : String(value(f) ?? "")}
              onInput={(e) => put(f.name, f.type === "number" ? Number(val(e)) : val(e))}
            />
            {f.help ? <small class="help">{f.help}</small> : null}
          </div>
        ),
      )}
      <div class="inline">
        <button class="btn secondary" disabled={busy !== null} onClick={() => void run("test")}>
          {busy === "test" ? "Testing…" : "Test"}
        </button>
        <button class="btn" disabled={busy !== null} onClick={() => void run("add")}>
          {busy === "add" ? "Adding…" : "Add to Prowlarr"}
        </button>
        <button class="btn secondary" disabled={busy !== null} onClick={onCancel}>
          Back
        </button>
      </div>
    </div>
  );
}
