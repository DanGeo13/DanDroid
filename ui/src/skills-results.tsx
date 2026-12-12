import { useEffect, useState } from "preact/hooks";
import { api } from "./api.ts";

type Check = { label: string; ok: boolean };
type Case = { id: string; skill: string; title: string; prompt: string; output: string; checks: Check[]; score: number; ms: number; error?: string };
type Model = {
  id: string; name: string; file: string; at: string; skills: Record<string, number>; roles: Record<string, number>;
  medianMs: number; penalty: number; passedChecks: number; totalChecks: number;
};
type Summary = {
  skills: Record<string, string>; roleLabels: Record<string, string>; minimum: number;
  roles: Record<string, { id: string; name: string; file?: string; score: number } | null>;
  models: Model[];
};

const seconds = (ms: number) => ms < 60_000 ? `${Math.round(ms / 1000)} s` : `${(ms / 60_000).toFixed(1)} min`;
const day = (iso: string) => new Date(iso).toLocaleString(undefined, { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" });

/** One model's answers to every task, with what was asked and each check, to read and judge for yourself. */
function Answers(props: { id: string; skills: Record<string, string> }) {
  const [cases, setCases] = useState<Case[] | null>(null);
  const [error, setError] = useState("");
  useEffect(() => void api<{ cases: Case[] }>(`skills-bench/${props.id}`).then((r) => setCases(r.cases)).catch((e: Error) => setError(e.message)), [props.id]);
  if (error) return <p role="alert">{error}</p>;
  if (!cases) return <p class="help" role="status">Loading the answers…</p>;
  return (
    <ul class="bench-cases">
      {cases.map((c) => {
        const passed = c.checks.filter((k) => k.ok).length;
        return (
          <li key={c.id}>
            <details class="bench-case">
              <summary>
                <span class={`bench-tally ${passed === c.checks.length ? "is-ok" : passed ? "is-part" : "is-bad"}`}>{passed}/{c.checks.length}</span>
                <span><strong>{c.title}</strong><span class="help"> · {props.skills[c.skill] ?? c.skill}{c.ms >= 1000 ? ` · ${seconds(c.ms)}` : ""}</span></span>
              </summary>
              {c.error ? <p class="wizard-error">Didn't finish: {c.error}</p> : null}
              <h5 class="bench-label">What it was asked</h5>
              <pre class="bench-text">{c.prompt}</pre>
              <h5 class="bench-label">What it answered</h5>
              <pre class="bench-text">{c.output}</pre>
              <h5 class="bench-label">Checks</h5>
              <ul class="bench-checks">
                {c.checks.map((k) => <li key={k.label} class={k.ok ? "is-ok" : "is-bad"}><span aria-hidden="true">{k.ok ? "✓" : "✕"}</span> {k.label}<span class="sr-only">{k.ok ? ": passed" : ": not passed"}</span></li>)}
              </ul>
            </details>
          </li>
        );
      })}
    </ul>
  );
}

/**
 * Settings → AI → On-phone specialists: the skills benchmark's results. Which model does each team job, every model's
 * scores, and every answer it gave, so you can check the marking yourself.
 */
export function SkillsResults(props: { stamp: number; styleSample?: string; roleChoices?: Record<string, string>; families: Record<string, string>; onSaved: () => void }) {
  const [s, setS] = useState<Summary | null>(null);
  const [error, setError] = useState("");
  const [open, setOpen] = useState<string | null>(null);
  const [sample, setSample] = useState(props.styleSample ?? "");
  const [saved, setSaved] = useState("");
  const [busy, setBusy] = useState(false);
  const [sharedTo, setSharedTo] = useState("");
  const load = () => api<Summary>("skills-bench").then(setS).catch((e: Error) => setError(e.message));
  useEffect(() => void load(), [props.stamp]);
  useEffect(() => setSample(props.styleSample ?? ""), [props.styleSample]);

  async function saveSample() {
    setBusy(true);
    setError("");
    try {
      await api("experts", { method: "PUT", body: { styleSample: sample } });
      setSaved(sample.trim() ? "Saved. The next benchmark checks writing against it." : "Cleared.");
      props.onSaved();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  async function share() {
    setBusy(true);
    setError("");
    setSharedTo("");
    try {
      const r = await api<{ location: string | null; name: string; shared: boolean }>("skills-bench/share", { method: "POST" });
      setSharedTo(r.location ? `Every answer is saved in ${r.location}. ${r.shared ? "Pick where to send the summary, then attach that file too." : "Attach that file wherever you want to send it."}` : `Saved as ${r.name}.`);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  async function clear(m: Model) {
    if (!confirm(`Clear ${m.name}'s benchmark results? It stops being chosen for team jobs until it's benchmarked again.`)) return;
    setBusy(true);
    try {
      setS(await api<Summary>(`skills-bench/${m.id}`, { method: "DELETE" }));
      if (open === m.id) setOpen(null);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  if (!s) return error ? <p role="alert">{error}</p> : null;
  const twins = (m: { name: string }) => s.models.filter((x) => x.name === m.name).length > 1;
  return (
    <div class="bench">
      <h3 class="wizard-title">Skills benchmark results</h3>
      {s.models.length ? (
        <>
          <h4 class="bench-heading">Who does each team job</h4>
          <dl class="bench-roles">
            {Object.entries(s.roleLabels).map(([role, label]) => {
              const top = s.roles[role];
              const mine = props.roleChoices?.[role];
              return (
                <div key={role}>
                  <dt>{label}</dt>
                  <dd>{mine ? <>{props.families[mine] ?? mine} <span class="help">· your choice in Settings</span></>
                    : top ? <>{top.name} <span class="help">· scored {top.score}{twins(top) && top.file ? ` · ${top.file}` : ""}</span></>
                    : <span class="help">No model scored {s.minimum} or more: the usual model does it.</span>}
                    {role === "inspector" && !mine ? <span class="help bench-why">Always a different kind of model from the Builder, so the check is independent.</span> : null}</dd>
                </div>
              );
            })}
          </dl>
          <p class="help">Each job's score adds up the skills it needs, minus up to 30 points for slow answers. These are phone-sized models: the scores show how they do on these tasks, not that they match a cloud assistant.</p>
          <div class="wizard-actions">
            <button class="btn small" disabled={busy} onClick={() => void share()}>Share results</button>
          </div>
          {sharedTo ? <p class="help" role="status">{sharedTo}</p> : null}
          <h4 class="bench-heading">Each model</h4>
          <ul class="bench-models">
            {s.models.map((m) => (
              <li key={m.id}>
                <div class="bench-model-head">
                  <span><strong>{m.name}</strong><span class="help"> · {m.passedChecks} of {m.totalChecks} checks · {day(m.at)}</span>
                    {twins(m) ? <span class="wizard-file">{m.file}</span> : null}</span>
                </div>
                <table class="bench-table">
                  <caption class="sr-only">{m.name} skill scores out of 100</caption>
                  <tbody>
                    {Object.entries(s.skills).map(([key, label]) => (
                      <tr key={key}><th scope="row">{label}</th><td>{m.skills[key]}</td></tr>
                    ))}
                  </tbody>
                </table>
                <p class="help bench-speed">{m.medianMs >= 1000 ? `Typical task: ${seconds(m.medianMs)}${m.penalty ? ` (−${m.penalty} for speed)` : ""} · ` : ""}Jobs: {Object.entries(s.roleLabels).map(([role, label]) => `${label} ${m.roles[role]}`).join(" · ")}</p>
                <div class="wizard-actions">
                  <button class="btn small" aria-expanded={open === m.id} onClick={() => setOpen(open === m.id ? null : m.id)}>{open === m.id ? "Hide answers" : "Read the answers"}</button>
                  <button class="btn small secondary" disabled={busy} onClick={() => void clear(m)}>Clear results</button>
                </div>
                {open === m.id ? <Answers id={m.id} skills={s.skills} /> : null}
              </li>
            ))}
          </ul>
        </>
      ) : <p class="help">No model has taken the skills benchmark yet. Choose Skills benchmark above to run it.</p>}
      <h4 class="bench-heading">Your writing style</h4>
      <label class="bench-sample">
        <span class="help">Paste something you wrote, like a short email. The benchmark checks each model writes like it, including your sign-off.</span>
        <textarea rows={5} maxLength={2000} value={sample} onInput={(e) => { setSample((e.currentTarget as HTMLTextAreaElement).value); setSaved(""); }} />
      </label>
      <button class="btn small" disabled={busy || sample.trim() === (props.styleSample ?? "").trim()} onClick={() => void saveSample()}>Save writing sample</button>
      {saved ? <p class="help" role="status">{saved}</p> : null}
      {error ? <p role="alert">{error}</p> : null}
    </div>
  );
}
