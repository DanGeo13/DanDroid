import { useEffect, useState } from "preact/hooks";
import { api } from "./api.ts";
import { toast } from "./actions.tsx";
import { IconBack } from "./icons.tsx";

/**
 * Goals: say what you want done -> DanDroid writes it once as a workflow -> you approve the plain-words
 * preview -> it runs by itself with no AI. Activity: every action taken, and what DanDroid remembers (Forget).
 * Approvals show as cards on every screen (the approval tray), and are listed here too.
 */

type Preview = { trigger: string; steps: string[]; sentence: string; permissions: string[] };
type Draft = { id: string; goal: string; json: any; errors: string[]; preview: Preview | null; proposedTools: { name: string; purpose: string }[]; baseVersion?: number; diff?: { added: string[]; removed: string[]; changed: string[]; triggerChanged: boolean }; cached: boolean };
type Wf = { id: string; name: string; enabled: boolean; activeVersion: number; preview: Preview | null; lastRun: { status: string; summary?: string; at: string } | null };
type Waiting = { id: string; title: string; detail: string; kind: "approve" | "confirm"; options?: string[] };
type Goals = { workflows: Wf[]; drafts: Draft[]; proposedTools: { id: string; name: string; purpose: string; fromGoal: string; status: string }[]; waiting: Waiting[]; ai: { calls: number; cacheHits: number } };

function Header({ title, sub, onBack, right }: { title: string; sub: string; onBack: () => void; right?: preact.ComponentChildren }) {
  return (
    <div class="topbar">
      <button class="icon-btn" onClick={onBack} aria-label="Back">
        <IconBack />
      </button>
      <h1>
        <span>
          {title}
          <span class="sub">{sub}</span>
        </span>
      </h1>
      {right}
    </div>
  );
}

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
        <button class="btn" disabled={!!d.errors.length || !d.json} onClick={() => void api(`goals/drafts/${d.id}/approve`, { method: "POST" }).then(() => (toast("Approved: it runs by itself now"), reload())).catch(fail)}>Approve</button>
        <button class="btn secondary" onClick={() => void api(`goals/drafts/${d.id}`, { method: "DELETE" }).then(reload).catch(fail)}>Discard</button>
      </div>
    </div>
  );
}

export function Goals({ onBack, openActivity, openAutomations }: { onBack: () => void; openActivity: () => void; openAutomations?: () => void }) {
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
      <Header title="Goals" sub="Written once, then run by themselves" onBack={onBack} right={<span style={{ display: "flex", gap: "6px" }}>{openAutomations ? <button class="btn secondary small" onClick={openAutomations}>Automations</button> : null}<button class="btn secondary small" onClick={openActivity}>Activity</button></span>} />
      <div class="page plan-page">
        <section class="section">
          <h2>New goal</h2>
          <textarea rows={3} value={goal} maxLength={500} onInput={(e) => setGoal((e.target as HTMLTextAreaElement).value)} placeholder="e.g. When I get a flight email, build a trip checklist" aria-label="Goal" />
          <button class="btn" disabled={busy || goal.trim().length < 5} onClick={() => void create()}>{busy ? "Writing it…" : "Create workflow"}</button>
          <p class="muted">DanDroid's AI writes the workflow once. After you approve it, it runs with no AI.</p>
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
                    <button class="btn small" onClick={() => act(api(`goals/${w.id}/run`, { method: "POST" }))}>Run now</button>
                    <button class="btn secondary small" onClick={() => act(api(`goals/${w.id}`, { method: "PUT", body: { enabled: !w.enabled } }))}>{w.enabled ? "Pause" : "Resume"}</button>
                    <button class="btn secondary small" onClick={() => setChanging({ id: w.id, text: "" })}>Change</button>
                    <button class="btn secondary small" onClick={() => confirm(`Delete ${w.name}?`) && act(api(`goals/${w.id}`, { method: "DELETE" }))}>Delete</button>
                  </div>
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
      </div>
    </>
  );
}

type Activity = { audit: { id: string; time: string; goalId: string; step: string; tool: string; input: string; output: string; approvedBy: string }[]; facts: { id: string; category: string; text: string }[]; summaries: { id: string; text: string }[] };

export function ActivityLog({ onBack }: { onBack: () => void }) {
  const [data, setData] = useState<Activity | null>(null);
  const load = () => void api<Activity>("activity").then(setData).catch(() => {});
  useEffect(load, []);
  const forget = (itemId: string) => void api(`memory/${itemId}`, { method: "DELETE" }).then(load).catch(fail);
  const when = (t: string) => new Date(t).toLocaleString();
  return (
    <>
      <Header title="Activity" sub="Everything workflows did, and what DanDroid remembers" onBack={onBack} />
      <div class="page plan-page">
        {!data ? <p class="muted" role="status">Loading…</p> : (
          <>
            <section class="section">
              <h2>Actions</h2>
              {!data.audit.length ? <p class="muted">Nothing yet.</p> : null}
              {data.audit.map((a) => (
                <div class="payday-line" key={a.id}>
                  <div>
                    <strong>{a.goalId} · {a.step} · {a.tool}</strong>
                    <small>{when(a.time)} · {a.approvedBy === "person" ? "approved by you" : a.approvedBy === "auto" ? "automatic" : a.approvedBy}</small>
                    <small>{a.output}</small>
                  </div>
                </div>
              ))}
            </section>
            <section class="section">
              <h2>Remembered facts</h2>
              {!data.facts.length ? <p class="muted">None. Tell Maus a fact ("Sam is vegetarian") and it remembers it.</p> : null}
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
