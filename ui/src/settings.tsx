import { lazyScreen } from "./lazy.tsx";
import { groupFeatures, shown } from "./feature-groups.ts";
import { useEffect, useRef, useState } from "preact/hooks";
import qrcode from "qrcode-generator";
import { api } from "./api.ts";
import type { Bot, Provider } from "./types.ts";
import { IconBack, IconRing, IconSpark } from "./icons.tsx";
import { Routines } from "./routines.tsx";
import { Versions } from "./improve.tsx";
import { Calendars } from "./calendars.tsx";
import { AddEndpoint, ModelPicker } from "./models.tsx";
import { CallSettings } from "./call.tsx";
import { LayeredMemory } from "./memory-layers.tsx";
import { refreshFlags } from "./flags.ts";
import { loadAppearance, saveAppearance, TEXT_SIZES, type Appearance } from "./appearance.ts";

export const toast = (msg: string) => {
  const el = document.createElement("div");
  el.className = "toast";
  el.textContent = msg;
  document.body.appendChild(el);
  setTimeout(() => el.remove(), 3500);
};

const run = (fn: () => Promise<unknown>, ok?: string) => async () => {
  try {
    await fn();
    if (ok) toast(ok);
  } catch (e) {
    toast(`⚠️ ${(e as Error).message}`);
  }
};

const val = (e: Event) => (e.target as HTMLInputElement).value;

function useLoad<T>(path: string, deps: unknown[] = []): [T | null, () => void, string | null] {
  const [data, setData] = useState<T | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const load = () => api<T>(path).then((d) => (setData(d), setErr(null))).catch((e) => setErr(e.message));
  useEffect(() => void load(), deps);
  return [data, load, err];
}

const ExpertSettings = lazyScreen(() => import("./expert-settings.tsx").then((m) => m.ExpertSettings));

// ---------------- AI ----------------
/** Phone model first (off by default): the on-phone model answers first; the bot's own AI takes over when needed. */
function PhoneFirst() {
  const [st, reload] = useLoad<any>("local-first");
  if (!st) return null;
  const save = (body: object) => run(async () => (await api("local-first", { method: "PUT", body }), reload()))();
  return (
    <>
      <label class="toggle" style={{ alignItems: "flex-start" }}>
        <span>
          Phone model first
          <br />
          <span class="help">While the on-phone model is running it answers first. Your bot's usual AI takes over for big jobs (coding, research, long writing), attachments, automations, anything that needs your apps or the web, when the phone model isn't sure, or when you say "that's wrong" or "ask ChatGPT".</span>
        </span>
        <input type="checkbox" checked={st.on} onChange={() => save({ on: !st.on })} />
      </label>
      <label class="toggle" style={{ alignItems: "flex-start" }}>
        <span>
          Also in voice calls
          <br />
          <span class="help">The phone model can take a while to start talking. Off: calls use your bot's usual AI.</span>
        </span>
        <input type="checkbox" checked={st.calls} disabled={!st.on} onChange={() => save({ calls: !st.calls })} />
      </label>
      {st.on && st.phoneModel ? <div class="ov-list"><span>Today</span><strong>{st.today.onPhone} on the phone · {st.today.passedOn} passed on</strong></div> : null}
      {st.on && st.recent?.[0] ? <p class="help">Last: {st.recent[0].local && !st.recent[0].escalated ? "answered on the phone" : `passed on — ${st.recent[0].escalated ?? st.recent[0].reason}`}.</p> : null}
    </>
  );
}

/** Local AI only (engine policy.ts): everyday help never goes to an online AI. Coding work on DanDroid still can. */
function LocalOnly() {
  const [st, reload] = useLoad<any>("policy");
  if (!st) return null;
  const save = (localOnly: boolean) => run(async () => (await api("policy", { method: "PUT", body: { localOnly } }), reload()))();
  const u = st.usage ?? {};
  const online = (u["remote-ai"] ?? 0) as number;
  const local = ((u["local-model"] ?? 0) + (u.typescript ?? 0) + (u.native ?? 0)) as number;
  const coding = ((u["codex-dev"] ?? 0) + (u["claude-dev"] ?? 0) + (u["codex-review"] ?? 0) + (u["claude-review"] ?? 0)) as number;
  return (
    <>
      <label class="toggle" style={{ alignItems: "flex-start" }}>
        <span>
          Local AI only
          <br />
          <span class="help">Everyday help (chats, automations, drafts) uses only the on-phone AI and DanDroid's own code. Nothing goes to ChatGPT or another online AI, and nothing quietly falls back to one. Internet lookups (weather, web, your calendar) still work. Building and checking DanDroid's own code can still use ChatGPT.</span>
        </span>
        <input type="checkbox" checked={st.localOnly} onChange={() => save(!st.localOnly)} />
      </label>
      {st.localOnly && !st.localAvailable ? <p class="help warn-text">The on-phone AI isn't set up, so bots can't answer yet. Set it up under On-phone AI below, or switch this off.</p> : null}
      <div class="ov-list"><span>Last 7 days</span><strong>{local} on the phone · {online} online AI · {coding} coding{u.blocked ? ` · ${u.blocked} stopped` : ""}</strong></div>
    </>
  );
}

/** One conversation across AIs and bots (engine shared-context.ts). */
function SharedContext() {
  const [st, reload] = useLoad<any>("shared-context");
  if (!st) return null;
  return (
    <label class="toggle" style={{ alignItems: "flex-start" }}>
      <span>
        Bots know your other chats
        <br />
        <span class="help">Each bot sees your recent chats with your other bots and can look up older ones, so you never have to repeat yourself. Within one chat, every AI (the phone model, ChatGPT or any other) always gets the whole conversation, whichever one answered before.</span>
      </span>
      <input type="checkbox" checked={st.acrossBots} onChange={() => run(async () => (await api("shared-context", { method: "PUT", body: { acrossBots: !st.acrossBots } }), reload()))()} />
    </label>
  );
}

/** The on-phone AI model: pick, download (Wi-Fi), start / stop. When running it's the "On this phone" provider. */
function OnPhoneModel({ reloadSettings }: { reloadSettings: () => void }) {
  const [st, reload] = useLoad<any>("local-model");
  const [link, setLink] = useState("");
  useEffect(() => {
    const t = setInterval(reload, 2000);
    // The phone's file picker answers here with the chosen file (a content:// link).
    (window as any).mausdroidModelPicked = (uri: string | null, error: string | null) => {
      if (error) return alert(error);
      if (uri) run(async () => (await api("local-model/import", { method: "POST", body: { uri } }), reload()), "Copying the model into DanDroid")();
    };
    return () => {
      clearInterval(t);
      delete (window as any).mausdroidModelPicked;
    };
  }, []);
  if (!st) return null;
  const gb = (b?: number) => (b ? `${(b / 1e9).toFixed(1)} GB` : "?");
  const ramGb = st.ramTotal ? st.ramTotal / 1e9 : 0;
  const have = new Set((st.models ?? []).map((m: any) => m.name));
  const post = (path: string, body: object = {}, ok?: string) => run(async () => (await api(`local-model/${path}`, { method: "POST", body }), reload(), reloadSettings()), ok)();
  const label = { off: "Off", loading: "Loading the model…", ready: "Running", stopped: "Stopped", unavailable: "Not available" }[st.state as string] ?? st.state;
  return (
    <div class="section">
      <h2>On-phone AI model</h2>
      <p class="help">A free, private model that runs on this phone, even offline. Nothing you ask leaves the phone. It's slower and less clever than ChatGPT, and uses a few GB of memory while it runs. Download on Wi-Fi.</p>
      <PhoneFirst />
      <LocalOnly />
      {!st.available ? (
        <p class="muted">{st.error ?? "Update the DanDroid app to get the on-phone model."}</p>
      ) : (
        <>
          <div class="ov-list"><span>Status</span><strong>{label}{st.model ? ` · ${st.model.replace(/\.gguf$/, "")}` : ""}</strong></div>
          <div class="ov-list"><span>Phone memory / free storage</span><strong>{gb(st.ramTotal)} / {gb(st.storageFree)}</strong></div>
          {st.error ? <p class="help" style={{ color: "var(--danger, #c33)" }}>{st.error}</p> : null}
          {st.download ? (
            <div class="ov-list">
              <span>Getting {st.download.name}</span>
              <strong>{st.download.total > 0 ? `${Math.floor((100 * st.download.done) / st.download.total)}%` : gb(st.download.done)} <button class="btn" onClick={() => post("cancel")}>Cancel</button></strong>
            </div>
          ) : st.downloadError ? <p class="help">Last download failed: {st.downloadError}</p> : null}
          {st.state === "ready" || st.state === "loading" ? <button class="btn" onClick={() => post("stop", {}, "Stopped")}>Stop the model</button> : null}
          {(st.catalog ?? []).map((c: any) => {
            const downloaded = have.has(c.file);
            const running = st.model === c.file && st.state !== "off";
            return (
              <div class="row-detail" style={{ padding: ".4rem 0", borderTop: "1px solid var(--line, #8883)" }}>
                <div><b>{c.label}</b> <span class="muted">~{(c.sizeMb / 1000).toFixed(1)} GB{ramGb && ramGb < c.minRamGb ? ` · needs ${c.minRamGb} GB memory` : ""}</span></div>
                <div class="help">{c.note}</div>
                {running ? <span class="muted">In use</span> : downloaded ? (
                  <>
                    <button class="btn primary" onClick={() => post("start", { name: c.file }, "Starting — about a minute")}>Use this model</button>{" "}
                    <button class="btn" onClick={() => confirm(`Delete ${c.file}?`) && post("delete", { name: c.file })}>Delete</button>
                  </>
                ) : (
                  <button class="btn" disabled={Boolean(st.download)} onClick={() => post("download", { id: c.id }, "Downloading on the phone")}>Download</button>
                )}
              </div>
            );
          })}
          {(st.models ?? []).filter((m: any) => !(st.catalog ?? []).some((c: any) => c.file === m.name)).map((m: any) => (
            <div class="ov-list">
              <span>{m.name} ({gb(m.size)})</span>
              <strong>
                {st.model === m.name && st.state !== "off" ? "In use" : /^decision-/i.test(m.name) ? <span class="muted">For Decision Intelligence</span> : <button class="btn" onClick={() => post("start", { name: m.name }, "Starting")}>Use</button>}{" "}
                <button class="btn" onClick={() => confirm(`Delete ${m.name}?`) && post("delete", { name: m.name })}>Delete</button>
              </strong>
            </div>
          ))}
          <div class="row-detail" style={{ padding: ".4rem 0", borderTop: "1px solid var(--line, #8883)" }}>
            <div><b>A model file already on this phone</b></div>
            <div class="help">Downloaded it on a computer? Copy the .gguf file to the phone (e.g. into Downloads by USB), then pick it here. DanDroid copies it into its own storage, so it needs that much free space; you can delete the original afterwards. A file with the same name as one above shows up as that model.</div>
            {(window as any).MausDroidShell?.pickModelFile ? (
              <button class="btn" disabled={Boolean(st.download)} onClick={() => (window as any).MausDroidShell.pickModelFile()}>Load a model file from this phone</button>
            ) : (
              <span class="muted">Update the DanDroid app to load files from the phone.</span>
            )}
          </div>
          <details class="row-detail">
            <summary>Another model (Hugging Face or GitHub link)</summary>
            <p class="help">Paste a link to a .gguf file, e.g. https://huggingface.co/owner/name/blob/main/model-Q4_K_M.gguf. Q4 files of 4B parameters or less suit most phones.</p>
            <input value={link} onInput={(e) => setLink((e.target as HTMLInputElement).value)} placeholder="https://huggingface.co/…/model.gguf" style={{ width: "100%" }} />
            <button class="btn" disabled={!link.trim() || Boolean(st.download)} onClick={() => (post("download", { url: link.trim() }, "Downloading on the phone"), setLink(""))}>Download</button>
          </details>
        </>
      )}
    </div>
  );
}

/** Decision Intelligence: Decision-4B, a small on-phone model that only chooses between fixed options (Stage B: model, status, test). */
const DECISION_TYPES: [string, string, string][] = [
  ["notification", "Interrupt or not?", "App: Messages. From: Mum. Text: Call me when you can, it's about Dad's appointment tomorrow."],
  ["email-kind", "What kind of email?", "From: Origin Energy. Subject: Your electricity bill is ready. Amount due $284.60 by 18 December."],
  ["needs-reply", "Needs a reply?", "Email from a parent: Could we organise a time to discuss Liam's progress this week?"],
  ["commitment", "A commitment?", "Dan said: I'll send Mark the rubric tomorrow morning."],
  ["memory", "Worth remembering?", "Dan said: I'm allergic to penicillin."],
  ["prep", "Needs preparation?", "Calendar: Year 11 Chemistry practical (titration) tomorrow 9:00, Lab 3."],
  ["travel-alert", "Travel alert?", "Trip: Home to school, leave by 7:40. TomTom now: +25 min delay on M4 (crash)."],
  ["unusual-transaction", "Unusual payment?", "Card payment $1,249.00 at JB Hi-Fi online, 2:14am. Usual spend there: none."],
  ["escalate", "Phone model or bigger AI?", "Request: Write a full unit plan for Year 9 ecology, 8 weeks, with assessments."],
  ["priority", "How urgent?", "Task: Submit Year 11 report comments. Due: tomorrow 9am. Not started."],
];
const WHY: Record<string, string> = {
  disabled: "Decision Intelligence is off",
  "no-model": "no Decision model ready",
  "voice-busy": "waited for a call",
  testing: "waited for the model tests",
  "not-enough-memory": "not enough free memory",
  "too-hot": "the phone was hot",
  "low-battery": "battery low",
  timeout: "took too long",
  error: "the model runner had a problem",
  "invalid-output": "the answer wasn't one of the options",
  unsure: "readings disagreed",
  "stale-context": "the facts were too old",
};

function DecisionIntelligence() {
  const [st, reload] = useLoad<any>("decision");
  const [folder, reloadFolder] = useLoad<any>("local-model/folder");
  const [lm, reloadLm] = useLoad<any>("local-model");
  const [type, setType] = useState(DECISION_TYPES[0][0]);
  const [text, setText] = useState(DECISION_TYPES[0][2]);
  const [bg, setBg] = useState(false);
  const [result, setResult] = useState<any>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    const t = setInterval(() => (reload(), reloadLm()), 3000);
    // Android's folder picker answers here with the chosen folder (a content:// tree link).
    (window as any).mausdroidFolderPicked = (uri: string | null, error: string | null) => {
      if (error) return alert(error);
      if (uri) run(async () => (await api("local-model/folder", { method: "PUT", body: { tree: uri } }), reloadFolder(), window.dispatchEvent(new Event("dandroid-model-folder"))), "Folder chosen")();
    };
    return () => {
      clearInterval(t);
      delete (window as any).mausdroidFolderPicked;
    };
  }, []);
  if (!st) return null;
  const p = st.prefs;
  const gb = (b?: number | null) => (b ? `${(b / 1e9).toFixed(1)} GB` : "?");
  const save = (body: object, ok?: string) => run(async () => (await api("decision", { method: "PUT", body }), reload()), ok)();
  const have = new Set((st.models ?? []).map((m: any) => m.name));
  const runner = st.runner?.state ?? "off";
  const runnerLabel = { off: "Not loaded (loads when needed)", loading: "Loading…", ready: "Loaded", stopped: "Stopped" }[runner as string] ?? runner;
  const seg = (key: string, options: [unknown, string][]) => (
    <div class="seg">
      {options.map(([v, label]) => (
        <button class={p[key] === v ? "on" : ""} onClick={() => save({ [key]: v })}>{label}</button>
      ))}
    </div>
  );
  const toggle = (key: string, label: string, help: string) => (
    <label class="toggle" style={{ alignItems: "flex-start" }}>
      <span>{label}<br /><span class="help">{help}</span></span>
      <input type="checkbox" checked={Boolean(p[key])} onChange={() => save({ [key]: !p[key] })} />
    </label>
  );
  const test = async () => {
    setBusy(true);
    setResult(null);
    try {
      setResult(await api("decision/test", { method: "POST", body: { type, state: text, background: bg } }));
    } catch (e) {
      toast(`⚠️ ${(e as Error).message}`);
    }
    setBusy(false);
    reload();
  };
  return (
    <div class="section" id="decision-intelligence">
      <h2>Decision Intelligence</h2>
      <p class="help">A small on-phone model (Decision-4B) that only chooses between options DanDroid gives it: interrupt you or not, what kind of email this is, is this worth remembering. It never writes replies or does anything by itself. Free and offline. Money, dates and permissions are always worked out by plain code, not by the model.</p>
      <div class="field">
        <label>Mode</label>
        {seg("mode", [["disabled", "Disabled"], ["advisory", "Advisory"], ["assisted", "Assisted"], ["proactive", "Proactive"]])}
        <p class="help">{({
          disabled: "DanDroid skips Decision Intelligence at check-ins.",
          advisory: "Check-ins can suggest routines.",
          assisted: "Check-ins can start Decision routines you allow, subject to your approval settings.",
          proactive: "Check-ins can also start allowed Context routines when their minimum age is met.",
        } as Record<string, string>)[p.mode]}{" "}Set up triggers in Routines and turn on Check-ins in Automations.</p>
      </div>
      {st.needsAppUpdate ? <p class="muted">Update the DanDroid app to run a Decision model.</p> : null}
      {!st.available && !st.needsAppUpdate ? <p class="muted">Needs the DanDroid app on the phone.</p> : null}
      {st.available ? (
        <>
          <div class="field">
            <label>Decision model</label>
            {(st.models ?? []).length ? (
              <select value={p.model ?? ""} onChange={(e) => save({ model: val(e) }, "Saved")}>
                <option value="">Choose…</option>
                {st.models.map((m: any) => <option value={m.name}>{m.name} ({gb(m.size)})</option>)}
              </select>
            ) : <p class="help">No model files in DanDroid yet.</p>}
            <p class="help">Use decision-4b-Q4_K_M.gguf (2.7 GB). It needs to be copied into DanDroid once: from your AIModels folder below, or with "Load a model file from this phone" above.</p>
          </div>
          <div class="row-detail" style={{ padding: ".4rem 0", borderTop: "1px solid var(--line, #8883)" }}>
            <div><b>AIModels folder</b></div>
            {folder?.needsAppUpdate ? <span class="muted">Update the DanDroid app to read the folder.</span> : folder?.granted ? (
              <>
                <div class="help">{folder.folder ? `Reading ${folder.folder}` : "Folder chosen"}. Read only: DanDroid can't change or delete anything there.</div>
                {folder.error ? <p class="help">{folder.error}</p> : null}
                {(folder.files ?? []).length === 0 ? <p class="help">No .gguf files in that folder.</p> : null}
                {(folder.files ?? []).map((f: any) => (
                  <div class="ov-list">
                    <span>{f.name} ({gb(f.size)})</span>
                    <strong>
                      {have.has(f.name) ? <span class="muted">In DanDroid</span> : (
                        <button class="btn" disabled={Boolean(lm?.download)} onClick={() => run(async () => (await api("local-model/import", { method: "POST", body: { uri: f.uri } }), reloadLm()), "Copying into DanDroid")()}>Copy into DanDroid</button>
                      )}
                    </strong>
                  </div>
                ))}
              </>
            ) : <div class="help">Let DanDroid see the model files in /storage/emulated/0/AIModels (that folder only).</div>}
            {(window as any).MausDroidShell?.pickModelFolder ? (
              <button class="btn" onClick={() => (window as any).MausDroidShell.pickModelFolder()}>{folder?.granted ? "Choose another folder" : "Choose the AIModels folder"}</button>
            ) : null}
            {lm?.download ? <div class="ov-list"><span>Copying {lm.download.name}</span><strong>{lm.download.total > 0 ? `${Math.floor((100 * lm.download.done) / lm.download.total)}%` : gb(lm.download.done)}</strong></div> : null}
          </div>
          <div class="ov-list"><span>Status</span><strong>{runnerLabel}</strong></div>
          {st.runner?.error ? <p class="help" style={{ color: "var(--danger, #c33)" }}>{st.runner.error}</p> : null}
          <div class="ov-list"><span>Model file</span><strong>{st.model ? `${st.model.name} · ${gb(st.model.size)}` : p.model ? "Not in DanDroid yet" : "None chosen"}</strong></div>
          <div class="ov-list"><span>Free memory</span><strong>{gb(st.ram?.free)} of {gb(st.ram?.total)}</strong></div>
          {st.device ? <div class="ov-list"><span>Battery / temperature</span><strong>{st.device.batteryPct ?? "?"}%{st.device.charging ? " charging" : ""} · {["normal", "light", "moderate", "hot", "very hot", "critical", "shutting down"][st.device.thermalStatus ?? 0] ?? "?"}</strong></div> : null}
          <div class="ov-list"><span>Decisions</span><strong>{st.stats.decisions} ({st.stats.fallbacks} used plain code){st.stats.medianMs ? ` · typical ${(st.stats.medianMs / 1000).toFixed(1)} s` : ""}</strong></div>
          {runner === "ready" || runner === "loading" ? <button class="btn" onClick={() => run(async () => (await api("decision/unload", { method: "POST" }), reload()), "Unloaded")()}>Unload now</button> : null}

          <details class="row-detail">
            <summary>Test a decision</summary>
            <p class="help">Try it on any situation. It only shows the answer; nothing is done with it. The first one loads the model (up to a minute).</p>
            <select value={type} onChange={(e) => { const t = DECISION_TYPES.find((x) => x[0] === val(e))!; setType(t[0]); setText(t[2]); setResult(null); }}>
              {DECISION_TYPES.map(([k, label]) => <option value={k}>{label}</option>)}
            </select>
            <textarea value={text} onInput={(e) => setText(val(e))} rows={3} style={{ width: "100%" }} />
            <label class="toggle"><span>As a background decision (battery, heat and call rules apply)</span><input type="checkbox" checked={bg} onChange={() => setBg(!bg)} /></label>
            <button class="btn primary" disabled={busy || !text.trim()} onClick={test}>{busy ? "Deciding…" : "Decide"}</button>
            {result ? (
              <div style={{ marginTop: ".5rem" }}>
                <div class="ov-list"><span>{result.question}</span><strong>{result.options.find((o: any) => o.key === result.key)?.description ?? result.key}</strong></div>
                {result.fallback ? <p class="help">Plain-code answer: {WHY[result.fallback] ?? result.fallback}{result.detail ? ` (${result.detail})` : ""}.</p> : (
                  <>
                    {result.options.map((o: any) => (
                      <div class="ov-list"><span>{o.key.replace(/_/g, " ")}</span><strong>{Math.round((result.scores[o.key] ?? 0) * 100)}</strong></div>
                    ))}
                    <p class="help">Model scores out of 100: how strongly it preferred each option. They aren't a measured chance of being right.{result.lowMargin ? " Close call: treat it as a weak preference." : ""} {(result.ms / 1000).toFixed(1)} s.</p>
                  </>
                )}
              </div>
            ) : null}
          </details>

          <details class="row-detail">
            <summary>Performance and battery</summary>
            {toggle("lowMemory", "Low-memory mode", "Reads the model straight from its file: about 0.2 GB of working memory instead of about 3 GB (desktop test), slightly slower. Recommended with a chat model on the phone too.")}
            <div class="field"><label>CPU threads</label>{seg("threads", [[0, "Auto"], [2, "2"], [4, "4"], [6, "6"]])}</div>
            <div class="field"><label>Unload after idle</label>{seg("idleMinutes", [[5, "5 min"], [10, "10 min"], [30, "30 min"]])}</div>
            <div class="field"><label>Background decisions wait below</label>{seg("minBatteryPct", [[0, "Never"], [20, "20%"], [40, "40%"]])}<p class="help">Unless charging. Decisions you ask for yourself always run.</p></div>
            {toggle("skipWhenHot", "Wait while the phone is hot", "Background decisions wait until it cools down.")}
            {toggle("doubleCheck", "Double-check close calls", "Re-reads close calls with the options in other orders and uses plain code if they disagree. Slower; in testing it didn't improve accuracy.")}
            <p class="help">Calls always come first: background decisions wait while a call is on, and the model never loads during one.</p>
          </details>

          {st.recent?.length ? (
            <details class="row-detail">
              <summary>Recent decisions</summary>
              {st.recent.map((r: any) => (
                <div class="ov-list"><span>{new Date(r.at).toLocaleString()} · {r.kind}</span><strong>{r.key.replace(/_/g, " ")}{r.fallback ? ` (plain code: ${WHY[r.fallback] ?? r.fallback})` : r.lowMargin ? " (close call)" : ""}</strong></div>
              ))}
              <p class="help">Only the kind of decision and its answer are kept, never the text it was given.</p>
            </details>
          ) : null}
        </>
      ) : null}
    </div>
  );
}

function ProviderRow({ p, isDefault, reload }: { p: Provider; isDefault: boolean; reload: () => void }) {
  const [open, setOpen] = useState(false);
  const [key, setKey] = useState("");
  const [baseUrl, setBaseUrl] = useState(p.baseUrl ?? "");
  const [model, setModel] = useState(p.defaultModel);
  const [runOn, setRunOn] = useState(p.runOn ?? "computer");
  const [computerUrl, setComputerUrl] = useState(p.computerUrl ?? "");
  const [computerToken, setComputerToken] = useState("");
  const isCli = false;
  const save = run(async () => {
    const body: any = { enabled: true, defaultModel: model };
    if (key) body.key = key;
    if (p.kind === "openai") body.baseUrl = baseUrl;
    if (isCli) Object.assign(body, { runOn, computerUrl, ...(computerToken ? { computerToken } : {}) });
    await api(`settings/providers/${p.id}`, { method: "PUT", body });
    setKey("");
    reload();
  }, "Saved");
  return (
    <div class="section">
      <div class="inline" style={{ justifyContent: "space-between" }}>
        <div>
          <strong>{p.label}</strong> {p.free ? <span class="pill ok">free option</span> : null} {p.enabled ? <span class="pill ok">on</span> : <span class="pill">off</span>}{" "}
          {isDefault ? <span class="pill">default</span> : null}
        </div>
        <button class="btn secondary small" onClick={() => setOpen(!open)}>
          {open ? "Close" : p.enabled ? "Edit" : "Set up"}
        </button>
      </div>
      {open ? (
        <div style={{ marginTop: 10 }}>
          {p.note ? <p class="help">{p.note}</p> : null}
          {p.needsKey || p.id === "local" ? (
            <div class="field">
              <label>API key {p.hasKey ? "(saved — type to replace)" : p.needsKey ? "" : "(optional)"}</label>
              <input type="password" value={key} onInput={(e) => setKey(val(e))} placeholder={p.hasKey ? "••••••••" : "Paste key"} autocomplete="off" />
            </div>
          ) : null}
          {p.kind === "openai" ? (
            <div class="field">
              <label>Address (OpenAI-compatible)</label>
              <input value={baseUrl} onInput={(e) => setBaseUrl(val(e))} />
            </div>
          ) : null}
          {isCli ? (
            <>
              <div class="field">
                <label>Run on</label>
                <select value={runOn} onChange={(e) => setRunOn(val(e))}>
                  <option value="computer">My computer (companion app, reliable)</option>
                  <option value="phone">This phone (experimental)</option>
                </select>
              </div>
              {runOn === "computer" ? (
                <>
                  <div class="field">
                    <label>Computer companion address (e.g. http://my-pc:8790 over Tailscale)</label>
                    <input value={computerUrl} onInput={(e) => setComputerUrl(val(e))} />
                  </div>
                  <div class="field">
                    <label>Companion pairing token</label>
                    <input type="password" value={computerToken} onInput={(e) => setComputerToken(val(e))} placeholder="Shown by the companion when it starts" />
                  </div>
                </>
              ) : (
                <p class="help">On-phone mode downloads the official program to the phone. Sign in once when asked. If it doesn't work on your phone, use "My computer".</p>
              )}
            </>
          ) : null}
          <div class="field">
            <label>Default model</label>
            <div class="inline">
              <input value={model} onInput={(e) => setModel(val(e))} list={`models-${p.id}`} />
              <datalist id={`models-${p.id}`}>
                {p.models.map((m) => (
                  <option value={m} />
                ))}
              </datalist>
              {!isCli ? (
                <button class="btn secondary small" onClick={run(async () => (await api(`settings/providers/${p.id}/models`, { body: {} }), reload()), "Model list updated")}>
                  Refresh list
                </button>
              ) : null}
            </div>
          </div>
          <div class="inline">
            <button class="btn" onClick={save}>
              Save &amp; turn on
            </button>
            {p.enabled ? (
              <>
                <button class="btn secondary" onClick={run(async () => (await api("settings/general", { method: "PUT", body: { defaultProvider: p.id } }), reload()), "Now the default")}>
                  Make default
                </button>
                <button class="btn secondary" onClick={run(async () => (await api(`settings/providers/${p.id}`, { method: "PUT", body: { enabled: false } }), reload()))}>
                  Turn off
                </button>
              </>
            ) : null}
            {(p as any).custom ? (
              <>
                <button class="btn secondary" onClick={run(async () => (confirm(`Remove “${p.label}”?`) && (await api(`endpoints/${p.id}`, { method: "DELETE" })), reload()))}>
                  Remove
                </button>
              </>
            ) : null}
          </div>
        </div>
      ) : null}
    </div>
  );
}

const SUB_LOOK: Record<string, { mark: () => any }> = {
  chatgpt: { mark: IconRing },
  gemini: { mark: IconSpark },
};

function SubscriptionCard({ sub, p, isDefault, reload }: { sub: any; p: Provider; isDefault: boolean; reload: () => void }) {
  const [code, setCode] = useState("");
  const [advanced, setAdvanced] = useState(false);
  const [computerUrl, setComputerUrl] = useState(p.computerUrl ?? "");
  const [computerToken, setComputerToken] = useState("");
  const [runOn, setRunOn] = useState(p.runOn ?? "phone");
  const [model, setModel] = useState(p.defaultModel);
  const look = SUB_LOOK[sub.id] ?? { mark: IconRing };
  const busy = sub.stage === "installing" || sub.stage === "signing-in";
  const signedIn = sub.stage === "signed-in";
  const stageText: Record<string, string> = {
    "not-installed": "Not signed in",
    installed: "Not signed in",
    installing: "Getting ready…",
    "signing-in": "Signing in…",
    "signed-in": "Signed in",
    error: "Needs attention",
  };
  return (
    <div class="section">
      <div class="inline" style={{ flexWrap: "nowrap" }}>
        <div class="avatar" style={{ width: "2.8rem", height: "2.8rem" }}>
          <look.mark />
        </div>
        <div style={{ flex: 1, minWidth: 0 }}>
          <strong>{sub.label}</strong> {isDefault ? <span class="pill">default</span> : null}
          <div class="muted" style={{ fontSize: ".8rem" }}>
            <span class={`pill ${signedIn ? "ok" : sub.stage === "error" ? "bad" : busy ? "warn" : ""}`}>{stageText[sub.stage]}</span> · {sub.program} by {sub.company}
          </div>
        </div>
      </div>
      <p class="help" style={{ marginTop: ".6rem" }}>
        {p.note}
      </p>
      {sub.message ? <p style={{ fontSize: ".88rem", margin: ".2rem 0 .6rem" }}>{sub.message}</p> : null}
      {sub.stage === "installing" && sub.progress != null ? (
        <div style={{ height: ".45rem", background: "var(--panel2)", borderRadius: "999px", overflow: "hidden", marginBottom: ".6rem" }}>
          <div style={{ width: `${sub.progress}%`, height: "100%", background: "linear-gradient(90deg, var(--accent), var(--accent2))" }} />
        </div>
      ) : null}
      {sub.stage === "signing-in" ? (
        <div class="section" style={{ background: "var(--panel2)", boxShadow: "none" }}>
          {sub.loginUrl ? (
            <p style={{ margin: "0 0 .5rem" }}>
              <a href={sub.loginUrl} target="_blank" rel="noopener">
                Open the {sub.label} sign-in page
              </a>{" "}
              if it didn't open by itself.
            </p>
          ) : (
            <p class="muted">Waiting for the sign-in page…</p>
          )}
          {sub.needsCode || sub.id !== "chatgpt" ? (
            <div class="field">
              <label>After signing in, {sub.label} shows a code: copy it, paste it here, tap Submit</label>
              <div class="inline">
                <input value={code} onInput={(e) => setCode(val(e))} placeholder="Paste code here" autocomplete="off" />
                <button class="btn small" disabled={!code.trim()} onClick={run(async () => (await api(`subs/${sub.id}/code`, { body: { code } }), setCode("")))}>
                  Submit
                </button>
              </div>
            </div>
          ) : (
            <p class="help">Finish signing in on the page that opened; this updates by itself.</p>
          )}
          {sub.log ? (
            <details>
              <summary class="muted" style={{ fontSize: ".8rem" }}>
                Details
              </summary>
              <pre style={{ whiteSpace: "pre-wrap", fontSize: ".72rem", maxHeight: "10rem", overflow: "auto" }}>{sub.log}</pre>
            </details>
          ) : null}
        </div>
      ) : null}
      {sub.stage === "error" && sub.log ? (
        <details style={{ marginBottom: ".6rem" }}>
          <summary class="muted" style={{ fontSize: ".8rem" }}>
            Details
          </summary>
          <pre style={{ whiteSpace: "pre-wrap", fontSize: ".72rem", maxHeight: "12rem", overflow: "auto" }}>{sub.log}</pre>
          <button class="btn secondary small" onClick={run(async () => navigator.clipboard.writeText(`${sub.message}\n\n${sub.log}`), "Copied")}>
            Copy details
          </button>
        </details>
      ) : null}
      <div class="inline">
        {!signedIn && !busy ? (
          <button class="btn" onClick={run(async () => api(`subs/${sub.id}/signin`, { body: {} }))}>
            Sign in with {sub.label}
          </button>
        ) : null}
        {busy ? (
          <button class="btn secondary" onClick={run(async () => api(`subs/${sub.id}/cancel`, { body: {} }))}>
            Cancel
          </button>
        ) : null}
        {signedIn && !isDefault ? (
          <button class="btn" onClick={run(async () => (await api("settings/general", { method: "PUT", body: { defaultProvider: p.id } }), reload()), `${sub.label} is now the default`)}>
            Make default
          </button>
        ) : null}
        {signedIn ? (
          <button class="btn secondary" onClick={run(async () => api(`subs/${sub.id}/signout`, { body: {} }), "Signed out")}>
            Sign out
          </button>
        ) : null}
        <button class="btn secondary small" onClick={() => setAdvanced(!advanced)}>
          {advanced ? "Hide options" : "Options"}
        </button>
      </div>
      {advanced ? (
        <div style={{ marginTop: ".8rem" }}>
          <div class="field">
            <label>Default model</label>
            <select value={model} onChange={(e) => setModel(val(e))}>
              {p.models.map((m) => (
                <option value={m}>{m === "default" ? `${sub.label}'s default` : m}</option>
              ))}
            </select>
          </div>
          <div class="field">
            <label>Where it runs</label>
            <select value={runOn} onChange={(e) => setRunOn(val(e))}>
              <option value="phone">This phone (your computer as backup)</option>
              <option value="computer">Always my computer</option>
            </select>
          </div>
          <div class="field">
            <label>Computer backup: companion address (e.g. http://my-pc:8790 over Tailscale)</label>
            <input value={computerUrl} onInput={(e) => setComputerUrl(val(e))} placeholder="Optional" />
          </div>
          <div class="field">
            <label>Companion pairing token</label>
            <input type="password" value={computerToken} onInput={(e) => setComputerToken(val(e))} placeholder="Shown by the companion when it starts" />
          </div>
          <p class="help">On the computer, sign in once by running the official program there (see companion/README.md).</p>
          <div class="inline">
            <button
              class="btn secondary"
              onClick={run(async () => {
                await api(`settings/providers/${p.id}`, { method: "PUT", body: { defaultModel: model, runOn, computerUrl, ...(computerToken ? { computerToken } : {}), ...(runOn === "computer" && computerUrl ? { enabled: true } : {}) } });
                setComputerToken("");
                reload();
              }, "Saved")}
            >
              Save options
            </button>
            {sub.stage !== "not-installed" && !busy ? (
              <button class="btn secondary" onClick={run(async () => api(`subs/${sub.id}/uninstall`, { body: {} }), "Removed")}>
                Remove from phone
              </button>
            ) : null}
          </div>
        </div>
      ) : null}
    </div>
  );
}

function AiTab({ bots }: { bots: Bot[] }) {
  const [s, reload] = useLoad<any>("settings");
  const [subs, reloadSubs] = useLoad<any[]>("subs");
  useEffect(() => {
    const t = setInterval(() => {
      reloadSubs();
    }, 1500);
    return () => clearInterval(t);
  }, []);
  useEffect(() => {
    if (subs?.some((x) => x.stage === "signed-in")) reload();
  }, [subs?.map((x) => x.stage).join()]);
  if (!s || !subs) return <p class="muted">Loading…</p>;
  const subProviders = s.providers.filter((p: Provider) => p.kind === "subscription");
  const others = s.providers.filter((p: Provider) => p.kind !== "subscription");
  return (
    <>
      <h2 style={{ fontSize: "1rem", margin: ".2rem 0 .3rem" }}>Your subscriptions</h2>
      <p class="help">Sign in with your own account. No API keys: each uses the company's official app and login page. The first sign-in downloads it to your phone (about 170 MB; Wi-Fi recommended).</p>
      {subs.map((sub) => {
        const p = subProviders.find((x: Provider) => x.id === sub.id);
        return p ? <SubscriptionCard key={sub.id} sub={sub} p={p} isDefault={s.defaultProvider === p.id} reload={reload} /> : null;
      })}
      <div class="section">
        <h2>One conversation</h2>
        <SharedContext />
      </div>
      <ExpertSettings />
      <OnPhoneModel reloadSettings={reload} />
      <DecisionIntelligence />
      <h2 style={{ fontSize: "1rem", margin: "1.2rem 0 .3rem" }}>Other models</h2>
      <p class="help">Optional extras with an API key, free services, or local models on your phone, PC or another device. Add as many endpoints as you like; each bot can use a different one.</p>
      {others.map((p: Provider) => (
        <ProviderRow p={p} key={p.id} isDefault={s.defaultProvider === p.id} reload={reload} />
      ))}
      <AddEndpoint onAdded={reload} />
      <FallbackOrder s={s} bots={bots} reload={reload} />
      <SmartModels providers={s.providers} />
      <TokenSavings />
    </>
  );
}

/** "If an AI fails": the order backups are tried in. Only ordering: it never turns an AI on or touches keys, limits or a bot's own AI and model. */
function FallbackOrder({ s, bots, reload }: { s: any; bots: Bot[]; reload: () => void }) {
  const providers: Provider[] = s.providers;
  const ready = (p: Provider) => p.enabled && (!p.needsKey || p.hasKey);
  const byId = new Map(providers.map((p) => [p.id, p]));
  const order: string[] = (s.providerOrder ?? []).filter((id: string) => byId.has(id) && ready(byId.get(id)!));
  const removed = providers.filter((p) => ready(p) && !order.includes(p.id));
  const label = (id: string) => byId.get(id)?.label ?? id;
  // AIs that are switched off right now keep their place in the saved order, so they come back in order when switched on.
  const parked: string[] = (s.providerOrder ?? []).filter((id: string) => byId.has(id) && !ready(byId.get(id)!));
  const save = (next: string[], ok: string) => run(async () => (await api("settings/general", { method: "PUT", body: { providerOrder: [...next, ...parked] } }), reload()), ok)();
  const move = (i: number, d: number) => {
    const next = [...order];
    [next[i], next[i + d]] = [next[i + d], next[i]];
    return save(next, "Order saved");
  };
  const last = s.lastProvider ?? {};
  const seen = bots.filter((b) => last[b.id]);
  return (
    <div class="section">
      <h2>If an AI fails</h2>
      <p class="help">If a bot's own AI can't answer (out of credit, busy or down), your bot tries the next one below, then the next. Only AIs that are switched on and signed in or keyed are listed. This never turns an AI on or changes a key.</p>
      <ol style={{ listStyle: "none", padding: 0, margin: 0 }}>
        <li class="ov-list">
          <span>First</span>
          <strong>The bot's own AI</strong>
        </li>
        {order.map((id, i) => (
          <li class="ov-list" key={id}>
            <span>Then {i + 1}</span>
            <strong>{label(id)}</strong>
            <span class="inline">
              <button class="btn secondary small" disabled={i === 0} aria-label={`Move ${label(id)} up`} onClick={() => move(i, -1)}>
                Move up
              </button>
              <button class="btn secondary small" disabled={i === order.length - 1} aria-label={`Move ${label(id)} down`} onClick={() => move(i, 1)}>
                Move down
              </button>
              <button class="btn secondary small" aria-label={`Remove ${label(id)} from the backups`} onClick={() => save(order.filter((x) => x !== id), "Removed from the backups")}>
                Remove
              </button>
            </span>
          </li>
        ))}
      </ol>
      {order.length ? null : <p class="help">No backups. If a bot's AI fails, you'll see the error.</p>}
      {removed.length ? (
        <>
          <p class="help">Not used as a backup:</p>
          {removed.map((p) => (
            <div class="ov-list" key={p.id}>
              <strong>{p.label}</strong>
              <button class="btn secondary small" aria-label={`Add ${p.label} back to the backups`} onClick={() => save([...order, p.id], "Added to the backups")}>
                Add back
              </button>
            </div>
          ))}
        </>
      ) : null}
      <p class="help" style={{ marginTop: ".8rem" }}>Last answer, per bot</p>
      {seen.length ? (
        seen.map((b) => {
          const r = last[b.id];
          return (
            <div class="ov-list" key={b.id}>
              <span>{b.name}</span>
              <strong>
                {label(r.provider)}
                {r.model ? ` · ${r.model}` : ""}
                {r.fallback ? " (backup used)" : ""}
              </strong>
            </div>
          );
        })
      ) : (
        <p class="help">Nothing yet. This fills in after a bot answers.</p>
      )}
    </div>
  );
}

/** Smart model choice: ChatGPT thinks more or less by the request; every AI can use Dan's models (free ones optional). */
function SmartModels({ providers }: { providers: Provider[] }) {
  const [d, reload] = useLoad<any>("models/smart");
  const others = providers.filter((p: any) => p.enabled || p.subId === "chatgpt");
  if (!d) return null;
  return (
    <div class="section">
      <h2>Smart model choice</h2>
      <p class="help">Choose <b>Smart</b> as a bot's model and it picks a model for each request: quick requests and routines that have worked before use the cheapest; coding, research and long reports use the best. No extra AI call is made to decide.</p>
      {d.chatgptEffort ? (
        <>
          <div class="ov-list"><span>ChatGPT: quick</span><strong>{d.chatgptEffort.light.label}</strong></div>
          <div class="ov-list"><span>ChatGPT: everyday</span><strong>{d.chatgptEffort.standard.label}</strong></div>
          <div class="ov-list"><span>ChatGPT: hardest</span><strong>{d.chatgptEffort.heavy.label}</strong></div>
        </>
      ) : null}
      {others.map((p: any) => (
        <LadderForm key={p.id} p={p} ladder={d.ladders?.[p.id] ?? {}} free={d.free?.[p.id] ?? []} onSaved={reload} />
      ))}
      {d.recent?.length ? (
        <details class="row-detail">
          <summary>Recent choices</summary>
          {d.recent.slice(0, 8).map((r: any) => (
            <p class="muted" style={{ fontSize: ".82rem", margin: ".2rem 0" }}>
              {new Date(r.at).toLocaleString([], { weekday: "short", hour: "numeric", minute: "2-digit" })}: {r.model}{r.effort ? `, ${r.effort} effort` : ""} ({r.reason})
            </p>
          ))}
        </details>
      ) : null}
    </div>
  );
}

/**
 * Settings → AI → Optional features: every switch (all off by default), sorted into plain groups that open on tap
 * (ui/src/feature-groups.ts), plus the AI usage numbers (always on, numbers only).
 */
function TokenSavings() {
  const [f, reloadF] = useLoad<any>("features");
  const [u] = useLoad<any>("usage-ledger");
  if (!f) return null;
  const set = (name: string, on: boolean) => run(async () => (await api("features", { method: "PUT", body: { name, on } }), reloadF(), void refreshFlags()))();
  const { groups, planned } = groupFeatures<any>(f.features);
  const k = (n: number) => (n >= 10_000 ? `${Math.round(n / 1000)}k` : String(n ?? 0));
  const usage = u ? (
    <>
      <div class="ov-list"><span>AI calls with a key (30 days)</span><strong>{u.calls}</strong></div>
      <div class="ov-list"><span>Sent / received (tokens)</span><strong>{k(u.tokensIn)} / {k(u.tokensOut)}</strong></div>
      <div class="ov-list"><span>Reused from the AI's cache</span><strong>{k(u.cacheRead)}</strong></div>
      <div class="ov-list"><span>Reused answers</span><strong>{u.responseCacheHits}</strong></div>
      {Object.entries(u.savings ?? {}).map(([name, n]: any) => (
        <div class="ov-list"><span>Saved by {name === "layerCache" ? "prompt caching" : name === "contextGuru" ? "shrinking old tool output" : "reused answers"} (estimate)</span><strong>{k(n)} tokens</strong></div>
      ))}
      <p class="help">The ChatGPT sign-in reports only how much of their limit is used, so they aren't counted here.</p>
    </>
  ) : null;
  return (
    <div class="section" id="optional-features">
      <h2>Optional features</h2>
      <p class="help">Extra things DanDroid can do. All are off until you switch them on. Tap a group to see its switches.</p>
      {groups.map((g) => {
        const on = g.items.filter((x: any) => x.on).length;
        return (
          <details class="row-detail feature-group" key={g.id}>
            <summary>
              <span class="fg-title">{g.title}</span>
              <span class="fg-count">{on ? `${on} of ${g.items.length} on` : "Off"}</span>
              <span class="help fg-about">{g.about}</span>
            </summary>
            {g.needs ? (
              <div class="fg-needs">
                <p class="help">{g.needs.text}</p>
                <button class="btn secondary small" onClick={() => document.getElementById(g.needs!.target)?.scrollIntoView({ behavior: "smooth", block: "start" })}>{g.needs.button}</button>
              </div>
            ) : null}
            {g.items.map((x: any) => (
              <label class="toggle" style={{ alignItems: "flex-start" }} key={x.name}>
                <span>
                  {shown(g, x).label}
                  <br />
                  <span class="help">{shown(g, x).note}</span>
                </span>
                <input type="checkbox" checked={x.on} onChange={() => set(x.name, !x.on)} />
              </label>
            ))}
            {g.id === "savings" ? usage : null}
          </details>
        );
      })}
      <details class="row-detail">
        <summary>Planned, not available yet ({planned.length})</summary>
        {planned.map((x: any) => (
          <p class="muted" style={{ fontSize: ".82rem", margin: ".2rem 0" }}><b>{x.label}</b>: {x.note}</p>
        ))}
      </details>
      {f.features.some((x: any) => x.on) ? <button class="btn" onClick={run(async () => (await api("features/disable-all", { method: "POST" }), reloadF()))}>Turn all off</button> : null}
    </div>
  );
}

function LadderForm({ p, ladder, free, onSaved }: { p: any; ladder: any; free: string[]; onSaved: () => void }) {
  const [f, setF] = useState({ light: ladder.light ?? "", standard: ladder.standard ?? "", heavy: ladder.heavy ?? "", preferFree: Boolean(ladder.preferFree) });
  const save = async () => {
    try {
      await api("models/smart", { method: "PUT", body: { provider: p.id, ladder: f } });
      toast("Saved");
      onSaved();
    } catch (e) {
      toast(`Couldn't save: ${(e as Error).message}`);
    }
  };
  const list = `ladder-${p.id}`;
  const row = (k: "light" | "standard" | "heavy", label: string, hint: string) => (
    <div class="field" key={k}>
      <label for={`${list}-${k}`}>{label}</label>
      <input id={`${list}-${k}`} list={list} value={f[k]} maxLength={100} placeholder={hint} onInput={(e) => setF({ ...f, [k]: (e.target as HTMLInputElement).value })} />
    </div>
  );
  return (
    <details class="row-detail">
      <summary>{p.label}{ladder.light || ladder.heavy || ladder.preferFree ? " · set" : ""}</summary>
      <p class="help">Type the exact model names this service offers, cheapest first (use Check on a bot to test one). Leave blank to keep its default.</p>
      <datalist id={list}>{[...(p.models ?? []), ...(p.customModels ?? [])].map((m: string) => <option value={m} />)}</datalist>
      {row("light", "Quick requests (cheapest)", p.subId === "chatgpt" ? "e.g. the mini model" : "")}
      {row("standard", "Everyday", "")}
      {row("heavy", "Hardest (your maximum)", p.subId === "chatgpt" ? "e.g. gpt-6.1" : "")}
      <label class="toggle">
        <span>
          Use free models for quick and everyday requests
          <small class="muted block">{free.length ? `${free.length} free model${free.length === 1 ? "" : "s"} offered (e.g. ${free[0]}). If a free one is busy, that request uses your paid model instead.` : "This service lists no free models (refresh its model list if it should)."}</small>
        </span>
        <input type="checkbox" checked={f.preferFree} disabled={!free.length} onChange={(e) => setF({ ...f, preferFree: (e.target as HTMLInputElement).checked })} />
      </label>
      <button class="btn small" onClick={() => void save()}>Save {p.label} models</button>
    </details>
  );
}

// ---------------- Connected apps ----------------
function AppsTab() {
  const [setup, setSetup] = useState<{ slug: string; name: string } | null>(null);
  const [s, reloadS] = useLoad<any>("settings");
  const [key, setKey] = useState("");
  const [search, setSearch] = useState("");
  const [kits, setKits] = useState<any[]>([]);
  const [conns, reloadConns] = useLoad<any[]>("composio/connections", [s?.composio?.connected]);
  const connected = s?.composio?.connected;
  useEffect(() => {
    if (!connected) return;
    const t = setTimeout(() => api(`composio/toolkits?search=${encodeURIComponent(search)}`).then((r) => setKits(r.items)).catch(() => {}), 300);
    return () => clearTimeout(t);
  }, [search, connected]);
  if (!s) return <p class="muted">Loading…</p>;
  if (!connected)
    return (
      <div class="section">
        <h2>Connect Composio</h2>
        <p class="help">
          Composio links your bots to 500+ services (Gmail, Google Drive, Calendar, Outlook, Slack, Notion…). Create a free project at <a href="https://dashboard.composio.dev" target="_blank">dashboard.composio.dev</a>, open the project's API Keys page and copy the key that starts with <code>ak_</code>.
        </p>
        <div class="inline">
          <input type="password" value={key} onInput={(e) => setKey(val(e))} placeholder="ak_…" />
          <button class="btn" onClick={run(async () => (await api("composio/key", { body: { key } }), setKey(""), reloadS()), "Composio connected")}>
            Connect
          </button>
        </div>
      </div>
    );
  return (
    <>
      <div class="section">
        <h2>Your connected accounts</h2>
        {conns?.length ? (
          conns.map((c) => (
            <div class="toggle">
              <span>
                <strong>{c.toolkit}</strong> {c.alias ? `· ${c.alias}` : ""} <span class={`pill ${c.status === "ACTIVE" ? "ok" : "warn"}`}>{c.status.toLowerCase()}</span>
              </span>
              <button class="btn secondary small" onClick={run(async () => (await api(`composio/connections/${c.id}`, { method: "DELETE" }), reloadConns()), "Disconnected")}>
                Disconnect
              </button>
            </div>
          ))
        ) : (
          <p class="help">Nothing connected yet. Pick an app below, or just ask a bot ("connect my Gmail").</p>
        )}
        <div class="inline" style={{ marginTop: 8 }}>
          <button class="btn secondary small" onClick={reloadConns}>
            Refresh
          </button>
          <button class="btn secondary small" onClick={run(async () => (await api("composio/key", { method: "DELETE" }), reloadS()))}>
            Remove Composio key
          </button>
        </div>
      </div>
      {(conns ?? []).some((c) => c.toolkit === "googlecalendar") ? <Calendars /> : null}
      {setup ? <AppSignInSetup slug={setup.slug} name={setup.name} onClose={() => (setSetup(null), reloadConns())} /> : null}
      <div class="section">
        <h2>Add an app</h2>
        <input value={search} onInput={(e) => setSearch(val(e))} placeholder="Search: gmail, drive, outlook, ebay, canva…" />
        {/gum ?tree/i.test(search) && !kits.some((k) => /gumtree/i.test(k.slug)) ? (
          <p class="help">
            Gumtree has no app connection (no Composio toolkit, no public API). Your bots use Gumtree through the <b>background browser</b> with your own login instead — just ask, e.g. “search Gumtree for a road bike under $300 near me”. Posting or messaging always asks you first.
          </p>
        ) : null}
        <div class="grid" style={{ marginTop: 10 }}>
          {kits.map((k) => (
            <button
              class="app-tile"
              onClick={async () => {
                const alias = (conns ?? []).some((c) => c.toolkit === k.slug) ? prompt(`Name this extra ${k.name} account (e.g. work, personal):`) ?? undefined : undefined;
                try {
                  const r = await api("composio/link", { body: { toolkit: k.slug, alias } });
                  if (!(window as any).DanDroidNative) window.open(r.url, "_blank");
                  toast("Finish signing in, then come back and tap Refresh");
                } catch (e) {
                  // Apps Composio doesn't sign in for (e.g. eBay) need your own developer app first.
                  if (/Set up sign-in|own developer app|does not manage auth/i.test((e as Error).message)) setSetup({ slug: k.slug, name: k.name });
                  else toast(`⚠️ ${(e as Error).message}`);
                }
              }}
            >
              {k.logo ? <img src={k.logo} alt="" /> : null}
              <strong>{k.name}</strong>
              <span class="muted" style={{ fontSize: 12 }}>
                {(k.description ?? "").slice(0, 70)}
              </span>
            </button>
          ))}
        </div>
      </div>
    </>
  );
}

/** Your own sign-in setup for an app Composio doesn't sign in for (e.g. eBay): its developer keys go to Composio. */
function AppSignInSetup({ slug, name, onClose }: { slug: string; name: string; onClose: () => void }) {
  const [d, setD] = useState<any | null>(null);
  const [mode, setMode] = useState("");
  const [vals, setVals] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);
  useEffect(() => {
    api(`composio/toolkits/${encodeURIComponent(slug)}/auth`)
      .then((r) => {
        setD(r);
        const first = r.schemes.find((x: any) => x.mode === "OAUTH2") ?? r.schemes[0];
        setMode(first?.mode ?? "");
        setVals(Object.fromEntries((first?.fields ?? []).filter((f: any) => f.default).map((f: any) => [f.name, f.default])));
      })
      .catch((e) => setD({ error: (e as Error).message }));
  }, [slug]);
  const scheme = d?.schemes?.find((x: any) => x.mode === mode);
  const save = async () => {
    setBusy(true);
    try {
      await api(`composio/toolkits/${encodeURIComponent(slug)}/auth`, { body: { mode, credentials: vals } });
      setDone(true);
      toast("Saved in Composio ✓");
    } catch (e) {
      toast(`⚠️ ${(e as Error).message}`);
    }
    setBusy(false);
  };
  const connect = async () => {
    try {
      const r = await api("composio/link", { body: { toolkit: slug } });
      if (!(window as any).DanDroidNative) window.open(r.url, "_blank");
      toast("Finish signing in, then come back and tap Refresh");
      onClose();
    } catch (e) {
      toast(`⚠️ ${(e as Error).message}`);
    }
  };
  return (
    <div class="section">
      <h2>Set up sign-in: {name}</h2>
      {!d ? <p class="muted">Loading…</p> : d.error ? <p class="help">⚠️ {d.error}</p> : null}
      {d && !d.error ? (
        <>
          <p class="help">
            Composio doesn't sign in to {name} for you: it needs your own (free) {name} developer app. Enter its keys here once — they're stored in your Composio project, not on this phone — then connect your {name} account as usual.
          </p>
          {slug === "ebay" ? (
            <ol class="help" style={{ paddingLeft: "1.1rem" }}>
              <li>
                Sign in at <a href="https://developer.ebay.com" target="_blank" rel="noopener">developer.ebay.com</a> with your eBay account (join the developer program if asked — it's free).
              </li>
              <li>Open <b>Application Keys</b> and create a <b>Production</b> keyset: the <b>App ID</b> is the client ID and the <b>Cert ID</b> is the client secret.</li>
              <li>
                In <b>User Tokens</b>, add an <b>eBay Redirect URL</b> (RuName). Set its “auth accepted URL” to Composio's sign-in return address (Composio shows it in the field below if it needs it), and copy the RuName if a field asks for it.
              </li>
            </ol>
          ) : null}
          {d.schemes.length > 1 ? (
            <div class="field">
              <label>Sign-in type</label>
              <select value={mode} onChange={(e) => setMode(val(e))}>
                {d.schemes.map((x: any) => (
                  <option value={x.mode}>{x.mode}</option>
                ))}
              </select>
            </div>
          ) : null}
          {(scheme?.fields ?? []).map((f: any) => (
            <div class="field">
              <label>
                {f.label}
                {f.required ? "" : " (optional)"}
              </label>
              <input type={f.secret ? "password" : "text"} value={vals[f.name] ?? ""} onInput={(e) => setVals({ ...vals, [f.name]: val(e) })} autocomplete="off" />
              {f.description ? <p class="help">{f.description}</p> : null}
            </div>
          ))}
          <div class="inline">
            {!done ? (
              <button class="btn" disabled={busy || (scheme?.fields ?? []).some((f: any) => f.required && !vals[f.name]?.trim())} onClick={save}>
                Save sign-in setup
              </button>
            ) : (
              <button class="btn" onClick={connect}>
                Connect {name} now
              </button>
            )}
            <button class="btn secondary" onClick={onClose}>
              Close
            </button>
          </div>
          {d.yours && !done ? <p class="help">You already have a setup ({d.yours}); saving replaces it.</p> : null}
        </>
      ) : null}
    </div>
  );
}

// ---------------- Skills ----------------
function SkillsTab() {
  const [skills, reload] = useLoad<any[]>("skills");
  const [q, setQ] = useState("");
  const [market, setMarket] = useState<any[] | null>(null);
  const [repo, setRepo] = useState("");
  const [repoSkills, setRepoSkills] = useState<{ repo: string; skills: string[] } | null>(null);
  return (
    <>
      <div class="section">
        <h2>Installed skills</h2>
        <p class="help">Skills teach your bots how to do specific jobs. Bots read them when a task matches.</p>
        {skills?.length ? (
          skills.map((s) => (
            <div class="toggle">
              <span>
                <strong>{s.name}</strong>
                <br />
                <span class="muted" style={{ fontSize: 13 }}>
                  {s.description}
                </span>
              </span>
              <button class="btn secondary small" onClick={run(async () => (await api(`skills/${encodeURIComponent(s.name)}`, { method: "DELETE" }), reload()))}>
                Remove
              </button>
            </div>
          ))
        ) : (
          <p class="muted">None yet.</p>
        )}
      </div>
      <div class="section">
        <h2>GitHub marketplace</h2>
        <div class="inline">
          <input value={q} onInput={(e) => setQ(val(e))} placeholder="Search skills on GitHub" />
          <button class="btn secondary" onClick={run(async () => setMarket(await api(`skills/market?q=${encodeURIComponent(q)}`)))}>
            Search
          </button>
        </div>
        {market?.map((m) => (
          <div class="toggle">
            <span>
              <strong>{m.repo}</strong> {m.stars != null ? <span class="pill">★ {m.stars}</span> : null}
              <br />
              <span class="muted" style={{ fontSize: 13 }}>
                {m.description}
              </span>
            </span>
            <button class="btn secondary small" onClick={run(async () => setRepoSkills(await api(`skills/repo?ref=${encodeURIComponent(m.repo)}`)))}>
              Browse
            </button>
          </div>
        ))}
        <div class="field" style={{ marginTop: 10 }}>
          <label>Or paste a GitHub link (owner/repo or a folder link)</label>
          <div class="inline">
            <input value={repo} onInput={(e) => setRepo(val(e))} placeholder="anthropics/skills" />
            <button class="btn secondary" onClick={run(async () => setRepoSkills(await api(`skills/repo?ref=${encodeURIComponent(repo)}`)))}>
              Look
            </button>
          </div>
        </div>
        {repoSkills ? (
          <div class="section">
            <h2>{repoSkills.repo}</h2>
            {repoSkills.skills.map((d) => (
              <div class="toggle">
                <span>{d}</span>
                <button class="btn small" onClick={run(async () => (await api("skills/install", { body: { ref: repoSkills.repo, only: [d] } }), reload()), "Installed")}>
                  Install
                </button>
              </div>
            ))}
          </div>
        ) : null}
      </div>
    </>
  );
}

// ---------------- Routines & alerts ----------------
function RoutinesTab({ bots }: { bots: Bot[] }) {
  const [alerts, reloadAlerts] = useLoad<any[]>("alerts");
  const [s, reloadS] = useLoad<any>("settings");
  return (
    <>
      <Routines bots={bots} />
      <div class="section">
        <h2>Quiet hours</h2>
        <p class="help">Only approvals and urgent alerts make a sound during quiet hours. Everything else waits in the list below.</p>
        {s ? (
          <div class="inline">
            <input type="time" value={s.quietHours?.start ?? "21:30"} id="qs" />
            <input type="time" value={s.quietHours?.end ?? "06:30"} id="qe" />
            <button
              class="btn secondary small"
              onClick={run(async () => {
                const start = (document.getElementById("qs") as HTMLInputElement).value;
                const end = (document.getElementById("qe") as HTMLInputElement).value;
                await api("settings/general", { method: "PUT", body: { quietHours: { start, end } } });
                reloadS();
              }, "Quiet hours saved")}
            >
              Save
            </button>
            {s.quietHours ? (
              <button class="btn secondary small" onClick={run(async () => (await api("settings/general", { method: "PUT", body: { quietHours: null } }), reloadS()), "Quiet hours off")}>
                Turn off
              </button>
            ) : null}
          </div>
        ) : null}
      </div>
      <div class="section">
        <div class="inline" style={{ justifyContent: "space-between" }}>
          <h2>Recent alerts</h2>
          <button class="btn secondary small" onClick={run(async () => (await api("alerts/read", { body: {} }), reloadAlerts()))}>
            Mark all read
          </button>
        </div>
        {(alerts ?? []).slice(0, 50).map((a) => (
          <div style={{ padding: "6px 0", borderBottom: "1px solid var(--line)", opacity: a.read ? 0.65 : 1 }}>
            <strong>{a.title}</strong> <span class="muted" style={{ fontSize: 12 }}>{new Date(a.at).toLocaleString()}</span>
            <div style={{ fontSize: 14 }}>{a.body}</div>
          </div>
        ))}
      </div>
    </>
  );
}

// ---------------- Phone: Tailscale, updates, background ----------------
/** Notification reading: apps you choose (e.g. Meta's Muse), read-only. */
function NotificationReading() {
  const [d, reload] = useLoad<any>("notifications/phone");
  const [mw, reloadMw] = useLoad<any>("muse-watch");
  if (!d) return null;
  const n = d.native;
  const chosen: string[] = n?.packages ?? [];
  const seen: Record<string, string> = n?.seen ?? {};
  const museGuess = Object.entries(seen).filter(([pkg, label]) => /muse/i.test(`${label} ${pkg}`)).map(([pkg]) => pkg);
  const isOn = (pkg: string) => (chosen.length ? chosen.includes(pkg) : museGuess.includes(pkg));
  const toggle = (pkg: string) => run(async () => (await api("notifications/watch", { method: "PUT", body: { packages: isOn(pkg) ? (chosen.length ? chosen : museGuess).filter((p) => p !== pkg) : [...(chosen.length ? chosen : museGuess), pkg] } }), reload()))();
  const total = Object.values(d.counts ?? {}).reduce((a: number, b: any) => a + Number(b), 0);
  return (
    <div class="section">
      <h2>Notification reading</h2>
      <p class="help">
        DanDroid reads notifications from the apps you choose — by default Meta's <b>Muse</b> — so it can learn what a good assistant anticipates, start routines, and let bots look at them. Read-only: it never acts in those apps. Android only lets apps read notifications still in your notification shade and new ones; dismissed ones can't be read by any app.
      </p>
      {mw ? (
        <div class="subsection">
          <div class="toggle">
            <span>
              <b>Muse watch</b> <span class={`pill ${mw.enabled ? "ok" : ""}`}>{mw.enabled ? "on" : "off"}</span>
            </span>
            <button class="btn secondary small" onClick={run(async () => (await api("muse-watch", { method: "PUT", body: { enabled: !mw.enabled } }), reloadMw()))}>
              {mw.enabled ? "Turn off" : "Turn on"}
            </button>
          </div>
          <p class="help">
            Once a day (about {mw.time}) DanDroid looks at what Muse did for you and, when it can do the same safely, sets it up itself. It only reads and tells you; anything that would send, post, pay or change something becomes a suggestion for you to approve. Every change shows in Improvements with an Undo.
          </p>
          <p class="help">Last watch: {mw.lastWatchAt ? new Date(mw.lastWatchAt).toLocaleString() : "not yet"}.</p>
          {mw.setUp?.length ? (
            <>
              <p class="help">Set up from Muse watch:</p>
              <ul>
                {mw.setUp.map((x: any) => (
                  <li class="help">{x.description}</li>
                ))}
              </ul>
            </>
          ) : (
            <p class="help">Nothing set up yet.</p>
          )}
        </div>
      ) : null}
      {!n ? (
        <p class="help">Notification reading needs the Android app.</p>
      ) : (
        <>
          <div class="toggle">
            <span>Access {n.access ? <span class="pill ok">allowed</span> : <span class="pill warn">not allowed yet</span>}</span>
            {!n.access ? (
              <button class="btn small" onClick={run(async () => api("notifications/allow", { body: {} }))}>
                Allow
              </button>
            ) : (
              <button class="btn secondary small" onClick={run(async () => (await api("notifications/rescan", { body: {} }), setTimeout(reload, 2500)), "Reading what's in your notifications…")}>
                Read pending notifications
              </button>
            )}
          </div>
          {!n.access ? <p class="help">Tap Allow, find <b>DanDroid (notifications you choose)</b> in the list and switch it on, then come back.</p> : null}
          <p class="help" style={{ marginTop: ".5rem" }}>Apps to read {chosen.length ? "" : "(none chosen: any app called Muse)"}:</p>
          <div class="seg" style={{ flexWrap: "wrap" }}>
            {Object.entries(seen)
              .sort((a, b) => a[1].localeCompare(b[1]))
              .map(([pkg, label]) => (
                <button class={isOn(pkg) ? "on" : ""} onClick={() => toggle(pkg)} title={pkg}>
                  {label}
                </button>
              ))}
          </div>
          {!Object.keys(seen).length && n.access ? <p class="help">Apps appear here as they send notifications.</p> : null}
          <p class="help">
            Read so far: {total || "none"}
            {Object.entries(d.counts ?? {}).length ? ` (${Object.entries(d.counts).map(([a, c]) => `${a}: ${c}`).join(", ")})` : ""}.
          </p>
          <button class="btn secondary small" disabled={!Object.keys(d.counts ?? {}).some((a) => /muse/i.test(a))} onClick={run(async () => api("notifications/review", { body: {} }), "Improver is reviewing them — see its chat")}>
            Review Muse notifications with Improver
          </button>
          {d.recent?.length ? (
            <details style={{ marginTop: ".5rem" }}>
              <summary class="muted">Latest notifications read</summary>
              {d.recent.slice(0, 15).map((x: any) => (
                <p style={{ fontSize: ".85rem" }}>
                  <b>{x.app}</b> · {new Date(x.postedAt).toLocaleString()} {x.pending ? "(pending)" : ""}
                  <br />
                  {x.title} — {x.text.slice(0, 200)}
                </p>
              ))}
            </details>
          ) : null}
        </>
      )}
    </div>
  );
}

function PhoneTab() {
  const [s, reloadS] = useLoad<any>("settings");
  const [ts, reloadTs] = useLoad<any>("tailscale");
  const [upd, reloadUpd, updateError] = useLoad<any>("update");
  const [sys, reloadSys] = useLoad<any>("system");
  const [authKey, setAuthKey] = useState("");
  const [host, setHost] = useState("");
  // Check now: { text, error } is the status line; busy disables the button.
  const [chk, setChk] = useState<{ text: string; error?: boolean } | null>(null);
  const [checking, setChecking] = useState(false);
  const [installFallback, setInstallFallback] = useState(false);
  const statusRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (chk) statusRef.current?.scrollIntoView?.({ block: "center", behavior: "smooth" });
  }, [chk?.text]);
  const checkNow = async () => {
    setChecking(true);
    setInstallFallback(false);
    setChk({ text: "Checking for an update…" });
    try {
      await api("update/check", { body: {} });
      let u: any = await api("update");
      const norm = (x: any) => String(x ?? "").toLowerCase().replace(/[^a-z]/g, "");
      for (let i = 0; i < 900 && (u?.state === "checking" || u?.state === "downloading"); i++) {
        setChk({ text: u.state === "downloading" ? `Downloading ${u.available ?? "the update"}…` : "Checking for an update…" });
        await new Promise((r) => setTimeout(r, 2000));
        u = await api("update");
      }
      reloadUpd();
      const st = norm(u?.state);
      if (st === "ready" && u.available) {
        setChk({ text: `Installing ${u.available}. DanDroid restarts in a moment.` });
        try {
          await api("update/apply", { body: {} });
        } catch (e) {
          setInstallFallback(true);
          setChk({ text: `Couldn’t install ${u.available}: ${(e as Error).message}. Try again in a minute, or tap Install below.`, error: true });
        }
      } else if (st === "uptodate" || st === "idle" || st === "current") {
        setChk({ text: `You're up to date (engine ${u?.engineVersion ?? "?"}).` });
      } else if (st.includes("needsapp") || u?.appUpdate) {
        setChk({ text: `${u?.message || "A new app version is needed."} Install the new app version first.`, error: true });
      } else {
        setChk({ text: `${u?.message || `Update status: ${u?.state ?? "unknown"}.`} Try again in a minute.`, error: true });
      }
    } catch (e) {
      setChk({ text: `Couldn’t check for updates: ${(e as Error).message}. Try again in a minute.`, error: true });
    } finally {
      setChecking(false);
    }
  };
  useEffect(() => {
    const t = setInterval(() => (reloadTs(), reloadUpd()), 5000);
    return () => clearInterval(t);
  }, []);
  if (!s) return <p class="muted">Loading…</p>;
  return (
    <>
      <NotificationReading />
      <div class="section">
        <h2>Keep working in the background</h2>
        <p class="help">So bots keep running while you use other apps or the screen is off. On Xiaomi/POCO (HyperOS) all three matter.</p>
        <div class="toggle">
          <span>Battery: no restrictions {sys?.ignoringBatteryOptimizations ? <span class="pill ok">done</span> : <span class="pill warn">needed</span>}</span>
          <button class="btn secondary small" onClick={run(async () => (await api("system/battery", { body: {} }), setTimeout(reloadSys, 4000)))}>
            Open
          </button>
        </div>
        <div class="toggle">
          <span>Autostart (HyperOS)</span>
          <button class="btn secondary small" onClick={run(async () => api("system/autostart", { body: {} }))}>
            Open
          </button>
        </div>
        <div class="toggle">
          <span>Notifications {sys?.notificationsAllowed ? <span class="pill ok">on</span> : <span class="pill warn">off</span>}</span>
          <button class="btn secondary small" onClick={run(async () => (await api("system/notifications", { body: {} }), setTimeout(reloadSys, 4000)))}>
            Open
          </button>
        </div>
        <p class="help">Tip: also lock DanDroid in Recent apps (pull the card down → lock icon).</p>
      </div>
      <LocationSection />
      <div class="section">
        <h2>Tailscale (built in)</h2>
        <p class="help">
          DanDroid joins your tailnet by itself — you never need to open the Tailscale app. Create an auth key at <a href="https://login.tailscale.com/admin/settings/keys" target="_blank">Tailscale → Settings → Keys</a> (tick "Reusable"), paste it once.
        </p>
        <div class="toggle">
          <span>
            Status: <strong>{ts?.state ?? "…"}</strong> {ts?.ips?.length ? `· ${ts.ips[0]}` : ""} {ts?.dns_name ? `· ${ts.dns_name}` : ""}
          </span>
        </div>
        {ts?.auth_url ? (
          <p>
            Needs sign-in: <a href={ts.auth_url} target="_blank">open Tailscale login</a>
          </p>
        ) : null}
        <div class="field">
          <label>Auth key {s.tailscale.hasAuthKey ? "(saved)" : ""}</label>
          <input type="password" value={authKey} onInput={(e) => setAuthKey(val(e))} placeholder={s.tailscale.hasAuthKey ? "••••••" : "tskey-auth-…"} />
        </div>
        <div class="field">
          <label>Name on your tailnet</label>
          <input value={host || s.tailscale.hostname} onInput={(e) => setHost(val(e))} />
        </div>
        <div class="inline">
          <button class="btn" onClick={run(async () => (await api("tailscale", { method: "PUT", body: { enabled: true, hostname: host || s.tailscale.hostname, ...(authKey ? { authKey } : {}) } }), setAuthKey(""), reloadS(), reloadTs()), "Tailscale starting")}>
            {s.tailscale.enabled ? "Save" : "Turn on"}
          </button>
          {s.tailscale.enabled ? (
            <button class="btn secondary" onClick={run(async () => (await api("tailscale", { method: "PUT", body: { enabled: false } }), reloadS(), reloadTs()))}>
              Turn off
            </button>
          ) : null}
        </div>
        {ts?.peers?.length ? (
          <>
            <p class="help" style={{ marginTop: 10 }}>
              Your devices:
            </p>
            {ts.peers.map((p: any) => (
              <div class="muted" style={{ fontSize: 13 }}>
                {p.online ? "🟢" : "⚪"} {p.name} · {p.os} · {p.ips?.[0]}
              </div>
            ))}
          </>
        ) : null}
      </div>
      <div class="section">
        <h2>Updates</h2>
        <div ref={statusRef}>
          {chk ? (
            chk.error ? (
              <div class="callout" role="alert">{chk.text}</div>
            ) : (
              <div class="callout" role="status">{chk.text}</div>
            )
          ) : null}
        </div>
        <p class="help">DanDroid updates itself in the background: new screens and features arrive without reinstalling. A new app file is only needed for rare core changes, and you'd get a one-tap prompt.</p>
        <div class="muted" style={{ fontSize: 13 }}>
          App {upd?.apkVersion ?? "?"} · Engine {upd?.engineVersion ?? "?"} · {upd?.state ?? ""} {upd?.lastChecked ? `· checked ${new Date(upd.lastChecked).toLocaleString()}` : ""}
          {updateError ? <div role="status">Couldn’t load update status. Try again in a moment.</div> : null}
          {upd?.message ? <div>{upd.message}</div> : null}
          {upd?.appUpdate ? (
            <div>
              📦 App update: {upd.appUpdate.replace(/ Get it from \S+$/, "")}{" "}
              {/https:\/\/\S+\.apk/.test(upd.appUpdate) ? <a href={upd.appUpdate.match(/https:\/\/\S+\.apk/)![0]} target="_blank" rel="noopener">Download the app</a> : null}
            </div>
          ) : null}
        </div>
        <div class="inline" style={{ marginTop: 8 }}>
          <button class="btn secondary" disabled={checking || upd?.state === "checking" || upd?.state === "downloading"} onClick={checkNow}>
            Check now
          </button>
          {installFallback && upd?.state === "ready" && upd.available ? (
            <button class="btn" onClick={run(async () => api("update/apply", { body: {} }), "Updating — the app will refresh")}>
              Install {upd.available}
            </button>
          ) : null}
        </div>
      </div>
      <Versions v={upd?.versions} onDone={reloadUpd} />
    </>
  );
}

// ---------------- Location ----------------
function LocationSection() {
  const [l, reload] = useLoad<any>("location");
  const state: Record<string, string> = { granted: "allowed", denied: "not allowed", permanently_denied: "blocked in Android settings", not_requested: "not asked yet", unavailable: "unavailable" };
  return (
    <div class="section">
      <h2>Location</h2>
      <p class="help">
        Bots can ask for your location for one task at a time (e.g. "leave-now" reminders). You approve each request (or "always allow" for a bot), a banner at the top shows who asked, and only a single position is taken — no tracking, nothing kept except who asked and when.
      </p>
      <div class="toggle">
        <span>
          Android permission: <span class={`pill ${l?.permission === "granted" ? "ok" : "warn"}`}>{state[l?.permission] ?? "…"}</span>
        </span>
        {l?.permission !== "granted" ? (
          <button class="btn secondary small" onClick={run(async () => (await api(`system/${l?.permission === "permanently_denied" ? "app" : "location"}`, { body: {} }), setTimeout(reload, 5000)))}>
            {l?.permission === "permanently_denied" ? "Open app settings" : "Allow"}
          </button>
        ) : (
          <button class="btn secondary small" onClick={run(async () => api("system/app", { body: {} }))}>
            Change
          </button>
        )}
      </div>
      {l?.recent?.length ? (
        <>
          <p class="help" style={{ marginTop: ".5rem" }}>
            Recent use:
          </p>
          {l.recent.slice(0, 8).map((u: any) => (
            <div class="muted" style={{ fontSize: ".8rem" }}>
              {new Date(u.at).toLocaleString()} · {u.requester} · {u.outcome}
            </div>
          ))}
        </>
      ) : null}
    </div>
  );
}

// ---------------- Website & devices ----------------
export function Qr({ text }: { text: string }) {
  const q = qrcode(0, "M");
  q.addData(text);
  q.make();
  return <div class="qr" dangerouslySetInnerHTML={{ __html: q.createSvgTag({ cellSize: 6, margin: 2, scalable: true }) }} />;
}

function WebsiteTab() {
  const [s, reloadS] = useLoad<any>("settings");
  const [devices, reloadD] = useLoad<any[]>("devices");
  const [relay, setRelay] = useState("");
  const [pw, setPw] = useState("");
  const [code, setCode] = useState("");
  const [linking, setLinking] = useState(false);
  const [linkMsg, setLinkMsg] = useState("");
  const link = async (text: string) => {
    setLinking(true);
    setLinkMsg("Linking…");
    try {
      await api("pair/link", { body: { text } });
      setLinkMsg("✅ Linked — the PC is opening DanDroid. Enter your website password there.");
      setCode("");
      setTimeout(reloadD, 4000);
    } catch (e) {
      setLinkMsg(`⚠️ ${(e as Error).message}`);
    }
    setLinking(false);
  };
  const scan = () => {
    (window as any).mausdroidScan = (text: string | null, error: string | null) => {
      delete (window as any).mausdroidScan;
      if (error) setLinkMsg(`⚠️ ${error}`);
      else if (text) void link(text);
    };
    if (!(window as any).MausDroidShell.scanQr()) setLinkMsg("⚠️ The scanner isn't available on this phone — type the code instead.");
  };
  if (!s) return <p class="muted">Loading…</p>;
  return (
    <>
      <div class="section">
        <h2>Always-on website</h2>
        <p class="help">
          Control your bots from any browser. Uses a free Cloudflare Worker you deploy once (instructions in the DanDroid repo: <code>relay/README.md</code>). The website only passes messages to your phone; your data stays on the phone, and every device must be linked from this phone and know your password.
        </p>
        <div class="field">
          <label>Website address (your Worker URL)</label>
          <input value={relay || s.website.relayUrl || ""} onInput={(e) => setRelay(val(e))} placeholder="https://mausdroid-relay.yourname.workers.dev" />
        </div>
        <div class="field">
          <label>Website password {s.website.passwordSet ? "(set — type to change)" : ""}</label>
          <input type="password" value={pw} onInput={(e) => setPw(val(e))} placeholder="At least 8 characters" autocomplete="new-password" />
        </div>
        <div class="inline">
          <button class="btn" onClick={run(async () => (await api("website", { method: "PUT", body: { relayUrl: relay || s.website.relayUrl, enabled: true, ...(pw ? { password: pw } : {}) } }), setPw(""), reloadS()), "Website on")}>
            {s.website.enabled ? "Save" : "Turn on"}
          </button>
          {s.website.enabled ? (
            <button class="btn secondary" onClick={run(async () => (await api("website", { method: "PUT", body: { enabled: false } }), reloadS()))}>
              Turn off
            </button>
          ) : null}
        </div>
      </div>
      <div class="section">
        <h2>Link a PC or tablet</h2>
        {s.website.enabled && s.website.relayUrl ? (
          <>
            <ol class="help" style={{ paddingLeft: "1.1rem" }}>
              <li>
                On the PC or tablet, open <b style={{ wordBreak: "break-all" }}>{s.website.relayUrl}</b> — it shows a QR code.
              </li>
              <li>Scan it here. That device opens your DanDroid and asks for your password.</li>
            </ol>
            {(window as any).MausDroidShell?.scanQr ? (
              <button class="btn" disabled={!s.website.passwordSet || linking} onClick={scan}>
                📷 Scan the QR on your PC
              </button>
            ) : null}
            <div class="inline" style={{ marginTop: ".6rem" }}>
              <input value={code} onInput={(e) => setCode(val(e))} placeholder="Or type its code, e.g. ABCD-2345" style={{ maxWidth: "15rem" }} autocapitalize="characters" />
              <button class="btn secondary" disabled={!s.website.passwordSet || linking || code.replace(/[\s-]/g, "").length < 8} onClick={() => link(code)}>
                Link
              </button>
            </div>
            {!s.website.passwordSet ? <p class="help">Set a website password first.</p> : null}
            {linkMsg ? <p class="help">{linkMsg}</p> : null}
          </>
        ) : (
          <p class="help">Turn on the website above first.</p>
        )}
      </div>
      <div class="section">
        <h2>Linked devices</h2>
        {devices?.length ? (
          devices.map((d) => (
            <div class="toggle">
              <span>
                {d.name}
                <br />
                <span class="muted" style={{ fontSize: 12 }}>
                  added {new Date(d.createdAt).toLocaleDateString()} {d.lastSeenAt ? `· last used ${new Date(d.lastSeenAt).toLocaleString()}` : ""}
                </span>
              </span>
              <button class="btn secondary small" onClick={run(async () => (await api(`devices/${d.id}`, { method: "DELETE" }), reloadD()), "Removed")}>
                Remove
              </button>
            </div>
          ))
        ) : (
          <p class="muted">None.</p>
        )}
      </div>
    </>
  );
}

// ---------------- Voice & assistant ----------------
// Kokoro voice names: first letter = accent, second = gender (e.g. "bf_emma" = British female).
const KOKORO_ACCENT: Record<string, string> = { a: "American", b: "British", e: "Spanish", f: "French", h: "Hindi", i: "Italian", j: "Japanese", p: "Portuguese", z: "Mandarin" };
export function voiceLabel(v: { name: string; locale?: string; network?: boolean }) {
  const k = v.name.match(/^([abefhijpz])([fm])_([a-z]+)$/i);
  if (k) return `${k[3][0].toUpperCase()}${k[3].slice(1)} — ${KOKORO_ACCENT[k[1].toLowerCase()] ?? ""} ${k[2].toLowerCase() === "f" ? "female" : "male"}`;
  return `${v.name}${v.locale ? ` (${v.locale})` : ""}${v.network ? " · needs internet" : ""}`;
}

/** Voice engine (Google, Samsung, Kokoro…), voice and pitch. */
function VoicePicker({ s, save }: { s: any; save: (b: object) => void }) {
  const [engines, setEngines] = useState<{ name: string; label: string }[] | null>(null);
  const [voices, setVoices] = useState<any[] | null>(null);
  const [err, setErr] = useState("");
  const engine = s.voice?.ttsEngine ?? "";
  useEffect(() => {
    api("voice/engines").then((r) => setEngines(r.engines ?? [])).catch((e) => setErr((e as Error).message));
  }, []);
  useEffect(() => {
    setVoices(null);
    api("voice/voices", { body: { engine } }).then((r) => setVoices(r.voices ?? [])).catch(() => setVoices([]));
  }, [engine]);
  if (err) return <p class="help">Voice choices need the Android app.</p>;
  const usable = (voices ?? []).filter((v) => !v.notInstalled);
  const lang = (navigator.language || "en").slice(0, 2);
  const sorted = [...usable].sort((a, b) => Number(!String(a.locale).startsWith(lang)) - Number(!String(b.locale).startsWith(lang)) || voiceLabel(a).localeCompare(voiceLabel(b)));
  return (
    <>
      <div class="field">
        <label>Voice engine</label>
        <select value={engine} onChange={(e) => save({ ttsEngine: val(e), voiceName: "" })}>
          <option value="">Phone default</option>
          {(engines ?? []).map((x) => (
            <option value={x.name}>{x.label}</option>
          ))}
        </select>
        <p class="help">DanDroid's on-phone voices appear here once downloaded (see “On-phone voice”). Other engines appear if their app is installed as a voice engine (Settings → Accessibility → Text-to-speech on the phone).</p>
      </div>
      <div class="field">
        <label>Voice (style, accent, gender)</label>
        <select value={s.voice?.voiceName ?? ""} onChange={(e) => save({ voiceName: val(e) })} disabled={!voices}>
          <option value="">{voices ? "Engine default" : "Loading voices…"}</option>
          {sorted.map((v) => (
            <option value={v.name}>{voiceLabel(v)}</option>
          ))}
        </select>
        {(() => {
          // A voice for another language reads English with the wrong sounds (garbled speech).
          const chosen = usable.find((v) => v.name === s.voice?.voiceName);
          return chosen?.locale && !String(chosen.locale).toLowerCase().startsWith(lang) ? (
            <p class="help" style={{ color: "var(--warn)" }}>
              ⚠️ This voice speaks {chosen.locale}, not your phone's language, so English may sound garbled. Pick a voice marked {lang}-….
            </p>
          ) : null;
        })()}
      </div>
      <div class="field">
        <label>Pitch: {Math.round((s.voice?.pitch ?? 1) * 100)}%</label>
        <input type="range" min="0.6" max="1.6" step="0.1" value={s.voice?.pitch ?? 1} onChange={(e) => save({ pitch: Number(val(e)) })} />
      </div>
    </>
  );
}

/** The newer speech features: Phonon, phrase-by-phrase delivery, reactions, smart waiting, interrupting, hold. */
function NaturalSpeech({ s, save }: { s: any; save: (b: object) => void }) {
  const [engines, setEngines] = useState<{ name: string; label: string }[] | null>(null);
  useEffect(() => {
    api("voice/engines").then((r) => setEngines(r.engines ?? [])).catch(() => setEngines([]));
  }, []);
  const sp = { natural: true, reactions: true, smartWaiting: true, beat: "normal", interruptByVoice: true, holdByVoice: true, delegate: true, humanStyle: true, naturalConversation: false, responseLength: "adaptive", expressiveness: "balanced", emotionalDelivery: true, naturalPauses: true, ...(s.voice?.speech ?? {}) };
  const set = (patch: object) => save({ speech: { ...sp, ...patch } });
  const phonon = (engines ?? []).find((e) => /phonon/i.test(`${e.name} ${e.label}`));
  const usingPhonon = Boolean(phonon && s.voice?.ttsEngine === phonon.name);
  const row = (key: keyof typeof sp, label: string, help: string) => (
    <label class="toggle" style={{ alignItems: "flex-start" }}>
      <span>
        {label}
        <br />
        <span class="help">{help}</span>
      </span>
      <input type="checkbox" checked={Boolean(sp[key])} onChange={() => set({ [key]: !sp[key] })} />
    </label>
  );
  return (
    <div class="section">
      <h2>Natural speech</h2>
      {engines === null ? null : phonon ? (
        <div class="toggle">
          <span>
            Phonon voice engine {usingPhonon ? <span class="pill ok">in use</span> : <span class="pill warn">installed, not in use</span>}
          </span>
          {!usingPhonon ? (
            <button class="btn small" onClick={() => save({ ttsEngine: phonon.name, voiceName: "" })}>
              Use Phonon
            </button>
          ) : null}
        </div>
      ) : (
        <p class="help">Phonon isn't installed as a voice engine on this phone. Install the Phonon TTS app, import the Phonon 31M model, then choose it here.</p>
      )}
      {engines && engines.length > 1 ? (
        <div class="field">
          <label>Compare voices</label>
          <p class="help">The same sample in each voice engine on this phone. Pick the one that sounds most like a real person.</p>
          {engines.map((x) => (
            <div class="toggle">
              <span>
                {x.label} {s.voice?.ttsEngine === x.name ? <span class="pill ok">in use</span> : null}
              </span>
              <span class="inline" style={{ gap: ".4rem" }}>
                <button class="btn secondary small" onClick={() => void api("voice/sample", { body: { engine: x.name } })}>
                  ▶ Play
                </button>
                {s.voice?.ttsEngine !== x.name ? (
                  <button class="btn small" onClick={() => save({ ttsEngine: x.name, voiceName: "" })}>
                    Use
                  </button>
                ) : null}
              </span>
            </div>
          ))}
        </div>
      ) : null}
      {row("humanStyle", "Human-sounding replies", "Every bot writes and speaks like a warm, direct person: no filler or fake empathy, matches your mood, has a view when you ask. Lists and steps only when they help. (Based on the Humanizer and behuman guides.)")}
      {row("natural", "Natural delivery", "Speaks phrase by phrase as replies arrive, with small changes in speed and pitch, and pauses where a person would pause. Calls, read-aloud replies and the assistant.")}
      {row("reactions", "Expressive sounds", "Now and then, like a person: “mm-hmm”, a short laugh, a sigh or a breath, written by the AI where they fit and made in the same voice.")}
      {row("smartWaiting", "Wait when I pause mid-thought", "On calls, “the other thing is…” keeps listening instead of answering.")}
      <div class="field">
        <label>Pause before answering (and how long it waits through your pauses)</label>
        <div class="seg">
          {(
            [
              ["quick", "Quick"],
              ["normal", "Natural"],
              ["relaxed", "Relaxed"],
            ] as const
          ).map(([k, label]) => (
            <button class={sp.beat === k ? "on" : ""} onClick={() => set({ beat: k })} disabled={!sp.smartWaiting}>
              {label}
            </button>
          ))}
        </div>
      </div>
      {row("interruptByVoice", "Interrupt by talking", "On calls, just start talking: it stops at once and hears you from your first word. “Yeah” or “go on” lets it carry on; “wait, wait” stops it; it knows exactly what you'd heard.")}
      {row("delegate", "“Let me check” and keep working", "On calls, slow jobs (email, calendar, research) get a quick “let me check”, a short progress update now and then, and keep running while you talk. Say “cancel that” to stop one.")}
      {row("holdByVoice", "“Hold on a sec”", "Puts the call on hold. It then listens on the phone only for the bot's name: “Maus, continue” or “Maus, what about…”. Side conversations stay private.")}
      <details class="field" open={Boolean(sp.naturalConversation)}>
        <summary>Natural conversation (new)</summary>
        {row("naturalConversation", "Natural conversation on calls", "Replies fit what you said (a quick “okay thanks” gets a few words; a real question gets an answer first), fuller phrases that suit the on-phone voice, short pauses between them, and light tones. Off = calls as before.")}
        <div class="field">
          <label>Reply length</label>
          <div class="seg">
            {(
              [
                ["brief", "Brief"],
                ["adaptive", "Adaptive"],
                ["detailed", "Detailed"],
              ] as const
            ).map(([k, label]) => (
              <button class={sp.responseLength === k ? "on" : ""} onClick={() => set({ responseLength: k })} disabled={!sp.naturalConversation}>
                {label}
              </button>
            ))}
          </div>
          <p class="help">Adaptive: by what you said. Brief: always short. Detailed: longer answers when a question needs it.</p>
        </div>
        <div class="field">
          <label>Expressiveness</label>
          <div class="seg">
            {(
              [
                ["subtle", "Subtle"],
                ["balanced", "Balanced"],
                ["expressive", "Expressive"],
              ] as const
            ).map(([k, label]) => (
              <button class={sp.expressiveness === k ? "on" : ""} onClick={() => set({ expressiveness: k })} disabled={!sp.naturalConversation}>
                {label}
              </button>
            ))}
          </div>
          <p class="help">How strong tones are. Tones are small changes in speed and pitch added afterwards (the voice itself has no emotion setting). Laughs only on Expressive.</p>
        </div>
        {sp.naturalConversation ? row("emotionalDelivery", "Tones", "Warm, gentle, curious, reassuring and so on, where they fit. Off = an even delivery.") : null}
        {sp.naturalConversation ? row("naturalPauses", "Natural pauses", "A short silence between phrases: a little after a sentence, less after a comma, more at a new topic. Follows “Pause before answering”.") : null}
      </details>
    </div>
  );
}

/** Which speech service listens (the phone's default can be an assistant app that won't take dictation). */
function SpeechService({ s, save }: { s: any; save: (b: object) => void }) {
  const [r, setR] = useState<{ services: { component: string; package: string; label: string }[]; phoneDefault: string; inUse: string } | null>(null);
  useEffect(() => {
    api("voice/recognizers").then(setR).catch(() => setR(null));
  }, []);
  if (!r) return null;
  const nameOf = (c: string) => r.services.find((x) => x.component === c || c.startsWith(`${x.package}/`))?.label ?? (c ? c.split("/")[0] : "");
  return (
    <div class="field" style={{ marginTop: ".6rem" }}>
      <label>Speech recognition</label>
      <select value={s.voice?.recognizer ?? ""} onChange={(e) => save({ recognizer: val(e) })}>
        <option value="">Automatic (Google first)</option>
        {r.services.map((x) => (
          <option value={x.component}>{x.label}</option>
        ))}
      </select>
      <p class="help">
        Your phone's default speech service is {nameOf(r.phoneDefault) || "not set"}
        {r.inUse ? `; DanDroid last used ${nameOf(r.inUse)}` : ""}. Assistant apps (e.g. Grok) often refuse to listen for other apps, so Automatic tries Google's first. Calls also use on-device recognition after you interrupt and while on hold.
      </p>
    </div>
  );
}

/** DanDroid checks its own voice offline against your success criteria; Improver uses the results. */
/** How to say names the voice gets wrong: "Odette" → "Oh-DET". Spoken only; the text keeps the real spelling. */
function Pronunciations({ s, save }: { s: any; save: (b: object) => void }) {
  const list: { from: string; to: string }[] = s.voice?.pronunciations ?? [];
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const put = (next: { from: string; to: string }[]) => save({ pronunciations: next });
  return (
    <div class="field" style={{ marginTop: ".6rem" }}>
      <label>Pronunciations</label>
      <p class="help">For names and words the voice says wrong. Write how it should sound, e.g. Odette → Oh-DET. Only the voice uses this; chats and transcripts keep the real spelling. Improver suggests these when the voice checks keep mishearing a word.</p>
      {list.map((p) => (
        <div class="toggle">
          <span>
            {p.from} → <em>{p.to}</em>
          </span>
          <span class="inline" style={{ gap: ".4rem" }}>
            <button class="btn secondary small" onClick={() => void api("voice/sample", { body: { text: p.from } })}>
              ▶
            </button>
            <button class="btn secondary small" onClick={() => put(list.filter((x) => x !== p))}>
              Remove
            </button>
          </span>
        </div>
      ))}
      <div class="inline" style={{ gap: ".4rem", flexWrap: "wrap" }}>
        <input placeholder="Word (e.g. Odette)" value={from} onInput={(e) => setFrom((e.target as HTMLInputElement).value)} style={{ width: "9rem" }} />
        <input placeholder="Say it as (e.g. Oh-DET)" value={to} onInput={(e) => setTo((e.target as HTMLInputElement).value)} style={{ width: "9rem" }} />
        <button
          class="btn small"
          disabled={!from.trim() || !to.trim()}
          onClick={() => {
            put([...list.filter((x) => x.from.toLowerCase() !== from.trim().toLowerCase()), { from: from.trim(), to: to.trim() }]);
            setFrom("");
            setTo("");
          }}
        >
          Add
        </button>
      </div>
    </div>
  );
}

function VoiceQuality({ save }: { save: (b: object) => void }) {
  const [d, setD] = useState<any | null>(null);
  const [busy, setBusy] = useState("");
  const [ranked, setRanked] = useState<any[] | null>(null);
  const load = () => void api("voice/checks").then(setD).catch(() => setD(null));
  useEffect(load, []);
  if (!d) return null;
  const c = d.criteria;
  const setC = (patch: object) => void api("voice/criteria", { method: "PUT", body: patch }).then(load);
  const pct = (x?: number) => (x === undefined || x === null ? "—" : `${Math.round(x * 100)}%`);
  const go = async (what: "check" | "audition") => {
    setBusy(what === "check" ? "Checking…" : "Trying each voice… (about a minute)");
    try {
      if (what === "check") await api("voice/check", { body: {} });
      else setRanked(await api("voice/audition", { body: {} }));
      load();
    } catch (e) {
      alert((e as Error).message);
    } finally {
      setBusy("");
    }
  };
  const num = (k: string, label: string, step: number, scale = 1) => (
    <label style={{ fontSize: ".85rem" }}>
      {label}{" "}
      <input type="number" step={step} style={{ width: "5.2rem" }} value={Math.round(c[k] * scale * 100) / 100} onChange={(e) => setC({ [k]: Number((e.target as HTMLInputElement).value) / scale })} />
    </label>
  );
  const row = (r: any) => (
    <div class="toggle" style={{ alignItems: "flex-start" }}>
      <span style={{ flex: 1 }}>
        {r.pass ? "✅" : "⚠️"} <strong>{r.kind}</strong> {r.voice ? <span class="muted">· {r.voice}</span> : null} {r.rate ? <span class="muted">· {Math.round(r.rate * 100)}%</span> : null}
        <br />
        <span class="help">
          {r.clarity !== undefined ? `clarity ${pct(r.clarity)} ` : ""}
          {r.wps ? `· ${r.wps} words/s ` : ""}
          {r.firstAudioMs !== undefined ? `· first audio ${r.firstAudioMs} ms ` : ""}
          {r.interruptMs !== undefined ? `· interrupt ${r.interruptMs} ms ` : ""}
          {r.notes?.length ? `· ${r.notes.join(" ")} ` : ""}
          {r.problems?.length ? `— ${r.problems.join("; ")}` : ""}
          {r.heard && !r.pass ? ` — heard: “${r.heard}”` : ""}
          {r.missed?.length ? ` — misheard: ${r.missed.join(", ")}` : ""}
        </span>
      </span>
    </div>
  );
  return (
    <div class="section">
      <h2>Voice quality</h2>
      <p class="help">DanDroid checks its own voice offline: it speaks test sentences silently, the phone's on-device recognizer listens, and it compares what was heard with what it meant to say. Podcasts and calls are checked too. Each night Improver reviews the results and suggests a fix (another voice, a different speed) if they fall short — you approve it.</p>
      <div class="inline" style={{ gap: ".6rem", flexWrap: "wrap" }}>
        {num("clarity", "Clarity ≥ %", 1, 100)}
        {num("minWps", "Speed from", 0.1)}
        {num("maxWps", "to (words/s)", 0.1)}
        {num("firstAudioMs", "First audio ≤ ms", 50)}
        {num("interruptMs", "Interrupt ≤ ms", 10)}
      </div>
      <p class="help">
        Last 7 days: {d.summary.checks ? `${d.summary.passing} of ${d.summary.checks} checks passed · clarity ${pct(d.summary.averages.clarity ?? undefined)} · ${d.summary.averages.wordsPerSecond ?? "—"} words/s` : "no checks yet"}
      </p>
      <div class="inline" style={{ gap: ".5rem" }}>
        <button class="btn small" disabled={Boolean(busy)} onClick={() => go("check")}>
          Check now
        </button>
        <button class="btn secondary small" disabled={Boolean(busy)} onClick={() => go("audition")}>
          Find the best voice
        </button>
        {busy ? <span class="muted">{busy}</span> : null}
      </div>
      {ranked ? (
        <div style={{ marginTop: ".5rem" }}>
          <p class="help">Best first:</p>
          {ranked.map((r) => (
            <div class="toggle">
              <span>
                {r.pass ? "✅" : "⚠️"} {r.voice || "engine default"} · {Math.round((r.rate ?? 1) * 100)}% · {r.error ? `couldn't be checked — ${r.error}` : `clarity ${pct(r.clarity)}`} {r.wps ? `· ${r.wps} w/s` : ""}
              </span>
              <button class="btn small" onClick={() => save({ voiceName: r.voice ?? "", rate: r.rate ?? 1 })}>
                Use
              </button>
            </div>
          ))}
        </div>
      ) : null}
      {d.results.length ? <div style={{ marginTop: ".5rem" }}>{d.results.slice(0, 6).map(row)}</div> : null}
    </div>
  );
}

/** DanDroid's own on-phone speech recognition and voices (sherpa-onnx): free, private, offline. Off by default. */
function OnPhoneVoice({ s, reloadSettings }: { s: any; reloadSettings: () => void }) {
  const [st, reload] = useLoad<any>("local-voice");
  useEffect(() => {
    const t = setInterval(reload, 2000);
    // The phone's file picker answers here with the chosen files (content:// links).
    (window as any).mausdroidVoicePicked = (uris: string[] | null, error: string | null) => {
      if (error) return alert(error);
      if (!uris?.length) return;
      run(async () => {
        const r: any = await api("local-voice/import", { method: "POST", body: { uris } });
        reload();
        const notes = [...(r?.skipped ?? [])];
        if (r?.needsVoiceDetection) notes.push("Speech recognition also needs silero_vad.onnx. Load that file too.");
        if (notes.length) alert(notes.join("\n\n"));
      }, "Copying the voice files into DanDroid")();
    };
    return () => {
      clearInterval(t);
      delete (window as any).mausdroidVoicePicked;
    };
  }, []);
  if (!st) return null;
  const mb = (b?: number) => (b ? `${Math.round(b / 1e6)} MB` : "?");
  const post = (path: string, body: object = {}, ok?: string) => run(async () => (await api(`local-voice/${path}`, { method: "POST", body }), reload(), reloadSettings()), ok)();
  const saveVoice = (body: object, ok?: string) => run(async () => (await api("settings/voice", { method: "PUT", body }), reload(), reloadSettings()), ok)();
  const model = (id: string) => (st.models ?? []).find((m: any) => m.id === id);
  const engineOf: Record<string, string> = { "kokoro-en": "dandroid-kokoro", "kitten-nano-en": "dandroid-kitten", "piper-amy": "dandroid-piper" };
  const row = (id: string, extra: any) => {
    const m = model(id);
    if (!m) return null;
    return (
      <div class="row-detail" style={{ padding: ".4rem 0", borderTop: "1px solid var(--line, #8883)" }}>
        <div><b>{m.label}</b> <span class="muted">{mb(m.bytes)}</span></div>
        {m.error ? <div class="help">Last download failed: {m.error}</div> : null}
        {st.download?.id === id ? (
          <span>{st.download.total > 0 ? `${Math.floor((100 * st.download.done) / st.download.total)}%` : mb(st.download.done)} <button class="btn" onClick={() => post("cancel")}>Cancel</button></span>
        ) : m.installed ? (
          <>
            {extra}{" "}
            <button class="btn" onClick={() => confirm(`Delete ${m.label}?`) && post("delete", { id })}>Delete</button>
          </>
        ) : (
          <button class="btn" disabled={Boolean(st.download)} onClick={() => post("download", { id }, "Downloading on the phone")}>Download</button>
        )}
      </div>
    );
  };
  const listening = s.voice?.listenEngine === "local";
  return (
    <div class="section">
      <h2>On-phone voice</h2>
      <p class="help">DanDroid's own speech recognition and voices, running on this phone: free, private and offline. If one has a problem, the phone's own speech takes over by itself. Download on Wi-Fi.</p>
      {!st.available ? (
        <p class="muted">{st.error ?? "Update the DanDroid app to get on-phone voice."}</p>
      ) : !st.library ? (
        <p class="muted">This app version has no on-phone speech library. Update the app.</p>
      ) : (
        <>
          {(window as any).MausDroidShell?.pickVoiceFiles ? (
            <p>
              <button class="btn" disabled={Boolean(st.download)} onClick={() => (window as any).MausDroidShell.pickVoiceFiles()}>Load voice files from this phone</button>
              <span class="help" style={{ display: "block" }}>For files you downloaded elsewhere and copied over. Pick one or more, exactly as downloaded (don't unzip them). Speech recognition needs both the Moonshine file and silero_vad.onnx.</span>
            </p>
          ) : null}
          <div class="ov-list"><span>Listening with</span><strong>{listening ? "On-phone recognizer" : "The phone's speech service"}</strong></div>
          {st.lastListenError ? <p class="help">Last on-phone listening problem: {st.lastListenError}</p> : null}
          {row(
            "moonshine-tiny-en",
            listening ? (
              <button class="btn" onClick={() => saveVoice({ listenEngine: "phone" }, "Using the phone's recognizer")}>Use the phone's instead</button>
            ) : (
              <button class="btn primary" disabled={!st.listenReady} onClick={() => saveVoice({ listenEngine: "local" }, "Listening on the phone")}>Use for listening</button>
            ),
          )}
          <p class="help">English only. It hears the whole sentence once you stop talking (no words appear while you talk).</p>
          <div class="ov-list" style={{ marginTop: ".6rem" }}><span>Speaking with</span><strong>{(st.engines ?? []).find((e: any) => e.name === s.voice?.ttsEngine)?.label ?? "Another voice (see Voice below)"}</strong></div>
          {st.lastSpeakError ? <p class="help">Last on-phone voice problem: {st.lastSpeakError}</p> : null}
          {["kokoro-en", "kitten-nano-en", "piper-amy"].map((id) =>
            row(
              id,
              s.voice?.ttsEngine === engineOf[id] ? (
                <span class="muted">In use (pick the voice under Voice below)</span>
              ) : (
                <button class="btn primary" onClick={() => saveVoice({ ttsEngine: engineOf[id], voiceName: "" }, "Voice changed")}>Use this voice</button>
              ),
            ),
          )}
        </>
      )}
    </div>
  );
}

function VoiceTab({ bots }: { bots: Bot[] }) {
  const [s, reload] = useLoad<any>("settings");
  const [sys, reloadSys] = useLoad<any>("system");
  useEffect(() => {
    const t = setInterval(reloadSys, 4000);
    return () => clearInterval(t);
  }, []);
  if (!s) return <p class="muted">Loading…</p>;
  const save = (body: object) => run(async () => (await api("settings/voice", { method: "PUT", body }), reload()));
  const visible = bots.filter((b) => !b.hidden);
  const fallback = visible.find((b) => b.pinned) ?? visible[0];
  return (
    <>
      <div class="section">
        <h2>Digital assistant</h2>
        <p class="help">Use DanDroid instead of Google Assistant or ChatGPT: long-press the home button (or hold power), and your chosen bot listens straight away and answers out loud.</p>
        <div class="toggle">
          <span>DanDroid is your assistant {sys?.isDefaultAssistant ? <span class="pill ok">yes</span> : <span class="pill warn">not yet</span>}</span>
          <button class="btn secondary small" onClick={run(async () => api("system/assistant", { body: {} }))}>
            {sys?.isDefaultAssistant ? "Change" : "Set up"}
          </button>
        </div>
        {!sys?.isDefaultAssistant ? <p class="help">In the screen that opens, choose “Digital assistant app” (or “Default assistant”) → DanDroid.</p> : null}
        <div class="toggle">
          <span>Microphone {sys?.microphoneAllowed ? <span class="pill ok">allowed</span> : <span class="pill warn">needed</span>}</span>
          {!sys?.microphoneAllowed ? (
            <button class="btn secondary small" onClick={run(async () => api("system/microphone", { body: {} }))}>
              Allow
            </button>
          ) : null}
        </div>
        <SpeechService s={s} save={(b) => save(b)()} />
        <div class="field" style={{ marginTop: ".6rem" }}>
          <label>Which bot answers</label>
          <select value={s.assistant?.botId ?? ""} onChange={(e) => save({ assistantBotId: val(e) || null })()}>
            <option value="">{fallback ? `${fallback.emoji} ${fallback.name} (pinned bot)` : "Your first bot"}</option>
            {visible.map((b) => (
              <option value={b.id}>
                {b.emoji} {b.name}
              </option>
            ))}
          </select>
        </div>
        <label class="toggle">
          <span>Answer out loud</span>
          <input type="checkbox" checked={s.assistant?.speak ?? true} onChange={() => save({ assistantSpeak: !(s.assistant?.speak ?? true) })()} />
        </label>
        <p class="help">The assistant bot uses its own AI (e.g. your ChatGPT sign-in), skills and connected apps. Say “use the … skill” to pick a skill.</p>
      </div>
      <CallSettings />
      <OnPhoneVoice s={s} reloadSettings={reload} />
      <div class="section">
        <h2>Voice</h2>
        <div class="field">
          <label>Voice engine</label>
          <select value={s.voice?.engine ?? "phone"} onChange={() => {}}>
            <option value="phone">This phone's voice (free, works with every AI)</option>
            <option value="api" disabled>
              AI voices with an API key — coming later
            </option>
            <option value="local" disabled>
              On-phone voices — see “On-phone voice” above
            </option>
          </select>
        </div>
        <div class="field">
          <label>Read replies aloud</label>
          <div class="seg">
            {(
              [
                ["voice", "When I talk"],
                ["always", "Always"],
                ["never", "Never"],
              ] as const
            ).map(([k, label]) => (
              <button class={(s.voice?.readReplies ?? "voice") === k ? "on" : ""} onClick={save({ readReplies: k })}>
                {label}
              </button>
            ))}
          </div>
        </div>
        <div class="field">
          <label>Speaking speed: {Math.round((s.voice?.rate ?? 1) * 100)}%</label>
          <input type="range" min="0.6" max="1.6" step="0.1" value={s.voice?.rate ?? 1} onChange={(e) => save({ rate: Number(val(e)) })()} />
        </div>
        <VoicePicker s={s} save={(b) => save(b)()} />
        <button class="btn secondary" onClick={run(async () => api("voice/speak", { body: { text: "Hi! {pause 250}This is how your bots sound now. {faster}Quick bits go a little faster, {pause 200}{slower}and careful bits slow down." } }))}>
          Test voice
        </button>
      </div>
      <NaturalSpeech s={s} save={(b) => save(b)()} />
      <VoiceQuality save={(b) => save(b)()} />
      <div class="section">
        <Pronunciations s={s} save={(b) => save(b)()} />
      </div>
    </>
  );
}

// ---------------- Appearance ----------------
function AppearanceTab() {
  const [a, setA] = useState<Appearance>(loadAppearance());
  const set = (patch: Partial<Appearance>) => {
    const next = { ...a, ...patch };
    setA(next);
    saveAppearance(next);
  };
  const nearest = TEXT_SIZES.reduce((best, t) => (Math.abs(t.scale - a.scale) < Math.abs(best.scale - a.scale) ? t : best), TEXT_SIZES[1]);
  return (
    <>
      <div class="section">
        <h2>Text size</h2>
        <p class="help">Makes everything bigger or smaller on this device: text, buttons and spacing.</p>
        <div class="inline" style={{ gap: ".8rem" }}>
          <span style={{ fontSize: ".8rem" }}>A</span>
          <input type="range" min="0.8" max="1.6" step="0.05" value={a.scale} onInput={(e) => set({ scale: Number((e.target as HTMLInputElement).value) })} style={{ flex: 1 }} aria-label="Text size" />
          <span style={{ fontSize: "1.4rem" }}>A</span>
        </div>
        <div class="seg" style={{ marginTop: ".7rem", flexWrap: "wrap" }}>
          {TEXT_SIZES.map((t) => (
            <button class={nearest.scale === t.scale && Math.abs(a.scale - t.scale) < 0.03 ? "on" : ""} onClick={() => set({ scale: t.scale })}>
              {t.label}
            </button>
          ))}
        </div>
        <p class="help" style={{ marginTop: ".6rem" }}>
          Now: {Math.round(a.scale * 100)}%
        </p>
        <div class="preview-bubble">
          <div class="msg">
            <div class="bubble">Here's your morning briefing: 3 new emails, rain at 3pm, and Compass has 1 new notice.</div>
          </div>
          <div class="msg mine">
            <div class="bubble">Thanks! Draft a reply to the first email.</div>
          </div>
        </div>
      </div>
      <div class="section">
        <h2>Theme</h2>
        <div class="seg">
          {(
            [
              ["system", "Match phone"],
              ["light", "Light"],
              ["dark", "Dark"],
            ] as const
          ).map(([k, label]) => (
            <button class={a.theme === k ? "on" : ""} onClick={() => set({ theme: k })}>
              {label}
            </button>
          ))}
        </div>
      </div>
    </>
  );
}

// ---------------- Memory ----------------
/** Your playbook: documents with your rules for how the assistant works with you (kept only on this phone). */
function Playbook() {
  const [d, reload] = useLoad<any>("playbook");
  const [view, setView] = useState<{ id: string; text: string } | null>(null);
  if (!d) return null;
  const pick = async (e: Event) => {
    const files = [...((e.target as HTMLInputElement).files ?? [])];
    (e.target as HTMLInputElement).value = "";
    for (const f of files) {
      try {
        const b64 = btoa(Array.from(new Uint8Array(await f.arrayBuffer()), (c) => String.fromCharCode(c)).join(""));
        const doc = await api("playbook/import", { body: { name: f.name, b64 } });
        toast(`Imported ${doc.name} (${doc.mode === "always" ? "always followed" : "for reference"})`);
      } catch (err) {
        toast(`⚠️ ${f.name}: ${(err as Error).message}`);
      }
    }
    reload();
  };
  return (
    <div class="section">
      <h2>Playbook</h2>
      <p class="help">
        Your rules for how your assistant works with you — e.g. guides written with a previous assistant. Kept only on this phone. <b>Always follow</b> documents are part of the assistant's instructions; <b>Reference</b> ones (long guides) are looked up when needed. When you correct the assistant, it adds the rule here with a change-log line. Nothing else (bots, memory, routines) is changed.
      </p>
      {d.docs.length ? (
        d.docs.map((doc: any) => (
          <div style={{ padding: ".45rem 0", borderBottom: "1px solid var(--panel2)" }}>
            <b>{doc.name}</b>{" "}
            <span class="muted" style={{ fontSize: ".8rem" }}>
              {Math.round(doc.chars / 100) / 10}k characters · imported {new Date(doc.importedAt).toLocaleDateString()}
            </span>
            <div class="seg" style={{ marginTop: ".3rem" }}>
              <button class={doc.mode === "always" ? "on" : ""} onClick={run(async () => (await api(`playbook/${doc.id}`, { method: "PATCH", body: { mode: "always" } }), reload()))}>
                Always follow
              </button>
              <button class={doc.mode === "reference" ? "on" : ""} onClick={run(async () => (await api(`playbook/${doc.id}`, { method: "PATCH", body: { mode: "reference" } }), reload()))}>
                Reference
              </button>
              <button onClick={async () => setView(view?.id === doc.id ? null : { id: doc.id, text: (await api(`playbook/${doc.id}/text`)).text })}>{view?.id === doc.id ? "Hide" : "View"}</button>
              <button
                onClick={run(async () => {
                  if (!confirm(`Remove ${doc.name} from the playbook? (The original file on your phone isn't touched.)`)) return;
                  await api(`playbook/${doc.id}`, { method: "DELETE" });
                  reload();
                })}
              >
                Remove
              </button>
            </div>
            {view && view.id === doc.id ? <pre style={{ whiteSpace: "pre-wrap", maxHeight: "22rem", overflow: "auto" }}>{view.text}</pre> : null}
          </div>
        ))
      ) : (
        <p class="muted">No playbook yet.</p>
      )}
      <div class="inline" style={{ marginTop: ".6rem", flexWrap: "wrap", gap: ".5rem" }}>
        <label class="btn small" style={{ display: "inline-block" }}>
          Import documents
          <input type="file" multiple hidden onChange={pick} />
        </label>
        <button class="btn secondary small" disabled={!d.docs.length} onClick={run(async () => api("playbook/review", { body: {} }), "Improver is reviewing it — see its chat")}>
          Review with Improver
        </button>
      </div>
      <div class="field" style={{ marginTop: ".6rem" }}>
        <label>Who follows it</label>
        <select value={d.appliesTo} onChange={(e) => run(async () => (await api("playbook/settings", { method: "PUT", body: { appliesTo: val(e) } }), reload()))()}>
          <option value="main">The main assistant (Maus) and Improver</option>
          <option value="all">Every bot</option>
        </select>
      </div>
    </div>
  );
}

function MemoryTab() {
  const [m, reload] = useLoad<any>("memory/about-me");
  const [text, setText] = useState<string | null>(null);
  const [gh, setGh] = useState("");
  return (
    <>
      <Playbook />
      <LayeredMemory />
      <div class="section">
        <h2>What your bots know about you</h2>
        <p class="help">Shared by all bots. Bots add to it when you tell them something worth remembering. Edit freely.</p>
        <textarea rows={10} value={text ?? m?.text ?? ""} onInput={(e) => setText(val(e))} />
        <button class="btn" style={{ marginTop: 8 }} onClick={run(async () => (await api("memory/about-me", { method: "PUT", body: { text: text ?? m?.text ?? "" } }), reload()), "Saved")}>
          Save
        </button>
      </div>
      <div class="section">
        <h2>GitHub token (optional)</h2>
        <p class="help">Raises GitHub's limit for skills searches from 60 to 5,000 an hour. For the weekly audit's wiki, use a fine-grained token with "Contents: read and write" on the private repo DanGeo13/mausdroid-routine-wiki only. DanDroid never writes to a public repo.</p>
        <div class="inline">
          <input type="password" value={gh} onInput={(e) => setGh(val(e))} placeholder="github_pat_…" />
          <button class="btn secondary" onClick={run(async () => (await api("settings/github", { method: "PUT", body: { token: gh } }), setGh("")), "Saved")}>
            Save
          </button>
        </div>
      </div>
    </>
  );
}

export const SETTINGS_TABS = ["Overview", "AI", "Voice & assistant", "Appearance", "Connected apps", "Tools", "Skills", "Routines & alerts", "Phone", "Website & devices", "Memory"] as const;

/** Settings that need Dan's own hands: sign-ins and phone permissions. Everything else DanDroid sets when asked in chat. */
const NEEDS_YOU = [
  { tab: "AI", note: "Sign in to ChatGPT, or use the free on-phone AI" },
  { tab: "Connected apps", note: "Connect Google Calendar, Gmail and other apps" },
  { tab: "Phone", note: "Notifications, battery and autostart" },
];

/** Short names for the overview (the full wording in self-settings.ts is written for the AI). */
const SHORT: Record<string, string> = {
  quiet_hours: "Quiet hours", notify_updates: "Updates on the phone", read_replies: "Read replies aloud", speech_rate: "Speaking speed",
  natural_conversation: "Natural calls", reply_length: "Spoken reply length", checkin_minutes: "Check-ins", daily_action_limit: "Actions a day, at most",
  daily_ai_budget: "Daily AI budget", local_only: "Phone AI only", phone_model_first: "Phone AI first", share_chats_across_bots: "Bots share chats",
};
const WORDS: Record<string, string> = { voice: "When you speak", always: "Always", never: "Never", auto: "Does it", ask: "Asks first", off: "Off", brief: "Brief", adaptive: "Fits what you said", detailed: "Detailed" };

function shortLabel(s: { name: string; label: string }) {
  if (SHORT[s.name]) return SHORT[s.name];
  const m = s.label.match(/would "([^"]+)"/);
  return m ? m[1].charAt(0).toUpperCase() + m[1].slice(1) : s.label;
}

function shownValue(name: string, v: unknown) {
  if (v === true) return "On";
  if (v === false) return "Off";
  if (v === null || v === undefined || v === "") return "Not set";
  if (name === "checkin_minutes") return `Every ${v} min`;
  if (name === "speech_rate") return Number(v) === 1 ? "Normal" : `${v}×`;
  if (name === "daily_ai_budget") return `${Number(v).toLocaleString()} tokens`;
  if (name === "quiet_hours" && typeof v === "string" && v.includes("-")) return v.replace("-", " to ");
  return WORDS[String(v)] ?? String(v);
}

/** Settings → Overview: one plain page. DanDroid changes settings itself when asked; this shows what it looks after. */
function Overview({ setTab, openMain }: { setTab: (t: string) => void; openMain?: () => void }) {
  const [list] = useLoad<{ name: string; label: string; value: unknown }[]>("self-settings");
  const consents = (list ?? []).filter((s) => s.name.startsWith("consent_"));
  const rest = (list ?? []).filter((s) => !s.name.startsWith("consent_"));
  const others = SETTINGS_TABS.filter((t) => t !== "Overview" && !NEEDS_YOU.some((n) => n.tab === t));
  return (
    <>
      <div class="section overview-intro">
        <p>DanDroid sets these for you. To change one, just tell Main, for example "quiet hours from 10pm to 6:30am" or "keep replies short".</p>
        {openMain ? (
          <button class="btn" onClick={openMain}>
            Tell Main
          </button>
        ) : null}
      </div>
      <div class="section">
        <h2>Needs you</h2>
        <p class="help">Sign-ins and phone permissions are the only things DanDroid can't do for you.</p>
        <div class="set-rows">
          {NEEDS_YOU.map((n) => (
            <button class="row set-row" onClick={() => setTab(n.tab)}>
              <span class="name">{n.tab}</span>
              <span class="muted">{n.note}</span>
            </button>
          ))}
        </div>
      </div>
      <div class="section">
        <h2>Looked after for you</h2>
        {!list ? (
          <p class="muted">Loading…</p>
        ) : (
          <dl class="ov-list">
            {rest.map((s) => (
              <div class="ov-row">
                <dt>{shortLabel(s)}</dt>
                <dd>{shownValue(s.name, s.value)}</dd>
              </div>
            ))}
          </dl>
        )}
        {consents.length ? (
          <details class="fold">
            <summary>Done without asking ({consents.length})</summary>
            <dl class="ov-list">
              {consents.map((s) => (
                <div class="ov-row">
                  <dt>{shortLabel(s)}</dt>
                  <dd>{shownValue(s.name, s.value)}</dd>
                </div>
              ))}
            </dl>
          </details>
        ) : null}
      </div>
      <details class="section fold">
        <summary>All settings</summary>
        <div class="set-rows">
          {others.map((t) => (
            <button class="row set-row" onClick={() => setTab(t)}>
              <span class="name">{t}</span>
            </button>
          ))}
        </div>
      </details>
    </>
  );
}

export function Settings({ tab, setTab, bots, onBack, openMain }: { tab: string; setTab: (t: string) => void; bots: Bot[]; onBack: () => void; openMain?: () => void }) {
  const overview = tab === "Overview" || !SETTINGS_TABS.includes(tab as any);
  return (
    <>
      <div class="topbar">
        <button class="icon-btn" onClick={overview ? onBack : () => setTab("Overview")} aria-label={overview ? "Back" : "Back to settings"}>
          <IconBack />
        </button>
        <h1>{overview ? "Settings" : tab}</h1>
      </div>
      <div class="page">
        {overview ? <Overview setTab={setTab} openMain={openMain} /> : tab === "AI" ? <AiTab bots={bots} /> : tab === "Voice & assistant" ? <VoiceTab bots={bots} /> : tab === "Appearance" ? <AppearanceTab /> : tab === "Connected apps" ? <AppsTab /> : tab === "Tools" ? <ToolsTab /> : tab === "Skills" ? <SkillsTab /> : tab === "Routines & alerts" ? <RoutinesTab bots={bots} /> : tab === "Phone" ? <PhoneTab /> : tab === "Website & devices" ? <WebsiteTab /> : <MemoryTab />}
      </div>
    </>
  );
}

// ---------------- Bot editor ----------------
/** Plain words for a permission type key. */
// ---------------- Tools ----------------
const GROUP_LABEL: Record<string, string> = { core: "Always available", web: "Web", browser: "Background browser", apps: "Connected apps", phone: "Phone" };
const toolTitle = (n: string) => n.replace(/^composio__/, "apps: ").replace(/_/g, " ");

function ToolBadges({ t }: { t: any }) {
  return (
    <span style={{ display: "inline-flex", gap: ".3rem", flexWrap: "wrap" }}>
      <span class="pill">{GROUP_LABEL[t.group] ?? t.group}</span>
      {t.risky ? <span class="pill warn">can change things — asks first</span> : null}
      {t.onlyFor ? <span class="pill">only {t.onlyFor}</span> : null}
    </span>
  );
}

/** Settings → Tools: every tool, and which bots have it. */
function ToolsTab() {
  const [d, reload] = useLoad<any>("tools");
  const [changes, reloadC] = useLoad<any[]>("bot-changes");
  const [q, setQ] = useState("");
  if (!d) return <p class="muted">Loading…</p>;
  const has = (b: any, t: any) => (t.group === "core" || b.tools?.[t.group]) && !b.disabledTools.includes(t.name);
  const setFor = (t: any, botIds: string[], enabled: boolean) => run(async () => (await api(`tools/${encodeURIComponent(t.name)}/bots`, { body: { botIds, enabled } }), reload()))();
  const shown = d.tools.filter((t: any) => !q || `${t.name} ${t.description}`.toLowerCase().includes(q.toLowerCase()));
  const groups = [...new Set(shown.map((t: any) => t.group))] as string[];
  return (
    <>
      <div class="section">
        <h2>Tools</h2>
        <p class="help">Every tool your bots can use. Tap a bot's name to switch that tool on or off for it. The switches for whole groups (web, browser, apps) are in each bot's editor. Tools that send, buy, post or delete things ask you first.</p>
        <input value={q} onInput={(e) => setQ(val(e))} placeholder="Search tools" />
      </div>
      {groups.map((g) => (
        <div class="section">
          <h2>{GROUP_LABEL[g] ?? g}</h2>
          {shown
            .filter((t: any) => t.group === g)
            .map((t: any) => (
              <div class="tool-row">
                <div>
                  <b>{toolTitle(t.name)}</b> <ToolBadges t={t} />
                </div>
                <div class="muted" style={{ fontSize: ".82rem" }}>{t.description}</div>
                <div class="seg" style={{ flexWrap: "wrap", marginTop: ".35rem" }}>
                  {d.bots.map((b: any) => {
                    const groupOff = t.group !== "core" && !b.tools?.[t.group];
                    return (
                      <button class={has(b, t) ? "on" : ""} disabled={groupOff} title={groupOff ? `${GROUP_LABEL[t.group]} is off for ${b.name} (bot editor)` : ""} onClick={() => setFor(t, [b.id], !has(b, t))}>
                        {b.emoji} {b.name}
                      </button>
                    );
                  })}
                  <button onClick={() => setFor(t, d.bots.map((b: any) => b.id), true)}>All on</button>
                  <button onClick={() => setFor(t, d.bots.map((b: any) => b.id), false)}>All off</button>
                </div>
              </div>
            ))}
        </div>
      ))}
      <div class="section">
        <h2>Changes bots made to other bots</h2>
        <p class="help">Maus asks you before changing another bot; Improver has admin rights and doesn't. Undo puts the bot back as it was.</p>
        {changes?.length ? (
          changes.map((c: any) => (
            <div class="toggle">
              <span>
                <b>{c.by}</b> changed <b>{c.botName}</b>: {Object.keys(c.after).join(", ")}
                <br />
                <span class="muted" style={{ fontSize: 12 }}>
                  {new Date(c.at).toLocaleString()} {c.undoneAt ? "· undone" : ""}
                </span>
              </span>
              {c.undoneAt ? null : (
                <button class="btn secondary small" onClick={run(async () => (await api(`bot-changes/${c.id}/undo`, { body: {} }), reloadC(), reload()), "Undone")}>
                  Undo
                </button>
              )}
            </div>
          ))
        ) : (
          <p class="muted">None yet.</p>
        )}
      </div>
    </>
  );
}

/** Bot editor: every tool this bot can have, with a tick box each. */
function BotTools({ b, set }: { b: Partial<Bot>; set: (p: Partial<Bot>) => void }) {
  const [d] = useLoad<any>("tools");
  const [open, setOpen] = useState(false);
  if (!d) return null;
  const off = new Set(b.disabledTools ?? []);
  const avail = d.tools.filter((t: any) => t.group === "core" || (b.tools as any)?.[t.group]);
  const toggle = (name: string) => {
    const n = new Set(off);
    if (n.has(name)) n.delete(name);
    else n.add(name);
    set({ disabledTools: [...n].sort() });
  };
  return (
    <div class="section">
      <h2>Tools</h2>
      <p class="help">
        {avail.length - avail.filter((t: any) => off.has(t.name)).length} of {avail.length} tools on. Untick any this bot shouldn't use. All bots' tools: Settings → Tools.
      </p>
      <button class="btn secondary small" onClick={() => setOpen(!open)}>
        {open ? "Hide tools" : "Show tools"}
      </button>
      {open
        ? avail.map((t: any) => (
            <label class="toggle">
              <span>
                <b>{toolTitle(t.name)}</b> <ToolBadges t={t} />
                <br />
                <span class="muted" style={{ fontSize: ".8rem" }}>{t.description}</span>
              </span>
              <input type="checkbox" checked={!off.has(t.name)} onChange={() => toggle(t.name)} />
            </label>
          ))
        : null}
    </div>
  );
}

export function permissionLabel(k: string): string {
  if (k === "routines:change") return "changing or deleting its routines";
  if (k === "bots:edit") return "changing other bots";
  const m = k.match(/^apps:(.+):write$/);
  if (m) return `changing things in ${m[1].split("+").join(", ")}`;
  if (k === "apps:workbench") return "running code in Composio's workbench";
  return k.replace(/^composio__/, "apps · ").replace(/_/g, " ");
}
const SavedChats = lazyScreen(() => import("./saved-chats.tsx").then((module) => module.SavedChats));

export function BotEditor({ bot, onClose }: { bot: Bot | null; onClose: (deleted?: boolean) => void }) {
  const [s] = useLoad<any>("settings");
  const [skills] = useLoad<any[]>("skills");
  const [showSavedChats, setShowSavedChats] = useState(false);
  const [edits, setEdits] = useState<Partial<Bot>>({});
  const b: Partial<Bot> = { ...(bot ?? { name: "", emoji: "🤖", color: "#6c5ce7", persona: "", approvalMode: "ask-risky", tools: { web: true, browser: true, apps: true, phone: false }, skills: [] }), ...edits };
  const set = (patch: Partial<Bot>) => setEdits((prev) => ({ ...prev, ...patch }));
  const save = run(async () => {
    if (bot) await api(`bots/${bot.id}`, { method: "PATCH", body: edits });
    else await api("bots", { body: b });
    onClose();
  }, "Saved");
  const prov = s?.providers?.find((p: Provider) => p.id === b.providerId);
  return (
    <>
      <div class="topbar">
        <button class="icon-btn" onClick={() => onClose()} aria-label="Back">
          <IconBack />
        </button>
        <h1>{bot ? `Edit ${bot.name}` : "New bot"}</h1>
        <button class="btn small" onClick={save}>
          Save
        </button>
      </div>
      <div class="page">
        <div class="section">
          <div class="inline">
            <input style={{ maxWidth: 70, textAlign: "center", fontSize: 22 }} value={b.emoji} onInput={(e) => set({ emoji: val(e) })} />
            <input value={b.name} onInput={(e) => set({ name: val(e) })} placeholder="Name" />
            <input type="color" style={{ maxWidth: 60, padding: 2, height: 44 }} value={b.color} onInput={(e) => set({ color: val(e) })} />
          </div>
          <div class="field" style={{ marginTop: 10 }}>
            <label>Personality and job</label>
            <textarea rows={5} value={b.persona} onInput={(e) => set({ persona: val(e) })} placeholder="e.g. You manage my school admin: summarise Compass notices, track deadlines, draft emails for my approval." />
          </div>
        </div>
        <div class="section">
          <h2>Brain</h2>
          <div class="field">
            <label>AI</label>
            <select value={b.providerId ?? ""} onChange={(e) => set({ providerId: val(e) || null, model: null })}>
              <option value="">Default ({s?.providers?.find((p: Provider) => p.id === s?.defaultProvider)?.label ?? "none set"})</option>
              {s?.providers
                ?.filter((p: Provider) => p.enabled)
                .map((p: Provider) => (
                  <option value={p.id}>{p.label}</option>
                ))}
            </select>
          </div>
          {prov ? <ModelPicker providerId={prov.id} value={b.model ?? null} onChange={(m) => set({ model: m })} /> : null}
          <p class="help">Each bot can use a different AI and model, e.g. a quick Haiku bot for alerts and an Opus bot for research. Turn AIs on in Settings → AI.</p>
        </div>
        <div class="section">
          <h2>What it may do</h2>
          {(
            [
              ["web", "Search and read the web"],
              ["browser", "Use the background browser (with your logins)"],
              ["apps", "Use connected apps (Composio)"],
            ] as const
          ).map(([k, label]) => (
            <label class="toggle">
              <span>{label}</span>
              <input type="checkbox" checked={b.tools?.[k]} onChange={() => set({ tools: { ...b.tools!, [k]: !b.tools?.[k] } })} />
            </label>
          ))}
          <div class="field">
            <label>Approvals</label>
            <select value={b.approvalMode} onChange={(e) => set({ approvalMode: val(e) as Bot["approvalMode"] })}>
              <option value="ask-risky">Ask before sending, buying, posting or changing things (recommended)</option>
              <option value="ask-all">Ask before every action</option>
              <option value="auto">Never ask (not recommended)</option>
            </select>
          </div>
        </div>
        <BotTools b={b} set={set} />
        {skills?.length ? (
          <div class="section">
            <h2>Skills</h2>
            <p class="help">None ticked = all skills available.</p>
            {skills.map((sk) => (
              <label class="toggle">
                <span>{sk.name}</span>
                <input type="checkbox" checked={b.skills?.includes(sk.name)} onChange={() => set({ skills: b.skills?.includes(sk.name) ? b.skills.filter((x) => x !== sk.name) : [...(b.skills ?? []), sk.name] })} />
              </label>
            ))}
          </div>
        ) : null}
        {bot ? (
          <div class="section">
            <h2>Permissions</h2>
            <p class="help">
              When this bot needs your OK, you can <strong>Approve</strong> (just this time) or <strong>Always allow</strong> that type of access (it won't ask again for that type until you revoke it here).
            </p>
            {(b.alwaysAllow ?? []).length ? (
              (b.alwaysAllow ?? []).map((k) => (
                <div class="toggle">
                  <span>Always allowed: {permissionLabel(k)}</span>
                  <button class="btn secondary small" onClick={() => set({ alwaysAllow: (b.alwaysAllow ?? []).filter((x) => x !== k) })}>
                    Revoke
                  </button>
                </div>
              ))
            ) : (
              <p class="muted" style={{ fontSize: ".85rem" }}>
                Nothing is always allowed. It asks every time.
              </p>
            )}
            <p class="help">Tap Save at the top after revoking.</p>
          </div>
        ) : null}
        {bot ? <div class="section">
          <button class="btn secondary" onClick={() => setShowSavedChats(!showSavedChats)}>{showSavedChats ? "Close saved chats" : "View saved chats"}</button>
          {showSavedChats ? <SavedChats botId={bot.id} /> : null}
        </div> : null}
        {bot ? (
          <div class="section">
            <p class="help">Saved chats can be searched by your bots according to your cross-chat setting. Clear chat deletes the current chat.</p>
            <div class="inline">
              <button class="btn secondary" onClick={run(async () => {
                const result = await api(`bots/${bot.id}/archive`, { body: {} });
                if (result.archived) onClose();
                else throw new Error("There are no messages to save.");
              }, "Chat saved")}>
                Save chat and start a new one
              </button>
              <button class="btn secondary" onClick={run(async () => (await api(`bots/${bot.id}/clear`, { body: {} }), onClose()), "Chat cleared")}>
                Clear chat
              </button>
              <button class="btn danger" onClick={run(async () => {
                if (!confirm(`Delete ${bot.name} and its chat?`)) return;
                await api(`bots/${bot.id}`, { method: "DELETE" });
                onClose(true);
              })}>
                Delete bot
              </button>
            </div>
          </div>
        ) : null}
      </div>
    </>
  );
}
