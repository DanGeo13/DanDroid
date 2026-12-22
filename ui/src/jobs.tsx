import { useEffect, useState } from "preact/hooks";
import { api } from "./api.ts";
import { IconBack } from "./icons.tsx";

/**
 * Jobs: one read-only place to see cloud builds, improvement requests, approved
 * changes and routine runs. (The work list at the top, when switched on, is where you give bots tasks.) Looking never approves, installs, retries or runs
 * anything; the buttons here only open the existing screens, set or clear an
 * "On hold" flag, or mark an installed change as verified.
 */
const toast = (m: string) => {
  const el = document.createElement("div");
  el.className = "toast";
  el.textContent = m;
  document.body.appendChild(el);
  setTimeout(() => el.remove(), 3500);
};

const FILTERS: [string, string][] = [
  ["in_progress", "In progress"],
  ["needs_action", "Needs my action"],
  ["on_hold", "On hold"],
  ["finished", "Finished"],
  ["all", "All"],
];

const at = (iso?: string | null) => (iso ? new Date(iso).toLocaleString([], { weekday: "short", day: "numeric", month: "short", hour: "numeric", minute: "2-digit" }) : "—");

/** "12 min 5 s" from a real start time. */
export function elapsed(startIso: string, nowMs: number): string {
  const s = Math.max(0, Math.floor((nowMs - new Date(startIso).getTime()) / 1000));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  return h ? `${h} h ${m} min` : m ? `${m} min ${s % 60} s` : `${s} s`;
}

const pillClass = (j: any) => (j.group === "in_progress" ? "warn" : j.group === "on_hold" ? "" : j.needsAction ? "bad" : j.group === "finished" ? (j.label.includes("Failed") ? "bad" : "ok") : "");

function Attempts({ j }: { j: any }) {
  if (!j.attempts?.length) return null;
  return (
    <details class="row-detail">
      <summary>
        Attempts ({j.attempts.length}) — each is kept separately
      </summary>
      <ul class="job-attempts">
        {j.attempts.map((a: any) => (
          <li key={a.id}>
            <span class={`pill ${a.status === "succeeded" ? "ok" : a.status === "failed" ? "bad" : a.status === "running" ? "warn" : ""}`}>{a.label}</span> {a.number ? `Attempt ${a.number} · ` : ""}
            <span class="muted">ID {a.id}</span>
            {a.trigger ? <span class="muted"> · {a.trigger}</span> : null}
            {a.onHold ? <span class="pill"> On hold</span> : null}
            <div class="job-meta">
              Started {at(a.startedAt)}
              {a.endedAt ? ` · ended ${at(a.endedAt)}` : ""}
              {a.source === "record" ? " · from the saved build record" : ""}
            </div>
            {a.detail ? <div class="job-meta">{a.detail}</div> : null}
            {a.prUrl ? (
              <a href={a.prUrl} target="_blank" rel="noopener">
                See the changes
              </a>
            ) : null}
          </li>
        ))}
      </ul>
    </details>
  );
}

function JobCard({ j, nowMs, focus, openImprove, onDone }: { j: any; nowMs: number; focus: boolean; openImprove: (id?: string) => void; onDone: () => void }) {
  const [busy, setBusy] = useState(false);
  const [reason, setReason] = useState("");
  const [asking, setAsking] = useState(false);
  const act = async (fn: () => Promise<unknown>, ok: string) => {
    setBusy(true);
    try {
      await fn();
      toast(ok);
    } catch (e) {
      toast(`⚠️ ${(e as Error).message}`);
    }
    setBusy(false);
    setAsking(false);
    onDone();
  };
  const key = encodeURIComponent(j.key);
  const links: string[] = j.improvementId ? [j.improvementId] : j.improvementIds ?? [];
  const canHold = j.kind !== "routine-run" || j.hold;
  return (
    <div class={`card job-card${focus ? " improve-card" : ""}`} id={`job-${j.key}`}>
      <div class="inline" style={{ gap: ".4rem", flexWrap: "wrap" }}>
        <span class="pill">{j.type}</span>
        <span class={`pill ${pillClass(j)}`}>{j.label}</span>
        {j.stale ? <span class="pill warn">Not up to date</span> : null}
      </div>
      <h3>{j.name}</h3>
      <div class="job-meta">
        ID {j.id} · recorded status: {j.recordedStatus}
        {j.stage ? ` · stage: ${j.stage}` : ""}
      </div>
      <div class="job-meta">
        Last update {at(j.lastUpdate)} · last checked {at(j.lastChecked)}
      </div>
      {j.group === "in_progress" && j.startedAt ? (
        <>
          <div class="job-bar" role="progressbar" aria-label="Working, progress unknown" />
          <p>
            Running for <b>{elapsed(j.startedAt, nowMs)}</b> (started {at(j.startedAt)}). {j.progress}. {j.eta}.
          </p>
        </>
      ) : null}
      {j.staleNote ? <p class="job-note">{j.staleNote}</p> : null}
      {j.hold ? (
        <p class="job-note">
          <b>On hold:</b> {j.hold.reason} <span class="muted">(since {at(j.hold.at)})</span>
          <br />
          This flag is only in Jobs. It doesn't pause, change or start anything. Clearing it just removes the flag; it never starts a run.
        </p>
      ) : null}
      {j.outcome ? <p>{j.outcome}</p> : null}
      {j.routine ? (
        <p class="job-meta">
          {j.routine.schedule} · {j.routine.enabled ? "switched on" : "switched off"} · last run {at(j.routine.lastRunAt)} · next run {j.routine.enabled ? at(j.routine.nextRunAt) : "—"}
        </p>
      ) : null}
      {j.questions ? (
        <>
          <p>
            <b>Questions waiting for your answer:</b>
          </p>
          <pre style={{ whiteSpace: "pre-wrap" }}>{j.questions}</pre>
        </>
      ) : null}
      {j.nextAction ? (
        <p>
          <b>Next step for you:</b> {j.nextAction.text}
          {j.nextAction.approvalCheck ? <span class="muted"> (It still asks you to confirm there.)</span> : null}
        </p>
      ) : j.nothingNeeded ? (
        <p class="muted">{j.nothingNeeded}</p>
      ) : null}
      <div class="actions" style={{ flexWrap: "wrap" }}>
        {j.nextAction?.screen === "improve" ? (
          <button class="btn small" onClick={() => openImprove(j.nextAction.improvementId)}>
            {j.questions ? "Go to the answer box" : "Open the card in Improvements"}
          </button>
        ) : null}
        {j.nextAction?.screen === "jobs" ? (
          <button class="btn small" disabled={busy} onClick={() => act(() => api(`jobs/${j.id}/verified`, { method: "POST", body: {} }), "Marked as verified")}>
            Mark verified
          </button>
        ) : null}
        {links.map((id) =>
          j.nextAction?.screen === "improve" && id === j.nextAction.improvementId ? null : (
            <button class="btn secondary small" key={id} onClick={() => openImprove(id)}>
              {j.improvementId ? "Back to its Improvements card" : "Related Improvements card"}
            </button>
          ),
        )}
        {j.hold ? (
          <button class="btn secondary small" disabled={busy} onClick={() => act(() => api(`jobs/${key}/hold`, { method: "DELETE" }), "Hold removed — nothing was started")}>
            Clear hold (starts nothing)
          </button>
        ) : canHold && j.group !== "finished" ? (
          <button class="btn secondary small" disabled={busy} onClick={() => setAsking(!asking)}>
            Put on hold
          </button>
        ) : null}
      </div>
      {asking ? (
        <div style={{ marginTop: ".4rem" }}>
          <input type="text" value={reason} placeholder="Why is it on hold?" onInput={(e) => setReason((e.target as HTMLInputElement).value)} />
          <button class="btn small" disabled={busy || !reason.trim()} onClick={() => act(() => api(`jobs/${key}/hold`, { method: "PUT", body: { reason } }), "Put on hold (only a flag in Jobs)")}>
            Save hold
          </button>
        </div>
      ) : null}
      <Attempts j={j} />
    </div>
  );
}

const TASK_LABEL: Record<string, string> = { queued: "Waiting its turn", running: "Working", done: "Finished", failed: "Couldn't finish", stopped: "Stopped", interrupted: "Interrupted" };

/** The work list: give a bot a task and follow it (engine work-list.ts). Only shown when "Work list" is on. */
function WorkList({ nowMs }: { nowMs: number }) {
  const [w, setW] = useState<any | null>(null);
  const [bots, setBots] = useState<any[]>([]);
  const [botId, setBotId] = useState("");
  const [request, setRequest] = useState("");
  const [busy, setBusy] = useState(false);
  // "now" gives the task once; the others set up a routine that repeats it.
  const [when, setWhen] = useState<"now" | "day" | "weekday" | "week">("now");
  const [time, setTime] = useState("08:00");
  const [day, setDay] = useState(1);
  const load = () => api("work").then(setW).catch(() => {});
  useEffect(() => {
    void load();
    api("state").then((s: any) => {
      const list = (s.bots ?? []).filter((b: any) => !b.hidden);
      setBots(list);
      setBotId((cur) => cur || list[0]?.id || "");
    }).catch(() => {});
    const t = setInterval(load, 3000);
    return () => clearInterval(t);
  }, []);
  if (!w?.on) return null;
  const act = async (path: string, ok: string) => {
    try {
      await api(path, { method: "POST" });
      toast(ok);
    } catch (e) {
      toast(`⚠️ ${(e as Error).message}`);
    }
    void load();
  };
  const assign = async () => {
    setBusy(true);
    if (when !== "now") {
      try {
        const r: any = await api("work/schedule", { method: "POST", body: { botId, request, repeat: { every: when, time, ...(when === "week" ? { day } : {}) } } });
        toast(`Repeats ${r.scheduleText}. It's listed below with your routines; change or pause it in Automations.`);
        setRequest("");
      } catch (e) {
        toast(`⚠️ ${(e as Error).message}`);
      }
      setBusy(false);
      return;
    }
    try {
      // The key stops a double tap from creating the same task twice.
      const r: any = await api("work", { method: "POST", body: { botId, request, key: `${botId}:${request.trim()}:${Math.floor(Date.now() / 10_000)}` } });
      toast(r.duplicate ? "That task is already on the list" : `Given to ${r.task.bot}`);
      if (!r.duplicate) setRequest("");
    } catch (e) {
      toast(`⚠️ ${(e as Error).message}`);
    }
    setBusy(false);
    void load();
  };
  return (
    <div class="section">
      <h2>Ongoing jobs</h2>
      <p class="help">Give one of your bots a job. It works on it in its own chat, with its usual permissions: anything that sends, pays or deletes still asks you first.</p>
      <select value={botId} onChange={(e) => setBotId((e.target as HTMLSelectElement).value)}>
        {bots.map((b) => <option value={b.id}>{b.emoji} {b.name}</option>)}
      </select>
      <textarea rows={3} style={{ width: "100%" }} placeholder="e.g. Compare three phone plans under $50 a month" value={request} onInput={(e) => setRequest((e.target as HTMLTextAreaElement).value)} />
      <div class="inline" style={{ gap: ".4rem", flexWrap: "wrap" }}>
        <label>
          When{" "}
          <select value={when} onChange={(e) => setWhen((e.target as HTMLSelectElement).value as typeof when)}>
            <option value="now">Now, once</option>
            <option value="day">Every day</option>
            <option value="weekday">Every weekday (Mon–Fri)</option>
            <option value="week">Every week</option>
          </select>
        </label>
        {when === "week" ? (
          <select aria-label="Day" value={day} onChange={(e) => setDay(Number((e.target as HTMLSelectElement).value))}>
            {["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"].map((n, i) => <option value={i}>{n}</option>)}
          </select>
        ) : null}
        {when !== "now" ? <input type="time" aria-label="Time" value={time} onInput={(e) => setTime((e.target as HTMLInputElement).value)} /> : null}
      </div>
      <button class="btn primary" disabled={busy || !botId || !request.trim() || (when !== "now" && !time)} onClick={assign}>{busy ? "Saving…" : when === "now" ? "Give this task" : "Set it to repeat"}</button>
      {when !== "now" ? <p class="help">Repeating tasks are routines: each run is listed below with your other routines, keeps the bot's permissions, and can be changed or paused in Automations.</p> : null}
      {(w.tasks ?? []).map((t: any) => (
        <details class="row-detail" key={t.id}>
          <summary>
            <span class={`pill ${t.needsYou ? "bad" : t.status === "running" || t.status === "queued" ? "warn" : t.status === "done" ? "ok" : t.status === "failed" ? "bad" : ""}`}>{t.needsYou ? "Needs you" : TASK_LABEL[t.status] ?? t.status}</span>{" "}
            <b>{t.bot}</b>{t.by ? <span class="help"> (from {t.by})</span> : null}: {t.request.length > 80 ? `${t.request.slice(0, 80)}…` : t.request}
          </summary>
          <p class="job-meta">Given {at(t.createdAt)}{t.startedAt && !t.endedAt ? ` · working for ${elapsed(t.startedAt, nowMs)}` : ""}{t.endedAt ? ` · ended ${at(t.endedAt)}` : ""}</p>
          {t.needsYou ? <p class="help">{t.bot} is waiting for your answer or approval in Approvals or its chat.</p> : null}
          {t.result ? <p style={{ whiteSpace: "pre-wrap" }}>{t.result}</p> : null}
          {t.status === "queued" || t.status === "running" ? (
            <button class="btn small secondary" onClick={() => act(`work/${t.id}/stop`, "Stopped")}>Stop this task</button>
          ) : (
            <button class="btn small secondary" onClick={() => act(`work/${t.id}/again`, "Given again")}>Run again</button>
          )}
        </details>
      ))}
    </div>
  );
}

export function Jobs({ onBack, openImprove, focus }: { onBack: () => void; openImprove: (id?: string) => void; focus?: string }) {
  const [d, setD] = useState<any | null>(null);
  const [err, setErr] = useState("");
  const [filter, setFilter] = useState("all");
  const [nowMs, setNow] = useState(Date.now());
  const load = () =>
    api("jobs")
      .then((x) => (setD(x), setErr("")))
      .catch((e) => setErr((e as Error).message));
  useEffect(() => {
    void load();
    const t = setInterval(load, 5000);
    const c = setInterval(() => setNow(Date.now()), 1000);
    return () => (clearInterval(t), clearInterval(c));
  }, []);
  useEffect(() => {
    if (d && focus) document.getElementById(`job-${focus}`)?.scrollIntoView({ block: "start" });
  }, [!!d, focus]);
  const jobs: any[] = d?.jobs ?? [];
  const shown = jobs.filter((j) => (filter === "all" ? true : filter === "needs_action" ? j.needsAction && j.group !== "on_hold" : j.group === filter));
  const count = (f: string) => (f === "all" ? jobs.length : d?.counts?.[f] ?? 0);
  return (
    <>
      <div class="topbar">
        <button class="icon-btn" onClick={onBack} aria-label="Back">
          <IconBack />
        </button>
        <h1>Ongoing jobs</h1>
      </div>
      <div class="page">
        <WorkList nowMs={nowMs} />
        <p class="help">Every cloud build, improvement request, approved change and routine in one place. This list only shows what's recorded; it never approves, installs, retries or starts anything.</p>
        {err ? <p class="job-note">Couldn't reach DanDroid ({err}). Showing the last information it gave{d ? `, checked ${at(d.checkedAt)}` : ""}. Nothing here means a job finished or stopped.</p> : null}
        <div class="inline" style={{ gap: ".4rem", flexWrap: "wrap" }}>
          {FILTERS.map(([k, label]) => (
            <button key={k} class={`btn small${filter === k ? "" : " secondary"}`} onClick={() => setFilter(k)}>
              {label} ({count(k)})
            </button>
          ))}
        </div>
        {!d ? <p class="muted">Loading…</p> : null}
        {d ? <p class="job-meta">Checked {at(d.checkedAt)}</p> : null}
        {d && !shown.length ? <div class="empty">Nothing here.</div> : null}
        {shown.map((j) => (
          <JobCard key={j.key} j={j} nowMs={nowMs} focus={focus === j.key} openImprove={openImprove} onDone={load} />
        ))}
      </div>
    </>
  );
}
