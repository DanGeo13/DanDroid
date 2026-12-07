import { useEffect, useState } from "preact/hooks";
import { api } from "./api.ts";
import { toast } from "./actions.tsx";
import { IconBack } from "./icons.tsx";
import { refreshFlags, useFlag } from "./flags.ts";
import { PullToRefresh, Sheet } from "./mobile.tsx";
import { Editor } from "./routines.tsx";
import type { Bot } from "./types.ts";

/**
 * Automations: everything DanDroid does by itself, in one place.
 *  - Waiting for you: approve, reject, or edit then approve
 *  - Guard rails: consent per kind of action, daily limit, quiet hours, daily AI budget (Settings switch "Automation guard rails")
 *  - Check-ins: what the last one found
 *  - Your automations: routines and workflows with next run and last result; pause / resume
 *  - Suggested: end-of-day review, weekly summary (added only when you tap Add)
 *  - Decision log: why each thing fired, what it proposed, what you answered
 */

type Consent = { kind: string; label: string; canAuto: boolean; value: "auto" | "ask" | "never" };
type Item = { kind: "routine" | "workflow"; id: string; name: string; when: string; enabled: boolean; nextRunAt: string | null; last: { status: string; at: string; note: string } | null; usesAi: boolean };
type Waiting = { id: string; title: string; detail: string; kind: "approve" | "confirm"; options?: string[]; editable?: Record<string, string>; createdAt: string };
type Decision = { id: string; at: string; source: string; name: string; why: string; proposed: string; outcome: string; reason?: string; response?: string };
type Data = {
  guardRails: { on: boolean; dailyActionLimit: number; actionsToday: number; dailyTokenBudget: number; tokensToday: number; quietHours: { start: string; end: string } | null; consent: Consent[] };
  heartbeat: { on: boolean; everyMinutes: number; lastAt: string; lastResult: string; lastSummary: string };
  automations: Item[];
  waiting: Waiting[];
  decisions: Decision[];
  templates: { id: string; title: string; when: string; description: string; added: boolean }[];
};

const k = (n: number) => (n >= 1000 ? `${Math.round(n / 1000).toLocaleString()}k` : String(n));
const fail = (e: unknown) => toast((e as Error).message || "That didn't work");
const when = (iso?: string | null) => (iso ? new Date(iso).toLocaleString([], { weekday: "short", day: "numeric", month: "short", hour: "numeric", minute: "2-digit" }) : "—");
const OUTCOME: Record<string, string> = { ran: "Done automatically", queued: "Routine queued", suggested: "Suggested", "blocked-decision": "Stopped by Decision Intelligence rules", asked: "Asked you", "deferred-quiet": "Held for quiet hours", "blocked-limit": "Stopped: daily limit", "blocked-budget": "Stopped: AI budget", "blocked-consent": "Stopped: you said never" };

function WaitingItem({ w, act }: { w: Waiting; act: (p: Promise<unknown>) => void }) {
  const [editing, setEditing] = useState(false);
  const [vals, setVals] = useState<Record<string, string>>(w.editable ?? {});
  const send = (body: unknown) => act(api(`goals/approvals/${w.id}`, { body }));
  return (
    <div class="card" style={{ marginBottom: "10px" }}>
      <p><strong>{w.title}</strong></p>
      <p class="muted" style={{ whiteSpace: "pre-wrap" }}>{w.detail}</p>
      {editing && w.editable ? (
        <>
          {Object.keys(w.editable).map((k) => (
            <label key={k} style={{ display: "block", marginBottom: "6px" }}>
              <span class="muted">{k}</span>
              {k === "body" ? (
                <textarea rows={5} value={vals[k]} onInput={(e) => setVals({ ...vals, [k]: (e.target as HTMLTextAreaElement).value })} />
              ) : (
                <input value={vals[k]} onInput={(e) => setVals({ ...vals, [k]: (e.target as HTMLInputElement).value })} />
              )}
            </label>
          ))}
          <div style={{ display: "flex", gap: "6px" }}>
            <button class="btn small" onClick={() => send({ approve: true, edits: vals })}>Approve with changes</button>
            <button class="btn secondary small" onClick={() => setEditing(false)}>Cancel</button>
          </div>
        </>
      ) : w.kind === "approve" ? (
        <div style={{ display: "flex", gap: "6px", flexWrap: "wrap" }}>
          <button class="btn small" onClick={() => send({ approve: true })}>Approve</button>
          <button class="btn secondary small" onClick={() => send({ approve: false })}>Reject</button>
          {w.editable ? <button class="btn secondary small" onClick={() => setEditing(true)}>Edit</button> : null}
        </div>
      ) : (
        <div style={{ display: "flex", gap: "6px" }}>
          {(w.options ?? []).map((o) => <button key={o} class="btn small secondary" onClick={() => send({ answer: o })}>{o}</button>)}
        </div>
      )}
    </div>
  );
}

export function Automations({ onBack, openRoutines }: { onBack: () => void; openRoutines?: () => void }) {
  const [d, setD] = useState<Data | null>(null);
  const [limits, setLimits] = useState<{ limit: string; budget: string; every: string } | null>(null);
  const load = () =>
    void api<Data>("automations")
      .then((x) => {
        setD(x);
        setLimits((l) => l ?? { limit: String(x.guardRails.dailyActionLimit), budget: String(x.guardRails.dailyTokenBudget), every: String(x.heartbeat.everyMinutes) });
      })
      .catch(() => {});
  const gestures = useFlag("ui.pant");
  const crud = useFlag("ui.nebula");
  const [bots, setBots] = useState<Bot[]>([]);
  const [routines, setRoutines] = useState<any[]>([]);
  const [sched, setSched] = useState<{ at: string; kind: string; id: string; name: string }[]>([]);
  const [sheet, setSheet] = useState<{ routine?: any } | null>(null);
  const loadMore = () => {
    void api<{ bots: Bot[] }>("state").then((x) => setBots(x.bots)).catch(() => {});
    void api<any[]>("routines").then(setRoutines).catch(() => {});
    void api<typeof sched>("automations/schedule?days=7").then(setSched).catch(() => {});
  };
  const reload = () => {
    load();
    if (crud) loadMore();
  };
  useEffect(reload, [crud]);
  const act = (p: Promise<unknown>, ok?: string) => void p.then(() => (ok && toast(ok), reload())).catch(fail);
  const remove = (i: Item) => confirm(`Delete “${i.name}”? This can't be undone.`) && act(api(i.kind === "routine" ? `routines/${i.id}` : `goals/${i.id}`, { method: "DELETE" }), "Deleted");
  const days = [...new Set(sched.map((x) => new Date(x.at).toDateString()))];
  const flag = (name: string, on: boolean) => act(api("features", { method: "PUT", body: { name, on } }).then(() => refreshFlags()), on ? "Switched on" : "Switched off");
  const setConsent = (kind: string, value: string) => act(api("automations/policy", { method: "PUT", body: { consent: { [kind]: value } } }), "Saved");
  const pause = (i: Item) =>
    act(i.kind === "routine" ? api(`routines/${i.id}/${i.enabled ? "pause" : "resume"}`, { method: "POST" }) : api(`goals/${i.id}`, { method: "PUT", body: { enabled: !i.enabled } }), i.enabled ? "Paused" : "Resumed");

  return (
    <>
      <div class="topbar">
        <button class="icon-btn" onClick={onBack} aria-label="Back"><IconBack /></button>
        <h1><span>Automations<span class="sub">What DanDroid does by itself</span></span></h1>
        {crud ? <button class="btn secondary small" onClick={reload}>Refresh</button> : null}
      </div>
      <div class="page plan-page">
        <PullToRefresh enabled={gestures} onRefresh={reload}>
        {!d || !limits ? <p class="muted" role="status">Loading…</p> : (
          <>
            {d.waiting.length ? (
              <section class="section">
                <h2>Waiting for you ({d.waiting.length})</h2>
                {d.waiting.map((w) => <WaitingItem key={w.id} w={w} act={act} />)}
              </section>
            ) : null}

            <section class="section">
              <h2>Your automations ({d.automations.length})</h2>
              {crud ? <button class="btn small" style={{ marginBottom: "8px" }} onClick={() => setSheet({})}>+ New routine</button> : openRoutines ? <button class="btn small" style={{ marginBottom: "8px" }} onClick={openRoutines}>+ New routine</button> : null}
              {d.automations.length ? d.automations.map((i) => (
                <div class={crud ? "payday-line auto-line" : "payday-line"} key={`${i.kind}:${i.id}`}>
                  <div>
                    <strong>{i.name}</strong>
                    <small>{i.kind === "routine" ? "Routine" : "Workflow"} · {i.when}{i.usesAi ? " · uses AI" : " · no AI"}</small>
                    <small>Next: {i.enabled ? when(i.nextRunAt) : "paused"} · Last: {i.last ? `${i.last.status} ${when(i.last.at)}` : "never ran"}</small>
                    {i.last?.note ? <small class="muted">{i.last.note}</small> : null}
                  </div>
                  <div class="auto-actions">
                    <button class="btn secondary small" onClick={() => pause(i)}>{i.enabled ? "Pause" : "Resume"}</button>
                    {crud && i.kind === "routine" ? <button class="btn secondary small" onClick={() => setSheet({ routine: routines.find((r) => r.id === i.id) })} disabled={!routines.some((r) => r.id === i.id)}>Edit</button> : null}
                    {crud ? <button class="btn secondary small" onClick={() => remove(i)}>Delete</button> : null}
                  </div>
                </div>
              )) : <p class="muted">None yet. Make one on the Goals screen, ask a bot for a routine, or add a suggestion below.</p>}
              <p class="help">{crud ? "Workflows are changed on the Goals screen (Change)." : "To change one: routines in Settings → Routines & alerts; workflows on the Goals screen (Change)."}</p>
            </section>

            <section class="section">
              <h2>Guard rails</h2>
              <label class="toggle" style={{ alignItems: "flex-start" }}>
                <span>Use guard rails for everything automatic<br /><span class="help">Consent per action, a daily limit, quiet hours and a daily AI budget, with every decision logged. Also switches on webhook and new-file triggers.</span></span>
                <input type="checkbox" checked={d.guardRails.on} onChange={() => flag("proactive.codo", !d.guardRails.on)} />
              </label>
              {d.guardRails.on ? (
                <>
                  <div class="kv"><span>Automatic actions today</span><strong>{d.guardRails.actionsToday} of {d.guardRails.dailyActionLimit}</strong></div>
                  <div class="kv"><span>AI tokens used by automations today</span><strong>{k(d.guardRails.tokensToday)} of {k(d.guardRails.dailyTokenBudget)}</strong></div>
                  <div class="kv"><span>Quiet hours</span><strong>{d.guardRails.quietHours ? `${d.guardRails.quietHours.start}–${d.guardRails.quietHours.end}` : "off (Settings → Routines & alerts)"}</strong></div>
                  <div style={{ display: "flex", gap: "8px", flexWrap: "wrap", alignItems: "end" }}>
                    <label>Daily limit<input type="number" min={1} max={500} value={limits.limit} onInput={(e) => setLimits({ ...limits, limit: (e.target as HTMLInputElement).value })} /></label>
                    <label>Daily AI budget (tokens)<input type="number" min={1000} step={1000} value={limits.budget} onInput={(e) => setLimits({ ...limits, budget: (e.target as HTMLInputElement).value })} /></label>
                    <button class="btn small" onClick={() => act(api("automations/policy", { method: "PUT", body: { dailyActionLimit: Number(limits.limit), dailyTokenBudget: Number(limits.budget) } }), "Saved")}>Save</button>
                  </div>
                  <h3 style={{ marginTop: "12px" }}>What may happen without asking</h3>
                  {d.guardRails.consent.map((c) => (
                    <div class="kv" key={c.kind} style={{ alignItems: "center" }}>
                      <span style={{ flex: "1 1 auto", minWidth: 0 }}>{c.label}</span>
                      <select style={{ flex: "0 0 9.5em", width: "9.5em" }} value={c.value} onChange={(e) => setConsent(c.kind, (e.target as HTMLSelectElement).value)} aria-label={c.label}>
                        {c.canAuto ? <option value="auto">Just do it</option> : null}
                        <option value="ask">Ask me first</option>
                        <option value="never">Never</option>
                      </select>
                    </div>
                  ))}
                  <p class="help">Sending, adding to your calendar, signing in and buying always ask (or never happen).</p>
                </>
              ) : <p class="help">Off: automations behave exactly as before.</p>}
            </section>

            <section class="section">
              <h2>Check-ins</h2>
              <label class="toggle" style={{ alignItems: "flex-start" }}>
                <span>Check in every {d.heartbeat.everyMinutes} minutes<br /><span class="help">No AI is used: new unread mail, events in the next hour, automations that failed, things waiting on you for over a day. One summary, only when something's new. Follows quiet hours and the daily limit.</span></span>
                <input type="checkbox" checked={d.heartbeat.on} onChange={() => flag("proactive.heartbeats", !d.heartbeat.on)} />
              </label>
              {d.heartbeat.on ? (
                <>
                  <div style={{ display: "flex", gap: "8px", alignItems: "end" }}>
                    <label>Every (minutes)<input type="number" min={5} max={240} value={limits.every} onInput={(e) => setLimits({ ...limits, every: (e.target as HTMLInputElement).value })} /></label>
                    <button class="btn small secondary" onClick={() => act(api("automations/policy", { method: "PUT", body: { heartbeatMinutes: Number(limits.every) } }), "Saved")}>Save</button>
                    <button class="btn small secondary" onClick={() => act(api("automations/heartbeat", { method: "POST" }), "Checked")}>Check now</button>
                  </div>
                  <p class="muted">Last: {when(d.heartbeat.lastAt)} · {d.heartbeat.lastResult || "not yet"}</p>
                  {d.heartbeat.lastSummary ? <pre style={{ whiteSpace: "pre-wrap", fontSize: "13px" }}>{d.heartbeat.lastSummary}</pre> : null}
                </>
              ) : null}
            </section>

            {crud ? (
              <section class="section">
                <h2>Schedule: next 7 days</h2>
                {sched.length ? days.map((day) => (
                  <div key={day} style={{ marginBottom: "8px" }}>
                    <h3 style={{ margin: ".4rem 0 .2rem" }}>{new Date(day).toLocaleDateString([], { weekday: "long", day: "numeric", month: "short" })}</h3>
                    {sched.filter((x) => new Date(x.at).toDateString() === day).map((x) => (
                      <div class="kv" key={`${x.id}:${x.at}`}><span>{new Date(x.at).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}</span><strong>{x.name}</strong></div>
                    ))}
                  </div>
                )) : <p class="muted">Nothing scheduled in the next 7 days. Routines that run "upon alert" aren't shown here.</p>}
              </section>
            ) : null}

            <section class="section">
              <h2>Suggested</h2>
              {d.templates.map((t) => (
                <div class="payday-line" key={t.id}>
                  <div><strong>{t.title}</strong><small>{t.when} · {t.description}</small></div>
                  {t.added ? <span class="pill">Added</span> : <button class="btn small" onClick={() => act(api(`automations/templates/${t.id}`, { method: "POST" }), "Added")}>Add</button>}
                </div>
              ))}
            </section>

            <section class="section">
              <h2>Decision log</h2>
              {d.decisions.length ? d.decisions.slice(0, 40).map((x) => (
                <div key={x.id} style={{ borderBottom: "1px solid var(--line, #8883)", padding: "6px 0" }}>
                  <div><strong>{x.name}</strong> <small class="muted">{when(x.at)}</small></div>
                  <small>Why: {x.why}</small><br />
                  <small>Proposed: {x.proposed}</small><br />
                  <small>{OUTCOME[x.outcome] ?? x.outcome}{x.reason ? ` · ${x.reason}` : ""}{x.response ? ` · You: ${x.response}` : ""}</small>
                </div>
              )) : <p class="muted">Nothing yet. Every automatic decision is recorded here while guard rails or check-ins are on.</p>}
              <p class="help"><a href="api/memory-export.md" target="_blank" rel="noopener">Download MEMORY.md</a> (what DanDroid remembers, as one Markdown file)</p>
            </section>
          </>
        )}
        </PullToRefresh>
      </div>
      {sheet ? (
        <Sheet title={sheet.routine ? `Change “${sheet.routine.title}”` : "New routine"} gestures={gestures} onClose={() => setSheet(null)}>
          {bots.length ? <Editor bots={bots} routine={sheet.routine} onDone={() => (setSheet(null), reload())} /> : <p class="muted">Loading…</p>}
        </Sheet>
      ) : null}
    </>
  );
}
