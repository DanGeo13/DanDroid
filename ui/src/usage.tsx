import { useEffect, useState } from "preact/hooks";
import { api } from "./api.ts";
import { IconBack } from "./icons.tsx";
import { useFlag } from "./flags.ts";
import { PullToRefresh } from "./mobile.tsx";

/**
 * Usage (Phase 4): the usage ledger — AI calls and tokens, what each token-saving setting saved, who used it (you or
 * automations), by AI service and model, per day, and the latest calls. API-key calls only (subscriptions don't report
 * tokens). Numbers only: no message text is ever in the ledger.
 */
type Group = { name: string; calls: number; tokensIn: number; tokensOut: number; cacheRead: number };
type Row = { at: string; bot: string; provider: string; model: string; tokensIn: number; tokensOut: number; cacheRead: number; responseCacheHit: boolean; source?: string };
type Ledger = {
  callsSaved: { total: number; quick: number; saved: number; routine: number; reused: number };
  days: number;
  calls: number;
  responseCacheHits: number;
  tokensIn: number;
  tokensOut: number;
  cacheRead: number;
  cacheWrite: number;
  billedEquivalentIn: number;
  savings: Record<string, number>;
  byProvider: Group[];
  byModel: Group[];
  bySource: Group[];
  byDay: { day: string; calls: number; tokensIn: number; tokensOut: number; cacheRead: number }[];
  recent: Row[];
};
type VStat = { key: string; label: string; target: number | null; measured: boolean; count: number; median: number | null; p90: number | null };
type Voice = { turns: number; interrupts: number; noAudio: number; stats: VStat[]; byStt: { name: string; turns: number; stats: VStat[] }[]; byTts: { name: string; turns: number; stats: VStat[] }[] };
const msText = (v: number | null) => (v === null ? "—" : v >= 1000 ? `${(v / 1000).toFixed(1)} s` : `${v} ms`);

/** Voice timing (Phase 8.7): median and slowest 10% per step of a call reply, against the plan's targets. */
function VoiceTimes({ v }: { v: Voice }) {
  const row = (s: VStat) => (
    <tr key={s.key} class="vt-row">
      <td>{s.label}</td>
      <td align="right">{s.target ? `< ${msText(s.target)}` : "—"}</td>
      <td align="right">{s.measured ? msText(s.median) : <small class="muted">newer app</small>}</td>
      <td align="right">{s.measured ? msText(s.p90) : ""}</td>
      <td align="right">{s.measured && s.median !== null && s.target ? (s.median <= s.target ? "✓" : "✗") : ""}</td>
    </tr>
  );
  return (
    <section class="section">
      <h2>Voice calls</h2>
      <p class="help">{v.turns} spoken replies, {v.interrupts} interruptions{v.noAudio ? `, ${v.noAudio} stopped before any sound` : ""}. Times only: nothing you said is kept here.</p>
      <div style={{ overflowX: "auto" }}>
        <table class="vt" style={{ width: "100%", fontSize: ".85rem", borderCollapse: "collapse" }}>
          <thead><tr><th align="left">Step</th><th align="right">Target</th><th align="right">Typical</th><th align="right">Slow&shy;est 10%</th><th aria-label="Meets target" /></tr></thead>
          <tbody>{v.stats.map(row)}</tbody>
        </table>
      </div>
      {v.byStt.length > 1 || v.byTts.length > 1 ? (
        <p class="help">
          {[...v.byStt, ...v.byTts].map((g) => `${g.name}: ${msText(g.stats.find((s) => s.key === "turnMs")?.median ?? null)} typical whole turn (${g.turns})`).join(" · ")}
        </p>
      ) : null}
      <p class="help">"Whole turn" includes the short pause DanDroid leaves before answering (Settings → Voice). Two steps need a newer version of the app to measure.</p>
    </section>
  );
}

const SAVERS: Record<string, { label: string; flag: string }> = {
  layerCache: { label: "Reuse shared instructions", flag: "compress.layerCache" },
  contextGuru: { label: "Shrink old tool output", flag: "compress.contextGuru" },
  responseCache: { label: "Reuse identical answers", flag: "mastra.responseCache" },
};
const SOURCE: Record<string, string> = { you: "You (chats)", automation: "Automations" };
const fmt = (n: number) => (n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1e4 ? `${Math.round(n / 1e3)}k` : n.toLocaleString());

/** Horizontal bars: one measure, one colour, value written beside each bar (so it reads without the bar). */
function Bars({ rows, unit = "tokens" }: { rows: { label: string; value: number; note?: string }[]; unit?: string }) {
  const max = Math.max(1, ...rows.map((r) => r.value));
  return (
    <div class="bars" role="list">
      {rows.map((r) => (
        <div class="bar" role="listitem" key={r.label} title={`${r.label}: ${r.value.toLocaleString()} ${unit}${r.note ? ` · ${r.note}` : ""}`}>
          <span>{r.label}{r.note ? <small class="muted"> · {r.note}</small> : null}</span>
          <span class="bar-track"><span class="bar-fill" style={{ width: `${r.value ? Math.max(2, (r.value / max) * 100) : 0}%` }} /></span>
          <span>{fmt(r.value)}</span>
        </div>
      ))}
    </div>
  );
}

export function Usage({ onBack }: { onBack: () => void }) {
  const gestures = useFlag("ui.pant");
  const flags = { layerCache: useFlag("compress.layerCache"), contextGuru: useFlag("compress.contextGuru"), responseCache: useFlag("mastra.responseCache") } as Record<string, boolean>;
  const [days, setDays] = useState(7);
  const [d, setD] = useState<Ledger | null>(null);
  const [v, setV] = useState<Voice | null>(null);
  const load = (n = days) => {
    void api<Voice>(`usage-ledger/voice?days=${n}`).then(setV).catch(() => setV(null));
    return api<Ledger>(`usage-ledger?days=${n}`).then(setD).catch(() => setD(null));
  };
  useEffect(() => void load(days), [days]);
  const saved = d ? Object.values(d.savings).reduce((a, b) => a + b, 0) : 0;
  const total = (g: Group) => g.tokensIn + g.tokensOut;

  return (
    <>
      <div class="topbar">
        <button class="icon-btn" onClick={onBack} aria-label="Back"><IconBack /></button>
        <h1><span>Usage<span class="sub">AI calls, tokens and savings</span></span></h1>
        <button class="btn secondary small" onClick={() => void load()}>Refresh</button>
      </div>
      <div class="page plan-page">
        <PullToRefresh enabled={gestures} onRefresh={() => load()}>
          <div class="seg" role="group" aria-label="Period">
            {[1, 7, 30].map((n) => (
              <button key={n} class={days === n ? "on" : ""} aria-pressed={days === n} onClick={() => setDays(n)}>{n === 1 ? "Today" : `${n} days`}</button>
            ))}
          </div>
          {d && <section class="section">
            <h2>AI calls saved · {d.callsSaved.total}</h2>
            <p>Quick answers {d.callsSaved.quick} · Saved answers {d.callsSaved.saved} · Routines {d.callsSaved.routine} · Reused replies {d.callsSaved.reused}</p>
          </section>}
          {v && (v.turns || v.interrupts) ? <VoiceTimes v={v} /> : null}
          {!d ? <p class="muted" role="status">Loading…</p> : !d.calls ? (
            <p class="muted">No AI calls with an API key in this period. Calls through your ChatGPT subscription don't report tokens, so they aren't counted here.</p>
          ) : (
            <>
              <div class="stat-row">
                <div class="stat"><small>AI calls</small><b>{d.calls.toLocaleString()}</b></div>
                <div class="stat"><small>Tokens sent</small><b>{fmt(d.tokensIn)}</b></div>
                <div class="stat"><small>Tokens back</small><b>{fmt(d.tokensOut)}</b></div>
                <div class="stat"><small>Input reused</small><b>{d.tokensIn ? Math.round((d.cacheRead / d.tokensIn) * 100) : 0}%</b></div>
                <div class="stat"><small>Saved (est.)</small><b>{fmt(saved)}</b></div>
              </div>

              <section class="section">
                <h2>Saved by each setting</h2>
                <p class="help">Estimated input tokens not paid for in full. Turn settings on in Settings → AI → Optional features.</p>
                <Bars rows={Object.entries(SAVERS).map(([k, v]) => ({ label: v.label, value: Math.round(d.savings[k] ?? 0), note: flags[k] ? "on" : "off" }))} />
                {d.responseCacheHits ? <p class="help">{d.responseCacheHits} answers reused without calling the AI.</p> : null}
              </section>

              <section class="section">
                <h2>Who used it</h2>
                <Bars rows={d.bySource.map((g) => ({ label: SOURCE[g.name] ?? g.name, value: total(g), note: `${g.calls} calls` }))} />
                <h2>By AI service</h2>
                <Bars rows={d.byProvider.map((g) => ({ label: g.name, value: total(g), note: `${g.calls} calls` }))} />
                <h2>By model</h2>
                <Bars rows={d.byModel.map((g) => ({ label: g.name, value: total(g), note: `${g.calls} calls` }))} />
              </section>

              <section class="section">
                <h2>Per day</h2>
                <Bars rows={d.byDay.slice().reverse().map((x) => ({ label: new Date(`${x.day}T12:00:00`).toLocaleDateString([], { weekday: "short", day: "numeric", month: "short" }), value: x.tokensIn + x.tokensOut, note: `${x.calls} calls` }))} />
              </section>

              <section class="section">
                <h2>Latest calls</h2>
                <div style={{ overflowX: "auto" }}>
                  <table style={{ width: "100%", fontSize: ".85rem", borderCollapse: "collapse" }}>
                    <thead><tr><th align="left">When</th><th align="left">Model</th><th align="right">In</th><th align="right">Out</th><th align="right">Reused</th></tr></thead>
                    <tbody>
                      {d.recent.map((r, i) => (
                        <tr key={i} style={{ borderTop: "1px solid var(--line)" }}>
                          <td>{new Date(r.at).toLocaleString([], { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" })}{r.source === "automation" ? " · auto" : ""}</td>
                          <td>{r.responseCacheHit ? "reused answer" : r.model}</td>
                          <td align="right">{fmt(r.tokensIn)}</td>
                          <td align="right">{fmt(r.tokensOut)}</td>
                          <td align="right">{fmt(r.cacheRead)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                <p class="help">Estimates from what each AI service reported. Numbers only: no message text is kept here.</p>
              </section>
            </>
          )}
        </PullToRefresh>
      </div>
    </>
  );
}
