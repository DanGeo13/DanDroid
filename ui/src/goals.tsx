import { useEffect, useState } from "preact/hooks";
import { api } from "./api.ts";
import { toast } from "./actions.tsx";
import { IconBack } from "./icons.tsx";
import { MyGoals } from "./my-goals.tsx";
import { ScreenHeader } from "./nav/header.tsx";

/**
 * Goals: your own goals first (my-goals.tsx, kept by talking to your main bot), then automations:
 * say what you want done -> DanDroid writes it once as a workflow -> you approve the plain-words
 * preview -> it runs by itself with no AI. Activity: every action taken, and what DanDroid remembers (Forget).
 * Approvals show as cards on every screen (the approval tray), and are listed here too.
 */

type Preview = { trigger: string; steps: string[]; sentence: string; permissions: string[] };
type Draft = { id: string; goal: string; json: any; errors: string[]; preview: Preview | null; proposedTools: { name: string; purpose: string }[]; baseVersion?: number; diff?: { added: string[]; removed: string[]; changed: string[]; triggerChanged: boolean }; cached: boolean };
type Supervision = { completed: number; suspended: boolean; reviewRun?: string; latest?: { provider: "claude" | "chatgpt"; status: "passed" | "needs-attention" } };
type Wf = { supervision?: Supervision | null; id: string; name: string; enabled: boolean; activeVersion: number; preview: Preview | null; lastRun: { status: string; summary?: string; at: string } | null };
type Waiting = { id: string; title: string; detail: string; kind: "approve" | "confirm"; options?: string[] };
type Goals = { workflows: Wf[]; drafts: Draft[]; proposedTools: { id: string; name: string; purpose: string; fromGoal: string; status: string }[]; waiting: Waiting[]; ai: { calls: number; cacheHits: number } };

const Header = ScreenHeader;

const fail = (e: unknown) => toast((e as Error).message || "That didn't work");

function DraftCard({ d, reload }: { d: Draft; reload: () => void }) {
  const [showJson, setShowJson] = useState(false);
  return (
    <div class="card" style={{ marginBottom: "12px" }}>
      <p>
        <strong>{d.json?.name ?? "New workflow"}</strong>
        {d.baseVersion ? <small> · change to v{d.baseVersion}</small> : null}
      </p>
      {d.preview ? (
        <>
          <p class="muted">This will:</p>
          <ol>
            <li>{d.preview.trigger}</li>
            {d.preview.steps.map((s, i) => <li key={i}>{s}</li>)}
          </ol>
          {d.preview.permissions.length ? <p class="muted">Permissions: {d.preview.permissions.join(", ")}</p> : null}
        </>
      ) : null}
      {d.diff ? <p class="muted">Changed steps: {[...d.diff.added.map((x) => `+${x}`), ...d.diff.removed.map((x) => `−${x}`), ...d.diff.changed.map((x) => `~${x}`)].join(", ") || "none"}{d.diff.triggerChanged ? " · trigger changed" : ""}</p> : null}
      {d.errors.length ? (
        <div role="alert">
          <p>It didn't pass the checks:</p>
          <ul>{d.errors.slice(0, 6).map((e, i) => <li key={i}>{e}</li>)}</ul>
        </div>
      ) : null}
      {d.proposedTools.length ? <p class="muted">Needs new tools (waiting for your decision below): {d.proposedTools.map((p) => p.name).join(", ")}</p> : null}
      <button class="btn secondary small" onClick={() => setShowJson(!showJson)}>{showJson ? "Hide" : "Show"} workflow JSON</button>
      {showJson ? <pre style={{ whiteSpace: "pre-wrap", fontSize: "12px" }}>{JSON.stringify(d.json, null, 2)}</pre> : null}
      <div style={{ display: "flex", gap: "8px", marginTop: "8px" }}>
        <button class="btn" disabled={!!d.errors.length || !d.json} onClick={() => void api(`goals/drafts/${d.id}/approve`, { method: "POST" }).then(() => (toast("Workflow approved"), reload())).catch(fail)}>Approve</button>
        <button class="btn secondary" onClick={() => void api(`goals/drafts/${d.id}`, { method: "DELETE" }).then(reload).catch(fail)}>Discard</button>
      </div>
    </div>
  );
}

function WorkflowSupervision({ workflow, reload }: { workflow: Wf; reload: () => void }) {
  const [reviewer, setReviewer] = useState<"claude" | "chatgpt">("chatgpt");
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState("");
  const state = workflow.supervision;
  const task = async (operation: "review" | "report-failure" | "investigate", body: object) => {
    setBusy(true);
    setResult("");
    try {
      const reply = await api(`goals/${workflow.id}/${operation}`, { body });
      setResult(reply.summary ?? reply.diagnosis ?? "Workflow suspended. You can now request an independent investigation.");
      reload();
    } catch (e) {
      setResult((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <details class="row-detail">
      <summary>{state?.suspended ? "Workflow suspended" : state ? `${state.completed} of 5 supervised runs reviewed` : "Report a workflow failure"}</summary>
      {state && (state.suspended || state.completed < 5) ? <>
        <p class="help">{state.suspended ? "Automatic runs are paused until a repair is approved and reviewed." : "Run the workflow with supervision and review five successful runs to enable automatic execution."}</p>
        <label class="field">Reviewer
          <select value={reviewer} disabled={busy} onChange={(e) => setReviewer(e.currentTarget.value as "claude" | "chatgpt")}>
            <option value="chatgpt">ChatGPT</option>
          </select>
        </label>
        <p class="help">A review sends tool names, data types and step outcomes to your chosen subscription.</p>
        {state.latest ? <p class="help">{state.latest.provider === "claude" ? "Claude Code" : "ChatGPT"} · Last review {state.latest.status === "passed" ? "passed" : "needs attention"}</p> : null}
        {state.reviewRun && !state.suspended ? <button class="btn" disabled={busy} onClick={() => task("review", { run: state.reviewRun, provider: reviewer })}>
          {busy ? "Reviewing…" : "Review successful run"}
        </button> : null}
        {state.suspended ? <button class="btn" disabled={busy} onClick={() => task("investigate", { provider: reviewer })}>
          {busy ? "Investigating…" : "Investigate and prepare repair"}
        </button> : null}
      </> : null}
      {!state?.suspended ? <button class="btn secondary" disabled={busy} onClick={() => task("report-failure", {})}>Report failure and pause</button> : null}
      {result ? <p class="help" role="status">{result}</p> : null}
    </details>
  );
}

type StandingGoal = { id: string; title: string; why: string; state: "ok" | "attention" | "rule"; detail: string; items?: string[] };
const GOAL_WORD: Record<StandingGoal["state"], string> = { ok: "On track", attention: "Needs attention", rule: "Always kept" };

/** DanDroid's own goals, set up from the start, each checked against what DanDroid records (standing-goals.ts). */
function StandingGoals() {
  const [report, setReport] = useState<{ goals: StandingGoal[]; attention: number } | null>(null);
  const [error, setError] = useState("");
  useEffect(() => void api<{ goals: StandingGoal[]; attention: number }>("standing-goals").then(setReport).catch((e: Error) => setError(e.message)), []);
  if (error) return <section class="section"><h2>DanDroid's goals</h2><p role="alert">{error}</p></section>;
  if (!report) return null;
  return (
    <details class="row-detail">
      <summary>DanDroid's own goals{report.attention ? ` (${report.attention} need${report.attention === 1 ? "s" : ""} attention)` : ""}</summary>
      <p class="muted">What everything DanDroid does is measured against. {report.attention ? `${report.attention} need${report.attention === 1 ? "s" : ""} attention.` : "All on track."}</p>
      <ul class="standing-goals">
        {report.goals.map((g) => (
          <li key={g.id} class={`is-${g.state}`}>
            <details>
              <summary><span class="goal-state">{GOAL_WORD[g.state]}</span><strong>{g.title}</strong></summary>
              <p class="muted">{g.why}</p>
              <p>{g.detail}</p>
              {g.items?.length ? <ul class="goal-items">{g.items.map((x) => <li key={x}>{x}</li>)}</ul> : null}
            </details>
          </li>
        ))}
      </ul>
    </details>
  );
}

export function Goals({ onBack, openActivity, openAutomations, openMain }: { onBack: () => void; openActivity: () => void; openAutomations?: () => void; openMain: () => void }) {
  const [data, setData] = useState<Goals | null>(null);
  const [goal, setGoal] = useState("");
  const [busy, setBusy] = useState(false);
  const [changing, setChanging] = useState<{ id: string; text: string } | null>(null);
  const load = () => void api<Goals>("goals").then(setData).catch(() => {});
  useEffect(load, []);
  const create = async () => {
    setBusy(true);
    try {
      await api("goals/draft", { body: { goal } });
      setGoal("");
      load();
    } catch (e) {
      fail(e);
    } finally {
      setBusy(false);
    }
  };
  const act = (p: Promise<unknown>) => void p.then(load).catch(fail);
  return (
    <>
      <Header title="Goals" onBack={onBack} />
      <div class="page plan-page">
        <MyGoals openMain={openMain} />
        <section class="section">
          <h2>New automation</h2>
          <textarea rows={3} value={goal} maxLength={500} onInput={(e) => setGoal((e.target as HTMLTextAreaElement).value)} placeholder="e.g. When I get a flight email, build a trip checklist" aria-label="What it should do" />
          <button class="btn" disabled={busy || goal.trim().length < 5} onClick={() => void create()}>{busy ? "Writing it…" : "Create workflow"}</button>
          <p class="muted">DanDroid's AI writes the workflow once. DanDroid runs the approved steps using TypeScript.</p>
          <div class="brief-go">{openAutomations ? <button class="btn secondary" onClick={openAutomations}>Automations</button> : null}<button class="btn secondary" onClick={openActivity}>Activity</button></div>
        </section>
        {!data ? <p class="muted" role="status">Loading…</p> : (
          <>
            {data.waiting.length ? (
              <section class="section">
                <h2>Waiting for you</h2>
                {data.waiting.map((w) => (
                  <div class="payday-line" key={w.id}>
                    <div><strong>{w.title}</strong><small>{w.detail}</small></div>
                    {w.kind === "approve" ? (
                      <span style={{ display: "flex", gap: "6px" }}>
                        <button class="btn small" onClick={() => act(api(`goals/approvals/${w.id}`, { body: { approve: true } }))}>Approve</button>
                        <button class="btn secondary small" onClick={() => act(api(`goals/approvals/${w.id}`, { body: { approve: false } }))}>Deny</button>
                      </span>
                    ) : (
                      <span style={{ display: "flex", gap: "6px" }}>
                        {(w.options ?? []).map((o) => <button key={o} class="btn small secondary" onClick={() => act(api(`goals/approvals/${w.id}`, { body: { answer: o } }))}>{o}</button>)}
                      </span>
                    )}
                  </div>
                ))}
              </section>
            ) : null}
            {data.drafts.length ? (
              <section class="section">
                <h2>To approve</h2>
                {data.drafts.map((d) => <DraftCard key={d.id} d={d} reload={load} />)}
              </section>
            ) : null}
            <section class="section">
              <h2>Workflows</h2>
              {!data.workflows.length ? <p class="muted">None yet.</p> : null}
              {data.workflows.map((w) => (
                <div class="card" key={w.id} style={{ marginBottom: "12px" }}>
                  <p><strong>{w.name}</strong> <small>{w.id}@v{w.activeVersion}{w.enabled ? "" : " · paused"}</small></p>
                  {w.preview ? <p class="muted">{w.preview.sentence}</p> : null}
                  {w.lastRun ? <p class="muted">Last run: {w.lastRun.summary ?? w.lastRun.status}</p> : null}
                  <div style={{ display: "flex", gap: "6px", flexWrap: "wrap" }}>
                    <button class="btn small" disabled={w.supervision?.suspended} onClick={() => act(api(`goals/${w.id}/run`, { method: "POST" }))}>{w.supervision && w.supervision.completed < 5 ? "Run with supervision" : "Run now"}</button>
                    <button class="btn secondary small" disabled={w.supervision?.suspended} onClick={() => act(api(`goals/${w.id}`, { method: "PUT", body: { enabled: !w.enabled } }))}>{w.enabled ? "Pause" : "Resume"}</button>
                    <button class="btn secondary small" onClick={() => setChanging({ id: w.id, text: "" })}>Change</button>
                    <button class="btn secondary small" onClick={() => confirm(`Delete ${w.name}?`) && act(api(`goals/${w.id}`, { method: "DELETE" }))}>Delete</button>
                  </div>
                  <WorkflowSupervision workflow={w} reload={load} />
                  {changing?.id === w.id ? (
                    <div style={{ marginTop: "8px" }}>
                      <textarea rows={2} value={changing.text} maxLength={500} onInput={(e) => setChanging({ id: w.id, text: (e.target as HTMLTextAreaElement).value })} placeholder="What should change?" aria-label="Change" />
                      <button class="btn small" disabled={changing.text.trim().length < 3} onClick={() => (act(api(`goals/${w.id}/change`, { body: { change: changing.text } })), setChanging(null))}>Make the change</button>
                    </div>
                  ) : null}
                </div>
              ))}
            </section>
            {data.proposedTools.some((p) => p.status === "pending") ? (
              <section class="section">
                <h2>Proposed tools</h2>
                <p class="muted">A workflow needed something DanDroid can't do yet. Approving asks for it to be built in a future update; nothing is added by itself.</p>
                {data.proposedTools.filter((p) => p.status === "pending").map((p) => (
                  <div class="payday-line" key={p.id}>
                    <div><strong>{p.name}</strong><small>{p.purpose}</small></div>
                    <span style={{ display: "flex", gap: "6px" }}>
                      <button class="btn small" onClick={() => act(api(`goals/tools/${p.id}`, { body: { approve: true } }))}>Approve</button>
                      <button class="btn secondary small" onClick={() => act(api(`goals/tools/${p.id}`, { body: { approve: false } }))}>Reject</button>
                    </span>
                  </div>
                ))}
              </section>
            ) : null}
            <p class="muted">AI use for workflows: {data.ai.calls} writing calls, {data.ai.cacheHits} reused from cache. Runs use none.</p>
          </>
        )}
        <StandingGoals />
      </div>
    </>
  );
}

type Activity = { audit: { id: string; time: string; goalId: string; step: string; tool: string; input: string; output: string; approvedBy: string; prediction?: { expectedState: string; recovery: string }; verification?: string }[]; facts: { id: string; category: string; text: string }[]; summaries: { id: string; text: string }[] };

type LogEntry = { id: string; at: string; who: "you" | "dandroid" | "routine"; by: string; what: string; why: string; tools: string[]; outcome: "done" | "failed" | "stopped" | "waiting" | "skipped"; detail?: string; ms?: number };
type ProcessLog = { entries: LogEntry[]; counts: Record<LogEntry["who"], number>; failures: number };
const WHO: Record<LogEntry["who"], string> = { you: "You asked", dandroid: "On its own", routine: "Routine" };
const RESULT: Record<LogEntry["outcome"], string> = { done: "Done", failed: "Failed", stopped: "Stopped", waiting: "Waiting on you", skipped: "Skipped" };

/** "What I did": one record of everything, newest first — who started it, why, the tools, and how it went. */
function WhatIDid() {
  const [days, setDays] = useState(7);
  const [who, setWho] = useState<"all" | LogEntry["who"]>("all");
  const [log, setLog] = useState<ProcessLog | null>(null);
  const [limit, setLimit] = useState(30);
  const [sharing, setSharing] = useState(false);
  useEffect(() => void api<ProcessLog>(`process-log?days=${days}`).then(setLog).catch(() => setLog({ entries: [], counts: { you: 0, dandroid: 0, routine: 0 }, failures: 0 })), [days]);
  const share = () => {
    setSharing(true);
    api<{ location: string | null; shared: boolean }>("process-log/share", { body: { days } })
      .then((r) => toast(r.location ? `Saved to ${r.location}` : "Saved"))
      .catch(fail)
      .finally(() => setSharing(false));
  };
  const shown = (log?.entries ?? []).filter((e) => who === "all" || e.who === who);
  const time = (t: string) => new Date(t).toLocaleString([], { weekday: "short", hour: "numeric", minute: "2-digit" });
  return (
    <section class="section">
      <div class="log-head">
        <h2>Actions</h2>
        <button class="btn secondary small" onClick={share} disabled={sharing || !log?.entries.length}>
          {sharing ? "Saving…" : "Share"}
        </button>
      </div>
      {log ? (
        <p class="help">
          Last {days} days: you asked {log.counts.you}, on its own {log.counts.dandroid}, routines {log.counts.routine}
          {log.failures ? `, ${log.failures} failed` : ""}.
        </p>
      ) : null}
      <div class="seg log-filter" role="group" aria-label="Show">
        {(["all", "you", "dandroid", "routine"] as const).map((k) => (
          <button class={who === k ? "on" : undefined} aria-pressed={who === k} onClick={() => (setWho(k), setLimit(30))}>
            {k === "all" ? "All" : WHO[k]}
          </button>
        ))}
      </div>
      {!log ? <p class="muted" role="status">Loading…</p> : !shown.length ? <p class="muted">Nothing in the last {days} days.</p> : null}
      {shown.slice(0, limit).map((e) => (
        <div class={`log-line${e.outcome === "failed" ? " failed" : ""}`} key={e.id}>
          <div class="log-top">
            <strong>{e.what}</strong>
            <span class="log-result">{RESULT[e.outcome]}</span>
          </div>
          <small>
            {time(e.at)} · {WHO[e.who]}
            {e.by && e.who !== "you" ? ` · ${e.by}` : ""}
            {e.tools.length ? ` · ${e.tools.join(", ")}` : ""}
          </small>
          {e.why && e.why !== "You asked in chat" ? <small>Why: {e.why}</small> : null}
          {e.detail ? <small>{e.detail}</small> : null}
        </div>
      ))}
      {shown.length > limit ? (
        <button class="list-more" onClick={() => setLimit(limit + 50)}>
          Show more ({shown.length - limit})
        </button>
      ) : log && days < 30 ? (
        <button class="list-more" onClick={() => setDays(30)}>
          Show the last 30 days
        </button>
      ) : null}
    </section>
  );
}

export function ActivityLog({ onBack }: { onBack: () => void }) {
  const [data, setData] = useState<Activity | null>(null);
  const load = () => void api<Activity>("activity").then(setData).catch(() => {});
  useEffect(load, []);
  const forget = (itemId: string) => void api(`memory/${itemId}`, { method: "DELETE" }).then(load).catch(fail);
  const when = (t: string) => new Date(t).toLocaleString();
  return (
    <>
      <Header title="What I did" sub="Who started each thing, and how it went" onBack={onBack} />
      <div class="page plan-page">
        <WhatIDid />
        {!data ? <p class="muted" role="status">Loading…</p> : (
          <>
            <section class="section">
              <h2>Workflow steps</h2>
              {!data.audit.length ? <p class="muted">Nothing yet.</p> : null}
              {data.audit.map((a) => (
                <div class="payday-line" key={a.id}>
                  <div>
                    <strong>{a.goalId} · {a.step} · {a.tool}</strong>
                    <small>{when(a.time)} · {a.approvedBy === "person" ? "approved by you" : a.approvedBy === "auto" ? "automatic" : a.approvedBy}</small>
                    <small>{a.output}</small>
                    {a.prediction ? <small>Expected outcome · {a.prediction.expectedState}</small> : null}
                    {a.verification ? <small>Outcome check · {a.verification}{a.verification === "mismatch" ? ` · ${a.prediction?.recovery ?? ""}` : ""}</small> : null}
                  </div>
                </div>
              ))}
            </section>
            <section class="section">
              <h2>Remembered facts</h2>
              {!data.facts.length ? <p class="muted">None. Tell Main a fact ("Sam is vegetarian") and it remembers it.</p> : null}
              {data.facts.map((f) => (
                <div class="payday-line" key={f.id}>
                  <div><strong>{f.text}</strong><small>{f.category}</small></div>
                  <button class="btn secondary small" onClick={() => forget(f.id)} aria-label={`Forget: ${f.text}`}>Forget</button>
                </div>
              ))}
            </section>
            <section class="section">
              <h2>Summaries</h2>
              {!data.summaries.length ? <p class="muted">None yet.</p> : null}
              {data.summaries.map((s) => (
                <div class="payday-line" key={s.id}>
                  <div><small>{s.text}</small></div>
                  <button class="btn secondary small" onClick={() => forget(s.id)} aria-label="Forget this summary">Forget</button>
                </div>
              ))}
            </section>
          </>
        )}
      </div>
    </>
  );
}
