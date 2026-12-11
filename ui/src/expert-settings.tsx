import { useEffect, useState } from "preact/hooks";
import { api } from "./api.ts";
import { ModelWizard } from "./model-wizard.tsx";
import { SkillsResults } from "./skills-results.tsx";
import { TeamPanel } from "./team-panel.tsx";

type FileModel = {
  id: string; name: string; family?: string; size: number; text: boolean; tools: boolean; vision: boolean;
  enabled: boolean; projector: boolean; error?: string;
  metadata?: Record<string, unknown>;
  validation?: { at: string; error?: string };
  bench?: { passed: number; total: number; score: number | null; medianMs: number; peakRssBytes: number | null; chargeMicroAh: number | null; dimensions: Record<string, number | null>; cases: { id: string; passed: boolean; ms: number }[] };
  stats: { runs: number; successful: number; last?: { at: string; tokensPerSecond?: number; rssBytes?: number }; recentFailures: { at: string; failure?: string }[] };
};
type Settings = {
  enabled: boolean; routing: "auto" | "manual"; manual?: string; external: "explicit" | "blocked";
  workflowReviewer?: "chatgpt" | "claude" | null;
  maxMemoryMiB: number; disabled: string[]; responsibilities: Record<string, string>;
  roles?: Record<string, string>; keepWarmSeconds?: number; styleSample?: string;
};
type Status = {
  error?: string; folderGranted: boolean; models: FileModel[];
  prefs: Settings; families: Record<string, string>; routes: Record<string, { label: string; families: string[] }>;
  runner?: { state: string; model: string | null; rssBytes?: number };
  testing?: { id: string; benchmark: boolean }; testError?: string;
  levels?: Record<string, { name: string; help: string }>;
  world?: { key: string; source: string; retrievedAt: string; verification: string; fresh: boolean }[];
};
const size = (bytes?: number | null) => bytes && bytes > 0 ? `${(bytes / 2 ** 30).toFixed(2)} GiB` : "Unavailable";
const QUANT: Record<number, string> = {
  0: "F32", 1: "F16", 2: "Q4_0", 3: "Q4_1", 7: "Q8_0", 8: "Q5_0", 9: "Q5_1",
  10: "Q2_K", 11: "Q3_K_S", 12: "Q3_K_M", 13: "Q3_K_L", 14: "Q4_K_S", 15: "Q4_K_M",
  16: "Q5_K_S", 17: "Q5_K_M", 18: "Q6_K", 32: "BF16",
};
const capture = (e: Event) => (e.currentTarget as HTMLSelectElement).value;

export function ExpertSettings() {
  const [st, setStatus] = useState<Status | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [finished, setFinished] = useState(0);
  const load = () => api<Status>("experts").then(setStatus).catch((e: Error) => setError(e.message));
  useEffect(() => {
    void load();
    window.addEventListener("dandroid-model-folder", load);
    return () => window.removeEventListener("dandroid-model-folder", load);
  }, []);
  useEffect(() => {
    // Specialists are on by default; only keep checking while a test runs or a model is in memory.
    const active = st?.testing || st?.runner && ["loading", "ready"].includes(st.runner.state) || st?.prefs.enabled && st.models.some((m) => m.text && m.enabled);
    if (!active) return;
    const poll = setInterval(() => void load(), 4000);
    return () => clearInterval(poll);
  }, [Boolean(st?.testing), st?.runner?.state, st?.prefs.enabled, st?.models.some((m) => m.text && m.enabled)]);
  async function action(path: string, body: object, method = "POST") {
    setError("");
    setBusy(true);
    try {
      await api(path, { body, method });
      await load();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  const save = (change: Partial<Settings>) => void action("experts", change, "PUT");
  if (!st) return <div class="section"><h2>On-phone specialists</h2><p role="status">{error || "Checking the phone…"}</p></div>;
  const { prefs, families, routes } = st;
  const available = st.models.filter((m) => m.family && !m.projector);
  const missing = Object.entries(families).filter(([id]) => !available.some((m) => m.family === id)).map(([, name]) => name);
  const shell = (window as Window & { MausDroidShell?: { pickModelFolder?: () => void } }).MausDroidShell;
  const loaded = st.models.find((item) => item.id === st.runner?.model);
  return (
    <section class="section">
      <h2>On-phone specialists</h2>
      <p class="help">Typed chat goes to the tested models in your AIModels folder first, one model in memory at a time. Until one passes its test, or when a request needs DanDroid to change something, your bot's usual AI answers and the activity says why.</p>
      <ModelWizard folderGranted={st.folderGranted} models={st.models} families={families} onChange={() => { void load(); setFinished((n) => n + 1); }}
        pickFolder={shell?.pickModelFolder ? () => shell.pickModelFolder?.() : undefined} refresh={() => void action("experts/discover", {})} />
      <SkillsResults stamp={finished} styleSample={prefs.styleSample} roleChoices={prefs.roles} families={families} onSaved={() => void load()} />
      <label class="toggle"><span>Use on-phone specialists for typed chat</span>
        <input type="checkbox" checked={prefs.enabled} disabled={busy || (!prefs.enabled && !available.some((m) => m.text && m.enabled))} onChange={() => save({ enabled: !prefs.enabled })} />
      </label>
      {st.error ? <p class="help" role="status">{st.error}</p> : null}
      {error || st.testError ? <p role="alert">{error || st.testError}</p> : null}
      {shell?.pickModelFolder ? <button class="btn" onClick={() => shell.pickModelFolder?.()}>{st.folderGranted ? "Change AIModels folder" : "Choose AIModels folder"}</button> : null}{" "}
      <button class="btn" disabled={busy || !st.folderGranted} onClick={() => action("experts/discover", {})}>Refresh files</button>{" "}
      {st.testing || st.runner && ["loading", "ready"].includes(st.runner.state) ?
        <button class="btn" disabled={busy} onClick={() => action("experts/unload", {})}>{st.testing ? "Stop test" : "Unload model"}</button> : null}
      {st.testing || loaded ? <p class="help" role="status">{st.testing ? st.testing.benchmark ? "Benchmark running. This can take several minutes." : "Testing the model…" :
        `${loaded!.name} · ${st.runner?.state} · memory ${size(st.runner?.rssBytes)}`}</p> : null}
      {st.folderGranted && missing.length > 0 ? <p class="help">Awaiting discovery: {missing.join(", ")}.</p> : null}
      {st.models.map((m) => {
        const code = Number(m.metadata?.["general.file_type"]);
        const quant = QUANT[code] ?? (/\b(?:Q[2-8]|IQ[1-4])[_A-Z0-9]+\b/i.exec(m.name)?.[0] || "Unknown");
        const tasks = Object.entries(routes).filter(([intent, route]) => (prefs.responsibilities[intent] ?? route.families[0]) === m.family).map(([, route]) => route.label);
        return (
          <details class="row-detail expert-file" key={m.id}>
            <summary><strong>{m.family ? families[m.family] : m.projector ? "Vision component" : m.name}</strong>
              <span class="help"> · {m.error ? "Unreadable file" : m.text ? "Text tested" : m.projector ? "Projector" : m.family ? "Awaiting test" : "Unassigned"}</span>
            </summary>
            {m.family || m.projector ? <div class="help">{m.name}</div> : null}
            <div class="help">{quant} · {size(m.size)}{m.metadata?.["general.architecture"] ? ` · ${m.metadata["general.architecture"]}` : ""}</div>
            {tasks.length ? <p class="help">{tasks.join(", ")}</p> : null}
            {m.error || m.validation?.error ? <p role="status" class="help">{m.error || m.validation?.error}</p> : null}
            {m.text ? <div class="help">Tools {m.tools ? "tested" : "unverified"}{m.family === "gemma" ? ` · Images ${m.vision ? "tested" : "unverified"}` : ""}</div> : null}
            {m.stats.last ? <p class="help">
              {m.stats.successful}/{m.stats.runs} completed inference sessions · Last used {new Date(m.stats.last.at).toLocaleString()}
              {m.stats.last.tokensPerSecond ? ` · ${m.stats.last.tokensPerSecond.toFixed(1)} tokens/s` : ""}
              {m.stats.last.rssBytes ? ` · ${size(m.stats.last.rssBytes)} measured memory` : ""}
            </p> : null}
            {m.stats.recentFailures.map((failure, index) => <div class="help" key={index}>{new Date(failure.at).toLocaleString()} · {failure.failure}</div>)}
            {m.bench ? <>
              <p class="help">{m.bench.passed}/{m.bench.total} benchmark scenarios passed · {(m.bench.medianMs / 1000).toFixed(1)} s median · {size(m.bench.peakRssBytes)} peak
                {m.bench.chargeMicroAh ? ` · ${m.bench.chargeMicroAh} µAh battery change` : ""}
                {m.bench.score === null ? " · Full score needs all measurements" : ` · ${m.bench.score.toFixed(1)}/100 weighted score`}</p>
              <details class="row-detail"><summary>Scenario results</summary>
                <ul>{m.bench.cases.map((item) => <li key={item.id}>{item.id.replace(/-/g, " ")} · {item.passed ? "Passed" : "Failed"} · {(item.ms / 1000).toFixed(1)} s</li>)}</ul>
              </details>
            </> : null}
            {m.family && !m.error ? <>
              <label class="toggle"><span>Allow routing to this model</span>
                <input type="checkbox" checked={m.enabled} disabled={busy} onChange={() => save({ disabled: m.enabled ? [...prefs.disabled, m.id] : prefs.disabled.filter((id) => id !== m.id) })} />
              </label>
              <button class="btn" disabled={busy || Boolean(st.testing)} onClick={() => action("experts/test", { id: m.id })}>Test model</button>{" "}
              <button class="btn" disabled={busy || Boolean(st.testing)} onClick={() => action("experts/test", { id: m.id, benchmark: true })}>Run benchmark</button>
            </> : null}
          </details>
        );
      })}
      <details class="row-detail expert-file">
        <summary>Routing and memory settings</summary>
        <label class="field">Model choice
          <select value={prefs.routing} disabled={busy} onChange={(e) => save({ routing: capture(e) as Settings["routing"] })}>
            <option value="auto">Automatic</option><option value="manual">Choose one model</option>
          </select>
        </label>
        {prefs.routing === "manual" ? <label class="field">Preferred model
          <select value={prefs.manual ?? ""} disabled={busy} onChange={(e) => save({ manual: capture(e) })}>
            <option value="">Choose a model</option>
            {available.filter((m) => m.text && m.enabled).map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}
          </select>
        </label> : null}
        <label class="field">Maximum model memory (MiB)
          <input key={prefs.maxMemoryMiB} type="number" step={128} min={1024} max={8192} defaultValue={prefs.maxMemoryMiB}
            onChange={(e) => save({ maxMemoryMiB: (e.currentTarget as HTMLInputElement).valueAsNumber })} disabled={busy} />
        </label>
        <label class="field">External inference for specialist chat
          <select value={prefs.external} disabled={busy} onChange={(e) => save({ external: capture(e) as Settings["external"] })}>
            <option value="explicit">Only when I ask for Claude or Codex</option><option value="blocked">Blocked</option>
          </select>
        </label>
        <label class="field">Automatic workflow reviewer
          <select value={prefs.workflowReviewer ?? ""} disabled={busy || prefs.external === "blocked"} onChange={(e) => save({ workflowReviewer: (capture(e) || null) as Settings["workflowReviewer"] })}>
            <option value="">Ask me before each review</option><option value="chatgpt">Use Codex</option><option value="claude">Use Claude Code</option>
          </select>
          <span class="help">Selecting a reviewer allows DanDroid to send redacted step outcomes to your subscription after supervised runs or a failure report.</span>
        </label>
        {prefs.routing === "auto" ? <details class="row-detail"><summary>Expert responsibilities</summary>
          {Object.entries(routes).map(([intent, route]) =>
            <label class="field" key={intent}>{route.label}
              <select disabled={busy} value={prefs.responsibilities[intent] ?? ""} onChange={(e) => save({ responsibilities: { ...prefs.responsibilities, [intent]: capture(e) } })}>
                <option value="">Default ({families[route.families[0]]})</option>
                {Object.entries(families).map(([key, name]) => <option value={key} key={key}>{name}</option>)}
              </select>
            </label>,
          )}
        </details> : null}
      </details>
      <TeamPanel families={families} roles={prefs.roles} keepWarmSeconds={prefs.keepWarmSeconds} busy={busy} save={save} />
      {st.levels ? <details class="row-detail"><summary>How DanDroid shares out the work</summary>
        <ol class="levels">
          {Object.entries(st.levels).map(([level, l]) => <li key={level}><strong>{l.name}.</strong> {l.help}</li>)}
        </ol>
        <p class="help">DanDroid picks the smallest of these that fits each request. The chat shows who worked on it and why.</p>
        {st.world?.length ? <>
          <h3>Facts the specialists share</h3>
          <ul class="levels">
            {st.world.slice(-8).reverse().map((w) => <li key={w.key}>{w.source.replace(/_/g, " ")} · {w.verification === "verified" ? "from DanDroid's own data" : "reported by a source"} · {w.fresh ? "fresh" : "out of date, fetched again when needed"} · {new Date(w.retrievedAt).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}</li>)}
          </ul>
        </> : null}
      </details> : null}
    </section>
  );
}
