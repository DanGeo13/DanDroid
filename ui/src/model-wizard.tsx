import { useEffect, useState } from "preact/hooks";
import { api } from "./api.ts";

type WizardModel = {
  id: string; name: string; file: string; phases: string[];
  state: "waiting" | "testing" | "passed" | "failed" | "skipped"; ms?: number; error?: string; warning?: string; note?: string;
};
type Mode = "check" | "skills";
type Wizard = {
  state: "idle" | "running" | "problem" | "done" | "stopped"; mode: Mode;
  models: WizardModel[]; current: number | null;
  phase: { index: number; name: string; elapsedMs: number } | null;
  percent: number; remainingMs: number | null; slow: string | null; problem: string | null; paused: string[];
  limitMs: number;
};
type Found = { id: string; name: string; family?: string; projector: boolean; error?: string; text: boolean };

const clock = (ms: number) => {
  const s = Math.max(0, Math.round(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
};
const left = (ms: number) => ms < 60_000 ? "Less than a minute left" : `About ${Math.round(ms / 60_000)} min left`;
const MARK: Record<WizardModel["state"], string> = { waiting: "○", testing: "●", passed: "✓", failed: "✕", skipped: "–" };
const WORD: Record<WizardModel["state"], string> = { waiting: "Waiting", testing: "Testing", passed: "Passed", failed: "Failed", skipped: "Skipped" };

/**
 * Settings → AI → On-phone specialists: the setup wizard. One button tests every model in turn, with the other
 * on-phone AIs paused, and shows which model and step is running, how far along it is, and anything that goes wrong.
 */
export function ModelWizard(props: {
  folderGranted: boolean; models: Found[]; families: Record<string, string>;
  pickFolder?: () => void; refresh: () => void; onChange: () => void;
}) {
  const [w, setW] = useState<Wizard | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const load = () => api<Wizard>("experts/wizard").then(setW).catch((e: Error) => setError(e.message));
  useEffect(() => void load(), []);
  const live = w?.state === "running" || w?.state === "problem";
  useEffect(() => {
    if (!live) return;
    const poll = setInterval(() => void load(), 1000);
    return () => clearInterval(poll);
  }, [live]);
  // When the run ends, the model list above it has new results.
  useEffect(() => { if (w && (w.state === "done" || w.state === "stopped")) props.onChange(); }, [w?.state]);

  // Which models to test: by default the ones that haven't passed yet (all of them if every one has).
  const [picked, setPicked] = useState<string[] | null>(null);
  const [mode, setMode] = useState<Mode>("check");
  async function act(action: "start" | "retry" | "skip" | "stop" | "close", body: object = {}) {
    setError("");
    setBusy(true);
    try {
      setW(await api<Wizard>(`experts/wizard/${action}`, { method: "POST", body }));
      if (action === "close") setPicked(null);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  if (!w) return null;
  const found = props.folderGranted ? props.models.filter((m) => m.family && !m.projector && !m.error) : [];
  // The skills benchmark needs a model that has passed the quick check.
  const testable = mode === "skills" ? found.filter((m) => m.text) : found;
  const notPassed = testable.filter((m) => !m.text).map((m) => m.id);
  const chosen = (picked ?? (mode === "skills" || !notPassed.length ? testable.map((m) => m.id) : notPassed)).filter((id) => testable.some((m) => m.id === id));
  const noun = mode === "skills" ? "Benchmark" : "Test";

  if (w.state === "idle") {
    return (
      <div class="wizard">
        <h3 class="wizard-title">Test your models</h3>
        <p class="help">Tests the models you choose, one at a time. While it runs, the other on-phone AIs are paused. Cloud AIs keep answering.</p>
        <fieldset class="wizard-pick wizard-mode">
          <legend class="help">What to run</legend>
          <label class="wizard-choice">
            <input type="radio" name="wizard-mode" checked={mode === "check"} disabled={busy} onChange={() => { setMode("check"); setPicked(null); }} />
            <span><strong>Quick check</strong><span class="help"> · Can it load, write and use tools? About a minute a model.</span></span>
          </label>
          <label class="wizard-choice">
            <input type="radio" name="wizard-mode" checked={mode === "skills"} disabled={busy} onChange={() => { setMode("skills"); setPicked(null); }} />
            <span><strong>Skills benchmark</strong><span class="help"> · 17 tasks: coding, product, skills, instructions, reviewing, testing, your style and workflows. Decides which model does each team job. 10 to 40 minutes a model.</span></span>
          </label>
        </fieldset>
        <ol class="wizard-steps">
          <li class={props.folderGranted ? "done" : "now"}>
            <span>{props.folderGranted ? "AIModels folder chosen" : "Choose your AIModels folder"}</span>
            {!props.folderGranted && props.pickFolder ? <button class="btn small" onClick={props.pickFolder}>Choose folder</button> : null}
          </li>
          <li class={!props.folderGranted ? "" : testable.length ? "done" : "now"}>
            <span>{testable.length ? `Found ${testable.length} model${testable.length === 1 ? "" : "s"}` : "Find the models"}</span>
            {props.folderGranted && !testable.length ? <button class="btn small secondary" onClick={props.refresh}>Look again</button> : null}
          </li>
          <li class={testable.length ? "now" : ""}><span>Choose which to {noun.toLowerCase()}</span></li>
        </ol>
        {mode === "skills" && found.length && !testable.length ? <p class="help">None of your models has passed the quick check yet. Run that first.</p> : null}
        {testable.length ? (
          <fieldset class="wizard-pick">
            <legend class="help">Models to {noun.toLowerCase()}</legend>
            {testable.map((m) => {
              const label = props.families[m.family!] ?? m.name;
              const twin = testable.filter((o) => o.family === m.family).length > 1;
              return (
                <label key={m.id} class="wizard-choice">
                  <input type="checkbox" checked={chosen.includes(m.id)} disabled={busy}
                    onChange={() => setPicked(chosen.includes(m.id) ? chosen.filter((id) => id !== m.id) : [...chosen, m.id])} />
                  <span><strong>{label}</strong><span class="help"> · {mode === "skills" ? "Passed the quick check" : m.text ? "Passed before" : "Not passed yet"}</span>
                    {twin ? <span class="wizard-file">{m.name}</span> : null}</span>
                </label>
              );
            })}
            <div class="wizard-actions">
              <button type="button" class="btn small secondary" disabled={busy} onClick={() => setPicked(testable.map((m) => m.id))}>Select all</button>
              <button type="button" class="btn small secondary" disabled={busy} onClick={() => setPicked([])}>Clear</button>
            </div>
          </fieldset>
        ) : null}
        {error ? <p role="alert">{error}</p> : null}
        <button class="btn" disabled={busy || !chosen.length} onClick={() => act("start", { ids: chosen, mode })}>
          {chosen.length === testable.length && testable.length > 1 ? `${noun} all ${testable.length}` : `${noun} ${chosen.length} model${chosen.length === 1 ? "" : "s"}`}
        </button>
      </div>
    );
  }

  const m = w.current === null ? undefined : w.models[w.current];
  const position = w.current === null ? w.models.length : w.current + 1;
  const passed = w.models.filter((x) => x.state === "passed").length;
  const skills = w.mode === "skills";
  const what = skills ? "Skills benchmark" : "Model tests";
  return (
    <div class="wizard" aria-live="polite">
      <h3 class="wizard-title">
        {w.state === "done" ? `${what} finished` : w.state === "stopped" ? `${what} stopped` : w.state === "problem" ? "A test needs you" : `${skills ? "Benchmarking" : "Testing"} ${position} of ${w.models.length}: ${m?.name ?? ""}`}
      </h3>
      <div class="wizard-bar" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={w.percent} aria-label="Overall progress">
        <span style={{ width: `${w.percent}%` }} />
      </div>
      <p class="wizard-numbers"><strong>{w.percent}%</strong>
        <span>{w.state === "running" && w.remainingMs !== null ? left(w.remainingMs) : w.state === "done" ? `${passed} of ${w.models.length} ${skills ? "benchmarked" : "passed"}` : ""}</span>
      </p>

      {w.state === "running" && m && w.phase && skills ? (
        // Seventeen tasks are too many to list: the one under way, and how far through.
        <div class="wizard-now">
          <p class="wizard-task">
            <span>{w.phase.index === 0 ? w.phase.name : <>Task {w.phase.index} of {m.phases.length - 1} · <strong>{w.phase.name}</strong></>}</span>
            <span class="wizard-time">{clock(w.phase.elapsedMs)}</span>
          </p>
          {w.slow ? <p class="wizard-slow" role="status">{w.slow}</p> : null}
        </div>
      ) : w.state === "running" && m && w.phase ? (
        <div class="wizard-now">
          <ol class="wizard-phases">
            {m.phases.map((name, i) => (
              <li key={name} class={i < w.phase!.index ? "done" : i === w.phase!.index ? "now" : ""}>
                <span>{name}</span>{i === w.phase!.index ? <span class="wizard-time">{clock(w.phase!.elapsedMs)}</span> : null}
              </li>
            ))}
          </ol>
          {w.slow ? <p class="wizard-slow" role="status">{w.slow}</p> : null}
        </div>
      ) : null}

      {w.state === "problem" ? (
        <div class="wizard-problem" role="alert">
          <p><strong>{w.problem}</strong></p>
          <p class="help">The other on-phone AIs stay paused until you choose.</p>
          <div class="wizard-actions">
            <button class="btn small" disabled={busy} onClick={() => act("retry")}>Try again</button>
            <button class="btn small secondary" disabled={busy} onClick={() => act("skip")}>Skip this model</button>
            <button class="btn small secondary" disabled={busy} onClick={() => act("stop")}>Stop</button>
          </div>
        </div>
      ) : null}

      <ul class="wizard-models">
        {w.models.map((x) => (
          <li key={x.id} class={`is-${x.state}`}>
            <span class="wizard-mark" aria-hidden="true">{MARK[x.state]}</span>
            <span class="wizard-name"><strong>{x.name}</strong>
              <span class="help"> · {WORD[x.state]}{x.ms && x.state !== "testing" ? ` in ${clock(x.ms)}` : ""}</span>
              {w.models.filter((y) => y.name === x.name).length > 1 ? <span class="wizard-file">{x.file}</span> : null}
              {x.error && x.state === "failed" ? <span class="wizard-error">{x.error}</span> : null}
              {x.note ? <span class="wizard-note">{x.note}</span> : null}
              {x.warning ? <span class="wizard-warning">{x.warning}</span> : null}
            </span>
          </li>
        ))}
      </ul>
      {w.state === "running" ? <p class="help">Paused while testing: {w.paused.join(", ")}. {skills
        ? `A task that takes over ${Math.round(w.limitMs / 60_000)} minutes is stopped and marked as not done; the rest still run.`
        : `A step that takes over ${Math.round(w.limitMs / 60_000)} minutes is stopped and you get an alert.`}</p> : null}
      {w.state === "done" && skills ? <p class="help">Read each model's answers and see who does which job under Skills benchmark results.</p> : null}
      {error ? <p role="alert">{error}</p> : null}
      {w.state === "running" ? <button class="btn small secondary" disabled={busy} onClick={() => act("stop")}>Stop testing</button> : null}
      {w.state === "done" || w.state === "stopped" ? (
        <div class="wizard-actions">
          <button class="btn small" disabled={busy} onClick={() => act("close")}>Done</button>
          <button class="btn small secondary" disabled={busy} onClick={() => act("close")}>Test again</button>
        </div>
      ) : null}
    </div>
  );
}
