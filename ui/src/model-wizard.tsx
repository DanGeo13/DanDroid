import { useEffect, useState } from "preact/hooks";
import { api } from "./api.ts";

type WizardModel = {
  id: string; name: string; file: string; phases: string[];
  state: "waiting" | "testing" | "passed" | "failed" | "skipped"; ms?: number; error?: string; warning?: string;
};
type Wizard = {
  state: "idle" | "running" | "problem" | "done" | "stopped";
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

  async function act(action: "start" | "retry" | "skip" | "stop" | "close") {
    setError("");
    setBusy(true);
    try {
      setW(await api<Wizard>(`experts/wizard/${action}`, { method: "POST", body: {} }));
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  if (!w) return null;
  const testable = props.folderGranted ? props.models.filter((m) => m.family && !m.projector && !m.error) : [];

  if (w.state === "idle") {
    return (
      <div class="wizard">
        <h3 class="wizard-title">Test all models</h3>
        <p class="help">Tests each model in your AIModels folder, one at a time. While it runs, the other on-phone AIs are paused. Cloud AIs keep answering.</p>
        <ol class="wizard-steps">
          <li class={props.folderGranted ? "done" : "now"}>
            <span>{props.folderGranted ? "AIModels folder chosen" : "Choose your AIModels folder"}</span>
            {!props.folderGranted && props.pickFolder ? <button class="btn small" onClick={props.pickFolder}>Choose folder</button> : null}
          </li>
          <li class={!props.folderGranted ? "" : testable.length ? "done" : "now"}>
            <span>{testable.length ? `Found ${testable.length} model${testable.length === 1 ? "" : "s"}: ${testable.map((m) => {
              const label = props.families[m.family!] ?? m.name;
              return testable.filter((o) => o.family === m.family).length > 1 ? `${label} (${m.name})` : label;
            }).join(", ")}` : "Find the models"}</span>
            {props.folderGranted && !testable.length ? <button class="btn small secondary" onClick={props.refresh}>Look again</button> : null}
          </li>
          <li class={testable.length ? "now" : ""}><span>Test them</span></li>
        </ol>
        {error ? <p role="alert">{error}</p> : null}
        <button class="btn" disabled={busy || !testable.length} onClick={() => act("start")}>Start testing</button>
      </div>
    );
  }

  const m = w.current === null ? undefined : w.models[w.current];
  const position = w.current === null ? w.models.length : w.current + 1;
  const passed = w.models.filter((x) => x.state === "passed").length;
  return (
    <div class="wizard" aria-live="polite">
      <h3 class="wizard-title">
        {w.state === "done" ? "Model tests finished" : w.state === "stopped" ? "Model tests stopped" : w.state === "problem" ? "A test needs you" : `Testing ${position} of ${w.models.length}: ${m?.name ?? ""}`}
      </h3>
      <div class="wizard-bar" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={w.percent} aria-label="Overall progress">
        <span style={{ width: `${w.percent}%` }} />
      </div>
      <p class="wizard-numbers"><strong>{w.percent}%</strong>
        <span>{w.state === "running" && w.remainingMs !== null ? left(w.remainingMs) : w.state === "done" ? `${passed} of ${w.models.length} passed` : ""}</span>
      </p>

      {w.state === "running" && m && w.phase ? (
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
              {x.warning ? <span class="wizard-warning">{x.warning}</span> : null}
            </span>
          </li>
        ))}
      </ul>
      {w.state === "running" ? <p class="help">Paused while testing: {w.paused.join(", ")}. A step that takes over {Math.round(w.limitMs / 60_000)} minutes is stopped and you get an alert.</p> : null}
      {error ? <p role="alert">{error}</p> : null}
      {w.state === "running" ? <button class="btn small secondary" disabled={busy} onClick={() => act("stop")}>Stop testing</button> : null}
      {w.state === "done" || w.state === "stopped" ? (
        <div class="wizard-actions">
          <button class="btn small" disabled={busy} onClick={() => act("close")}>Done</button>
          <button class="btn small secondary" disabled={busy} onClick={() => act("start")}>Test again</button>
        </div>
      ) : null}
    </div>
  );
}
