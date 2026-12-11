import { useEffect, useState } from "preact/hooks";
import { api } from "./api.ts";

type RoleRecord = { runs: number; ok: number; firstTry: number; failedChecks: number; ms: number };
type RoleInfo = { role: string; label: string; duty: string; family?: string; defaultModel: string; records: Record<string, RoleRecord> };
type Node = { id: string; role: string; title: string; status: string; attempts: number; family?: string; device?: string; note?: string };
type Task = {
  id: string; objective: string; pattern: string; status: string; createdAt: string; nodes: Node[];
  corrections: number; hypotheses: string[]; outcome?: string;
};

const PATTERN: Record<string, string> = {
  direct: "One specialist", sequential: "Plan, do, check, write up", parallel: "Two independent analyses, compared", adversarial: "Proposal and critic",
};
const STATUS: Record<string, string> = {
  running: "Working", paused: "Paused", done: "Done", failed: "Didn't finish", cancelled: "Cancelled", interrupted: "Interrupted by a restart",
};
const STEP: Record<string, string> = { waiting: "Waiting", running: "Working", done: "Done", failed: "Failed", skipped: "Skipped" };
const pct = (r?: RoleRecord) => (r && r.runs ? `${Math.round((r.ok / r.runs) * 100)}% accepted of ${r.runs}` : "No runs yet");

/** Settings → AI → On-phone specialists: the expert roles and the team's saved tasks, on this phone. */
export function TeamPanel(props: {
  families: Record<string, string>;
  roles?: Record<string, string>;
  keepWarmSeconds?: number;
  busy: boolean;
  save: (change: { roles?: Record<string, string>; keepWarmSeconds?: number }) => void;
}) {
  const [roles, setRoles] = useState<RoleInfo[]>([]);
  const [tasks, setTasks] = useState<Task[]>([]);
  const [error, setError] = useState("");
  const load = () => Promise.all([api<RoleInfo[]>("team-roles"), api<Task[]>("team-tasks")])
    .then(([r, t]) => { setRoles(r); setTasks(t); })
    .catch((e: Error) => setError(e.message));
  useEffect(() => {
    void load();
    const live = setInterval(() => void load(), 5000);
    return () => clearInterval(live);
  }, []);
  async function control(id: string, action: "pause" | "resume" | "cancel") {
    setError("");
    try {
      await api(`team-tasks/${id}/${action}`, { body: {} });
      await load();
    } catch (e) {
      setError((e as Error).message);
    }
  }
  const name = (family?: string) => (family ? props.families[family] ?? family : "Plain code");
  return (
    <>
      <details class="row-detail"><summary>Expert roles</summary>
        <p class="help">Each request goes to the fewest experts that can do it well. A role moves to another model only when its measured results are clearly better, or when you choose one here.</p>
        {roles.map((r) => (
          <div class="team-role" key={r.role}>
            <p><strong>{r.label}.</strong> {r.duty}</p>
            {r.role === "dispatcher" ? <p class="help">Plain code: instant, free and the same every time.</p> : (
              <label class="field">Model
                <select disabled={props.busy} value={props.roles?.[r.role] ?? ""}
                  onChange={(e) => props.save({ roles: { ...props.roles, [r.role]: (e.currentTarget as HTMLSelectElement).value } })}>
                  <option value="">Automatic ({r.defaultModel})</option>
                  {Object.entries(props.families).map(([key, label]) => <option value={key} key={key}>{label}</option>)}
                </select>
                {Object.keys(r.records).length
                  ? <span class="help">{Object.entries(r.records).map(([family, rec]) => `${name(family)}: ${pct(rec)}`).join(" · ")}</span>
                  : <span class="help">No measured runs yet.</span>}
              </label>
            )}
          </div>
        ))}
        <label class="field">Keep a specialist loaded after its work
          <select disabled={props.busy} value={String(props.keepWarmSeconds ?? 45)}
            onChange={(e) => props.save({ keepWarmSeconds: Number((e.currentTarget as HTMLSelectElement).value) })}>
            <option value="0">No, unload straight away</option>
            <option value="45">45 seconds (fewer reloads in a team)</option>
            <option value="120">2 minutes</option>
          </select>
          <span class="help">The ordinary on-phone AI and decisions model always get the memory first.</span>
        </label>
      </details>
      <details class="row-detail"><summary>Team tasks{tasks.some((t) => t.status === "running") ? " · working now" : ""}</summary>
        {error ? <p role="alert">{error}</p> : null}
        {!tasks.length ? <p class="help">No team tasks yet. Bigger requests (plans, money questions, double-checks) appear here with each step.</p> : null}
        <ul class="team-tasks">
          {tasks.slice(0, 8).map((t) => (
            <li key={t.id}>
              <p><strong>{t.objective.length > 90 ? `${t.objective.slice(0, 89)}…` : t.objective}</strong></p>
              <p class="help">{PATTERN[t.pattern] ?? t.pattern} · {STATUS[t.status] ?? t.status}{t.corrections ? ` · ${t.corrections} correction${t.corrections === 1 ? "" : "s"}` : ""} · {new Date(t.createdAt).toLocaleString([], { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" })}</p>
              <ol class="levels">
                {t.nodes.map((n) => (
                  <li key={n.id}>{n.title} · {STEP[n.status] ?? n.status}{n.family ? ` · ${name(n.family)}` : ""}{n.device ? ` on ${n.device.toLowerCase()}` : ""}{n.note ? ` · ${n.note}` : ""}</li>
                ))}
              </ol>
              {t.hypotheses.length ? <p class="help">Unchecked assumptions: {t.hypotheses.slice(0, 3).join("; ")}</p> : null}
              <div class="team-actions">
                {t.status === "running" ? <button class="btn secondary" onClick={() => control(t.id, "pause")}>Pause</button> : null}
                {t.status === "paused" || t.status === "interrupted" ? <button class="btn secondary" onClick={() => control(t.id, "resume")}>Resume</button> : null}
                {["running", "paused", "interrupted"].includes(t.status) ? <button class="btn secondary" onClick={() => control(t.id, "cancel")}>Cancel</button> : null}
              </div>
            </li>
          ))}
        </ul>
      </details>
    </>
  );
}
