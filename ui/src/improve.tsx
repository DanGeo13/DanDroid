import { useEffect, useState } from "preact/hooks";
import { api } from "./api.ts";
import { IconBack } from "./icons.tsx";

/** Improver's suggestions: cards to approve, postpone or dismiss, plus settings and history. */
const toast = (m: string) => {
  const el = document.createElement("div");
  el.className = "toast";
  el.textContent = m;
  document.body.appendChild(el);
  setTimeout(() => el.remove(), 3500);
};

const AREA: Record<string, string> = { routine: "🔁 Routine", skill: "🧩 Skill", code: "💻 Code", other: "⚙️ Other" };
const STATUS: Record<string, [string, string]> = {
  building: ["Building in the cloud…", "warn"],
  applied: ["Applied", "ok"],
  applying: ["Working on it…", "warn"],
  failed: ["Didn't work", "bad"],
  declined: ["Dismissed", ""],
  expired: ["Expired", ""],
};
const FIELD: Record<string, string> = { timeoutMinutes: "Time limit (minutes)", prompt: "Instructions", schedule: "Schedule", enabled: "Switched on", title: "Name" };
const show = (v: unknown) => (typeof v === "string" ? v : JSON.stringify(v, null, 1));
const when = (iso?: string | null) => (iso ? new Date(iso).toLocaleString([], { weekday: "short", hour: "numeric", minute: "2-digit" }) : "—");

function Change({ p }: { p: any }) {
  if (p.routinePatch)
    return (
      <details>
        <summary class="muted">Exact change to “{p.routinePatch.routineTitle}”</summary>
        {Object.keys(p.routinePatch.after).map((k) => (
          <div>
            <b>{FIELD[k] ?? k}</b>
            <pre>− {show(p.routinePatch.before[k])}</pre>
            <pre>+ {show(p.routinePatch.after[k])}</pre>
          </div>
        ))}
      </details>
    );
  if (p.skill)
    return (
      <details>
        <summary class="muted">{p.skill.before ? "New version" : "New skill"}: {p.skill.name}</summary>
        <pre>{p.skill.after}</pre>
      </details>
    );
  return null;
}

/** Link from an Improvements card to its Jobs entry and its attempts. */
function JobLink({ p, openJobs }: { p: any; openJobs: (key: string) => void }) {
  if (!p.job) return null;
  return (
    <p class="help">
      <a href="#" onClick={(e) => (e.preventDefault(), openJobs(p.job.key))}>
        See in Jobs
      </a>{" "}
      · {p.job.attempts} {p.job.attempts === 1 ? "attempt" : "attempts"}
    </p>
  );
}

const STATUS_TEXT = (st: string) => STATUS[st]?.[0] ?? (st === "shown" ? "Waiting for you" : st === "waiting" ? "Coming up" : st);
const day = (iso?: string) => (iso ? new Date(iso).toLocaleDateString([], { day: "numeric", month: "short" }) : "");

/** The Completed label: shown beside the card's unchanged status. */
function CompletedLabel({ p }: { p: any }) {
  if (!p.completion) return null;
  return (
    <span class="pill ok" title={p.completion.note}>
      Completed {day(p.completion.completedAt)}
    </span>
  );
}

/** Mark complete / Reopen: changes only the Completed marker, never the status or anything else. */
function CompletionControls({ p, onDone }: { p: any; onDone: () => void }) {
  const [asking, setAsking] = useState(false);
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const send = async (what: "complete" | "reopen") => {
    setBusy(true);
    try {
      await api(`improve/${p.id}/${what}`, { body: { note: note.trim(), expectStatus: p.status } });
      toast(what === "complete" ? "Marked complete" : "Reopened");
      setAsking(false);
      setNote("");
    } catch (e) {
      toast(`⚠️ ${(e as Error).message}`);
    }
    setBusy(false);
    onDone();
  };
  if (p.completion)
    return (
      <div class="completion">
        <p class="help">
          <b>Completed</b> {day(p.completion.completedAt)} by {p.completion.completedBy === "person" ? "you" : "Improver"}: {p.completion.note}
        </p>
        <button class="btn secondary small" disabled={busy} onClick={() => confirm(`Reopen "${p.title}"?\n\nOnly the Completed marker is removed. Its status (${STATUS_TEXT(p.status)}) and history stay as they are.`) && void send("reopen")}>
          Reopen
        </button>
      </div>
    );
  if (!asking)
    return (
      <div class="completion">
        <button class="btn secondary small" onClick={() => setAsking(true)}>
          Mark complete
        </button>
      </div>
    );
  return (
    <div class="completion">
      <p class="help">
        Mark complete: <b>{p.title}</b> ({p.id}). Status stays <b>{STATUS_TEXT(p.status)}</b>; only a Completed marker is added.
      </p>
      <textarea rows={2} value={note} maxLength={500} onInput={(e) => setNote((e.target as HTMLTextAreaElement).value)} placeholder="Short note: how you checked it works" aria-label="Completion note" />
      <div class="inline">
        <button class="btn small" disabled={busy || !note.trim()} onClick={() => void send("complete")}>
          Confirm complete
        </button>
        <button class="btn secondary small" disabled={busy} onClick={() => (setAsking(false), setNote(""))}>
          Cancel
        </button>
      </div>
    </div>
  );
}

function SuggestionCard({ p, onDone, openJobs }: { p: any; onDone: () => void; openJobs: (key: string) => void }) {
  const [busy, setBusy] = useState(false);
  const act = async (what: "approve" | "snooze" | "dismiss") => {
    setBusy(true);
    try {
      const r = await api(`improve/${p.id}/${what}`, { method: "POST" });
      toast(what === "approve" ? (r.status === "applied" ? `✅ ${r.result}` : r.status === "building" ? "Building in the cloud — you'll get a notification" : r.status === "applying" ? "Approved — Improver is working on it" : `⚠️ ${r.result}`) : what === "snooze" ? "Moved to tomorrow" : "Dismissed");
    } catch (e) {
      toast(`⚠️ ${(e as Error).message}`);
    }
    setBusy(false);
    onDone();
  };
  return (
    <div class="card improve-card" id={`imp-${p.id}`}>
      <div class="inline" style={{ gap: ".4rem", flexWrap: "wrap" }}>
        <span class="pill">{AREA[p.area] ?? p.area}</span>
        <span class={`pill ${p.risk === "low" ? "ok" : p.risk === "high" ? "bad" : "warn"}`}>{p.risk} risk</span>
        <CompletedLabel p={p} />
      </div>
      <h3>{p.title}</h3>
      <p>
        <b>Problem:</b> {p.problem}
      </p>
      <p>
        <b>Change:</b> {p.change}
      </p>
      {p.evidence ? <p class="muted" style={{ fontSize: ".8rem" }}>Evidence: {p.evidence}</p> : null}
      <Change p={p} />
      <JobLink p={p} openJobs={openJobs} />
      {p.area === "code" && p.build?.prUrl ? (
        <p class="help">
          Built in the cloud and every test passed. <a href={p.build.prUrl} target="_blank" rel="noopener">See the changes</a>. Approve installs it; DanDroid restarts with it in a few minutes, and you can roll back below.
        </p>
      ) : p.area === "code" ? (
        <p class="help">Approving builds it in the cloud (Claude Code makes the change and runs every test), then asks you to install it.</p>
      ) : p.area === "other" ? (
        <p class="help">Approving hands this to Improver. Anything it needs to do that's risky still asks you first.</p>
      ) : null}
      <div class="actions">
        <button class="btn" disabled={busy} onClick={() => act("approve")}>
          {p.area === "code" && p.build?.prUrl ? "Install" : "Approve"}
        </button>
        <button class="btn secondary" disabled={busy} onClick={() => act("snooze")}>
          Not now
        </button>
        <button class="btn secondary" disabled={busy} onClick={() => act("dismiss")}>
          Dismiss
        </button>
      </div>
      <CompletionControls p={p} onDone={onDone} />
    </div>
  );
}

/** Adds a key to GitHub from a file on the phone (encrypted on the phone first). */
function FileSecret({ name, onDone }: { name: string; onDone: () => void }) {
  const pick = async (e: Event) => {
    const f = (e.target as HTMLInputElement).files?.[0];
    (e.target as HTMLInputElement).value = "";
    if (!f) return;
    try {
      await api("improve/cloud/secret", { body: { name, value: await f.text() } });
      toast("Saved to GitHub ✓");
    } catch (err) {
      toast(`⚠️ ${(err as Error).message}`);
    }
    onDone();
  };
  return (
    <label class="btn secondary small" style={{ display: "inline-block" }}>
      Add from file
      {/* Any file can be picked (the key may have been saved as .pem, .txt or with no extension); the contents are checked after. */}
      <input type="file" hidden onChange={pick} />
    </label>
  );
}

/** Cloud builds set-up: a checklist and "Connect with Claude" (all from the phone). */
function CloudSetup() {
  const [d, setD] = useState<any | null>(null);
  const [code, setCode] = useState("");
  const [apiKey, setApiKey] = useState("");
  const load = () => api("improve/cloud").then(setD).catch((e) => setD({ error: (e as Error).message }));
  useEffect(() => {
    void load();
  }, []);
  const busy = d?.connect?.stage === "signing-in" || d?.connect?.stage === "saving";
  const codexBusy = d?.codex?.stage === "signing-in" || d?.codex?.stage === "saving";
  useEffect(() => {
    if (!busy && !codexBusy) return;
    const t = setInterval(load, 2000);
    return () => clearInterval(t);
  }, [busy, codexBusy]);
  if (!d) return <p class="muted">Checking cloud build set-up…</p>;
  if (d.error) return <p class="help">⚠️ {d.error}</p>;
  const c = d.checklist;
  const has = (n: string) => c.secrets?.[n];
  const Row = ({ ok, children }: { ok: boolean | null | undefined; children: any }) => (
    <div style={{ padding: ".25rem 0" }}>
      {ok ? "✅" : ok === false ? "⬜" : "❔"} {children}
    </div>
  );
  const act = async (path: string, body: object = {}) => {
    try {
      setD({ ...d, connect: await api(path, { body }) });
    } catch (e) {
      toast(`⚠️ ${(e as Error).message}`);
    }
    setTimeout(load, 800);
  };
  return (
    <div class="section">
      <h2>Cloud builds set-up</h2>
      <p class="help">What program changes built in the cloud need, in your GitHub repository {c.repo}. Keys are stored as GitHub secrets — they can't be read back, only replaced.</p>
      <Row ok={c.githubToken}>GitHub token on this phone</Row>
      {c.problem ? <p class="help">⚠️ {c.problem}</p> : null}
      <Row ok={has("CLAUDE_CODE_OAUTH_TOKEN")}>
        Claude key for cloud builds{" "}
        {!busy ? (
          <button class="btn small" disabled={!c.githubToken} onClick={() => act("improve/cloud/connect")}>
            {has("CLAUDE_CODE_OAUTH_TOKEN") ? "Reconnect" : "Connect with Claude"}
          </button>
        ) : null}
      </Row>
      {d.connect?.stage !== "idle" && d.connect?.message ? <p class="help">{d.connect.message}</p> : null}
      {d.connect?.loginUrl && busy ? (
        <p class="help">
          <a href={d.connect.loginUrl} target="_blank" rel="noopener">
            Open Claude's sign-in page
          </a>
        </p>
      ) : null}
      {d.connect?.needsCode ? (
        <div class="inline">
          <input value={code} onInput={(e) => setCode((e.target as HTMLInputElement).value)} placeholder="Paste the code from Claude's page" />
          <button class="btn small" disabled={!code.trim()} onClick={() => (act("improve/cloud/code", { code }), setCode(""))}>
            Send
          </button>
        </div>
      ) : null}
      {busy ? (
        <button class="btn secondary small" onClick={() => act("improve/cloud/cancel")}>
          Cancel
        </button>
      ) : null}
      <Row ok={has("MAUSDROID_UPDATE_KEY_PEM")}>Update signing key (lets GitHub publish updates)</Row>
      {has("MAUSDROID_UPDATE_KEY_PEM") === false ? (
        <p class="help">
          Pick the file <b>update-signing-key.pem</b>: <FileSecret name="MAUSDROID_UPDATE_KEY_PEM" onDone={load} />
        </p>
      ) : null}
      <Row ok={has("CODEX_AUTH_JSON") || has("OPENAI_API_KEY")}>
        Codex key (only if you choose GitHub + Codex){" "}
        {d.codex?.stage !== "signing-in" && d.codex?.stage !== "saving" ? (
          <button class="btn small" disabled={!c.githubToken} onClick={() => act("improve/cloud/codex/connect")}>
            {has("CODEX_AUTH_JSON") ? "Reconnect ChatGPT" : "Connect with ChatGPT"}
          </button>
        ) : null}
      </Row>
      {d.codex?.stage && d.codex.stage !== "idle" && d.codex.message ? <p class="help">{d.codex.message}</p> : null}
      {d.codex?.loginUrl && d.codex.stage === "signing-in" ? (
        <p class="help">
          <a href={d.codex.loginUrl} target="_blank" rel="noopener">
            Open the ChatGPT sign-in page
          </a>{" "}
          <button class="btn secondary small" onClick={() => act("improve/cloud/codex/cancel")}>
            Cancel
          </button>
        </p>
      ) : null}
      <details class="help">
        <summary>Or use an OpenAI API key (doesn't expire like a ChatGPT login; billed by OpenAI per use)</summary>
        <div class="inline" style={{ marginTop: ".4rem" }}>
          <input type="password" value={apiKey} onInput={(e) => setApiKey((e.target as HTMLInputElement).value)} placeholder="sk-…" autocomplete="off" />
          <button
            class="btn small"
            disabled={!apiKey.trim()}
            onClick={async () => {
              try {
                await api("improve/cloud/secret", { body: { name: "OPENAI_API_KEY", value: apiKey } });
                toast("Saved to GitHub ✓");
                setApiKey("");
              } catch (e) {
                toast(`⚠️ ${(e as Error).message}`);
              }
              load();
            }}
          >
            Save
          </button>
        </div>
      </details>
      <button class="btn secondary small" onClick={load}>
        Check again
      </button>
    </div>
  );
}

function Settings({ o, onDone }: { o: any; onDone: () => void }) {
  const [s, setS] = useState({ ...o.settings });
  const save = async () => {
    try {
      await api("improve/settings", { method: "PUT", body: s });
      toast("Saved");
      onDone();
    } catch (e) {
      toast(`⚠️ ${(e as Error).message}`);
    }
  };
  return (
    <div class="section">
      <h2>Settings</h2>
      <label class="inline">
        <input type="checkbox" checked={s.enabled} onChange={() => setS({ ...s, enabled: !s.enabled })} /> Nightly check on
      </label>
      <div class="field">
        <label>Check at night (takes 10 minutes at most)</label>
        <input type="time" value={s.nightTime} onInput={(e) => setS({ ...s, nightTime: (e.target as HTMLInputElement).value })} />
      </div>
      <div class="field">
        <label>Show suggestions at</label>
        <input type="time" value={s.showTime} onInput={(e) => setS({ ...s, showTime: (e.target as HTMLInputElement).value })} />
      </div>
      <div class="field">
        <label>Coding platform for program changes</label>
        <select value={s.codingPlatform ?? "github-claude"} onChange={(e) => setS({ ...s, codingPlatform: (e.target as HTMLSelectElement).value })}>
          <option value="github-claude">GitHub + Claude Code (your Claude subscription)</option>
          <option value="github-codex">GitHub + Codex (your ChatGPT subscription or an OpenAI key)</option>
          <option value="off">Off — only keep them as suggestions</option>
        </select>
        <p class="help">Changes are built in the cloud, in the background; you get progress updates and any questions. Each platform needs its key added on GitHub once (see the DanDroid repo: .github/workflows/improver.yml).</p>
      </div>
      <label class="inline">
        <input type="checkbox" checked={s.autoApplySafe !== false} onChange={() => setS({ ...s, autoApplySafe: s.autoApplySafe === false })} /> Apply safe changes automatically
      </label>
      <p class="help">Small, safe fixes (a routine's wording or timing, a skill, the voice, a tested code change) are applied right away and you can Undo them. Anything that could send, post, pay, delete or change accounts, keys, providers or spending still waits for you.</p>
      <label class="inline">
        <input type="checkbox" checked={!s.askBeforeInstall} onChange={() => setS({ ...s, askBeforeInstall: !s.askBeforeInstall })} /> Program changes I ask Improver for install by themselves once every test passes
      </label>
      <p class="help">
        Bot: {o.bot ? `${o.bot.name} (${o.bot.providerId ?? "default AI"}, ${o.bot.model ?? "default model"})` : "none"} — change its AI and model by editing the bot. At most 5 suggestions a night. Nothing changes without your approval.
      </p>
      <button class="btn" onClick={save}>
        Save
      </button>
    </div>
  );
}

/** Read-only GitHub progress for one cloud build (never changes the build). */
function BuildTelemetry({ id, progress }: { id: string; progress?: string }) {
  const [t, setT] = useState<any>(null);
  useEffect(() => {
    let live = true;
    api(`improve/${id}/telemetry`)
      .then((r) => live && setT(r))
      .catch(() => live && setT({ state: "unavailable", message: "Progress unavailable: couldn't reach GitHub" }));
    return () => {
      live = false;
    };
  }, [id, progress]);
  if (!t) return null;
  const line = { fontSize: ".82rem" };
  return (
    <div class="muted" style={line}>
      {t.state !== "ok" ? <div>{t.message}</div> : null}
      {t.runState ? <div>{t.runState}{t.stage ? ` · now: ${t.stage}` : ""}</div> : null}
      {t.steps ? (
        <div>
          {t.steps.text} · {t.steps.percent}% {t.steps.label}
        </div>
      ) : t.state === "ok" && t.progressUnavailable ? (
        <div>{t.progressUnavailable}</div>
      ) : null}
      {t.queueText ? <div>{t.queueText}</div> : null}
      {t.elapsedText ? <div>{t.elapsedText}</div> : null}
      {t.eta ? <div>{t.eta.text}</div> : null}
      {t.eta?.basis ? <div>{t.eta.basis}</div> : null}
      {t.failure ? <div>{t.failure.text}</div> : null}
    </div>
  );
}

/** One cloud build: its progress, and any questions with an answer box. */
function BuildItem({ p, onDone, openJobs }: { p: any; onDone: () => void; openJobs: (key: string) => void }) {
  const [ans, setAns] = useState("");
  const [busy, setBusy] = useState(false);
  const send = async () => {
    setBusy(true);
    try {
      await api(`improve/${p.id}/answer`, { body: { answers: ans } });
      toast("Sent — carrying on");
      setAns("");
    } catch (e) {
      toast(`⚠️ ${(e as Error).message}`);
    }
    setBusy(false);
    onDone();
  };
  return (
    <div id={`imp-${p.id}`} style={{ padding: ".4rem 0", borderBottom: "1px solid var(--panel2)" }}>
      <span class={`pill ${p.build?.questions ? "bad" : "warn"}`}>{p.build?.questions ? "needs your answers" : "building"}</span> <CompletedLabel p={p} /> <b>{p.title}</b>{" "}
      {p.build?.runUrl ? (
        <a href={p.build.runUrl} target="_blank" rel="noopener">
          details
        </a>
      ) : null}
      <div class="muted" style={{ fontSize: ".82rem" }}>
        {p.build?.progress ?? "Starting"} · started {when(p.build?.startedAt)}
        {p.build?.attempt > 1 ? ` · round ${p.build.attempt}` : ""}
      </div>
      <JobLink p={p} openJobs={openJobs} />
      <BuildTelemetry id={p.id} progress={p.build?.progress} />
      {p.build?.questions ? (
        <>
          <pre style={{ whiteSpace: "pre-wrap" }}>{p.build.questions}</pre>
          <textarea rows={3} value={ans} onInput={(e) => setAns((e.target as HTMLTextAreaElement).value)} placeholder="Your answers (or tell Improver in its chat)" />
          <button class="btn small" disabled={busy || !ans.trim()} onClick={send}>
            Send answers
          </button>
        </>
      ) : null}
    </div>
  );
}

const older = (a: string, b: string) => {
  const pa = a.split(".").map(Number);
  const pb = b.split(".").map(Number);
  for (let i = 0; i < 3; i++) if ((pa[i] ?? 0) !== (pb[i] ?? 0)) return (pa[i] ?? 0) < (pb[i] ?? 0);
  return false;
};

/** Program versions on the phone, with roll back. */
export interface EngineVersions {
  running: string;
  canRollBack: boolean;
  versions: { version: string; bad: boolean; running: boolean }[];
}

export function Versions({ v, onDone }: { v?: EngineVersions; onDone: () => void }) {
  if (!v?.versions?.length) return null;
  const back = async (version: string) => {
    const goingBack = older(version, v.running);
    if (!confirm(`${goingBack ? "Roll back" : "Switch"} to version ${version}? DanDroid will restart.`)) return;
    try {
      const r = await api("improve/rollback", { body: { version } });
      toast(`Restarting with version ${r.to}…`);
    } catch (e) {
      toast(`⚠️ ${(e as Error).message}`);
    }
    onDone();
  };
  return (
    <div class="section">
      <h2>Versions on this phone</h2>
      <p class="help">Running {v.running}. Rolling back switches the engine and keeps your bots, chats and settings.</p>
      {v.versions.length === 1 ? <p class="help">There’s no other saved version to switch to yet.</p> : null}
      {v.versions.map((x) => (
        <div class="toggle" key={x.version}>
          <span>
            {x.version} {x.running ? <span class="pill ok">running</span> : null} {x.bad ? <span class="pill">set aside</span> : null}
          </span>
          {x.running ? null : (
            <button class="btn secondary" onClick={() => back(x.version)}>
              {older(x.version, v.running) ? "Roll back" : "Switch"}
            </button>
          )}
        </div>
      ))}
    </div>
  );
}

export function Improve({ onBack, openBot, openJobs, focus }: { onBack: () => void; openBot: (id: string) => void; openJobs: (key?: string) => void; focus?: string }) {
  const [o, setO] = useState<any | null>(null);
  const [mode, setMode] = useState<"view" | "settings">("view");
  const load = () => api("improve").then(setO).catch((e) => toast(`⚠️ ${(e as Error).message}`));
  useEffect(() => {
    void load();
    const t = setInterval(load, 5000);
    return () => clearInterval(t);
  }, []);
  const runNow = async () => {
    try {
      await api("improve/run", { method: "POST" });
      toast("Checking now — suggestions appear at the show time, or tap “Show now”.");
    } catch (e) {
      toast(`⚠️ ${(e as Error).message}`);
    }
  };
  useEffect(() => {
    if (o && focus) document.getElementById(`imp-${focus}`)?.scrollIntoView({ block: "start" });
  }, [!!o, focus]);
  const revealNow = async () => {
    await api("improve/reveal", { method: "POST" }).catch(() => {});
    void load();
  };
  return (
    <>
      <div class="topbar">
        <button class="icon-btn" onClick={mode === "settings" ? () => setMode("view") : onBack} aria-label="Back">
          <IconBack />
        </button>
        <h1>{mode === "settings" ? "Improver settings" : "Improvements"}</h1>
        {mode === "view" ? (
          <button class="btn secondary small" onClick={() => setMode("settings")}>
            Settings
          </button>
        ) : null}
      </div>
      <div class="page">
        {!o ? (
          <p class="muted">Loading…</p>
        ) : mode === "settings" ? (
          <>
            <Settings o={o} onDone={() => (setMode("view"), load())} />
            <CloudSetup />
          </>
        ) : (
          <>
            <p class="help">
              {o.bot ? o.bot.name : "Improver"} checks DanDroid each night at {o.settings.nightTime} and suggests up to 5 fixes, shown here at {o.settings.showTime}. Last check: {o.lastNight ? `${when(o.lastNight.startedAt)} — ${o.lastNight.summary ?? (o.lastNight.finishedAt ? "done" : "incomplete")}` : "not yet"}. Next: {when(o.routine?.nextRunAt)}.
            </p>
            <div class="inline" style={{ gap: ".5rem", flexWrap: "wrap" }}>
              <button class="btn secondary small" onClick={runNow}>
                Check now
              </button>
              {o.waiting ? (
                <button class="btn secondary small" onClick={revealNow}>
                  Show now ({o.waiting} waiting)
                </button>
              ) : null}
              <button class="btn secondary small" onClick={() => openJobs()}>
                Jobs
              </button>
              {o.bot ? (
                <button class="btn secondary small" onClick={() => openBot(o.bot.id)}>
                  Open {o.bot.name}'s chat
                </button>
              ) : null}
            </div>
            {o.shown.length ? o.shown.map((p: any) => <SuggestionCard p={p} onDone={load} openJobs={openJobs} />) : <div class="empty">No suggestions to review right now.</div>}
            {o.building?.length ? (
              <div class="section">
                <h2>Building in the cloud</h2>
                {o.building.map((p: any) => (
                  <BuildItem p={p} onDone={load} openJobs={openJobs} />
                ))}
                <button class="btn secondary small" onClick={async () => (await api("improve/check-builds", { body: {} }).catch(() => {}), load())}>
                  Check now
                </button>
              </div>
            ) : null}
            <Versions v={o.versions} onDone={load} />
            {o.autoApplied?.length ? (
              <div class="section">
                <h2>Applied automatically</h2>
                {o.autoApplied.map((p: any) => (
                  <details class="row-detail" id={`imp-${p.id}`}>
                    <summary>
                      <span class={`pill ${p.auto.undone ? "" : "ok"}`}>{p.auto.undone ? "Undone" : "Applied automatically"}</span> {p.title}
                    </summary>
                    <p class="muted">{p.change}</p>
                    <p>Why it was safe: {p.auto.reason}</p>
                    {p.result ? <pre>{p.result}</pre> : null}
                    {p.auto.undone || p.auto.undoBuildId || !["routine", "skill", "voice", "code"].includes(p.area) ? null : (
                      <button class="btn secondary small" onClick={async () => confirm(p.area === "code" ? `Ask Improver to undo "${p.title}"? It starts a new cloud build that reverts the change.` : `Undo "${p.title}"? Only this change is put back.`) && (await api(`improve/${p.id}/undo`, { body: {} }).catch((e: any) => alert(e.message ?? String(e))), load())}>
                        {p.area === "code" ? "Ask Improver to undo" : "Undo"}
                      </button>
                    )}
                    <JobLink p={p} openJobs={openJobs} />
                  </details>
                ))}
              </div>
            ) : null}
            {o.history.length ? (
              <div class="section">
                <h2>Earlier</h2>
                {o.history.map((p: any) => (
                  <details class="row-detail" id={`imp-${p.id}`}>
                    <summary>
                      <span class={`pill ${STATUS[p.status]?.[1] ?? ""}`}>{STATUS[p.status]?.[0] ?? p.status}</span> <CompletedLabel p={p} /> {p.title}
                    </summary>
                    <p class="muted">{p.change}</p>
                    {p.result ? <pre>{p.result}</pre> : null}
                    <JobLink p={p} openJobs={openJobs} />
                    {p.museWatch && !p.museWatch.undone ? (
                      <button class="btn secondary small" onClick={async () => confirm(`Undo "${p.title}"? Only the routine it made is removed.`) && (await api(`muse-watch/${p.id}/undo`, { body: {} }).catch((e: any) => alert(e.message ?? String(e))), load())}>
                        Undo
                      </button>
                    ) : null}
                    <CompletionControls p={p} onDone={load} />
                  </details>
                ))}
              </div>
            ) : null}
          </>
        )}
      </div>
    </>
  );
}
