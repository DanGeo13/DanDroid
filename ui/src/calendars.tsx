import { useEffect, useState } from "preact/hooks";
import { api } from "./api.ts";

const refKey = (c: any) => (c ? JSON.stringify([c.accountId, c.calendarId]) : "");

/** Compass classes added to the main calendar automatically (Compass itself is only ever read). */
function CompassSync() {
  const [d, setD] = useState<any | null>(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState("");
  const load = () => api("compass-sync").then(setD).catch((e) => setMsg(e.message));
  useEffect(() => void load(), []);
  const save = async (body: any) => {
    try {
      setD(await api("compass-sync", { method: "PUT", body }));
    } catch (e) {
      setMsg((e as Error).message);
    }
  };
  const syncNow = async () => {
    setBusy(true);
    setMsg("");
    try {
      setD(await api("compass-sync/run", { body: {} }));
    } catch (e) {
      setMsg((e as Error).message);
    }
    setBusy(false);
  };
  const pick = (value: string, key: "compass" | "target") => {
    const c = (d?.calendars ?? []).find((x: any) => refKey(x) === value);
    if (c) void save({ [key]: { accountId: c.accountId, calendarId: c.calendarId } }).then(syncNow);
  };
  if (!d) return msg ? <p class="help">{msg}</p> : null;
  const writable = (d.calendars ?? []).filter((c: any) => c.writable);
  return (
    <div class="subsection" style={{ marginTop: ".8rem" }}>
      <div class="toggle" style={{ flexWrap: "wrap" }}>
        <span>
          <b>Add Compass classes to my calendar automatically</b> <span class={`pill ${d.enabled ? "ok" : ""}`}>{d.enabled ? "on" : "off"}</span>
        </span>
        <button class="btn secondary small" onClick={() => save({ enabled: !d.enabled })}>
          {d.enabled ? "Turn off" : "Turn on"}
        </button>
      </div>
      <p class="help">Each morning (about {d.dailyAt}) and on Sunday evening ({d.sundayAt}), DanDroid reads your Compass timetable for today and the next 7 days and adds any class that's missing from your calendar. It never changes anything you already have, and never writes to Compass. If an entry of yours has a different time or room, it just tells you.</p>
      <label>Which calendar is Compass?</label>
      <select value={refKey(d.compass)} onChange={(e) => pick((e.target as HTMLSelectElement).value, "compass")}>
        {!d.compass ? <option value="">Choose…</option> : null}
        {(d.calendars ?? []).map((c: any) => (
          <option value={refKey(c)}>
            {c.name} ({c.accountAlias})
          </option>
        ))}
      </select>
      {d.needsCompass ? <p class="help" style={{ color: "var(--warn)" }}>DanDroid can't tell which calendar is Compass, so it's doing nothing until you choose one.</p> : null}
      <label>Add classes to</label>
      <select value={refKey(d.target)} disabled={!d.compass} onChange={(e) => pick((e.target as HTMLSelectElement).value, "target")}>
        {!d.target ? <option value="">Choose…</option> : null}
        {writable.map((c: any) => (
          <option value={refKey(c)}>
            {c.name} ({c.accountAlias})
          </option>
        ))}
      </select>
      <p class="help">
        Last sync: {d.lastRunAt ? new Date(d.lastRunAt).toLocaleString() : "not yet"}
        {d.lastResult ? ` — ${d.lastResult}` : ""}
      </p>
      {d.differences?.length ? (
        <ul>
          {d.differences.map((x: string) => (
            <li class="help">{x}</li>
          ))}
        </ul>
      ) : null}
      <button class="btn secondary small" disabled={busy || !d.enabled} onClick={syncNow}>
        {busy ? "Syncing…" : "Sync now"}
      </button>
      {msg ? <p class="help">{msg}</p> : null}
    </div>
  );
}

/** Calendars from every connected Google account; choose where events go; test write access. */
export function Calendars() {
  const [d, setD] = useState<any | null>(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState("");
  const load = (refresh = true) => {
    setBusy(true);
    api(`calendars${refresh ? "" : "?refresh=0"}`)
      .then(setD)
      .catch((e) => setMsg(e.message))
      .finally(() => setBusy(false));
  };
  useEffect(() => load(false), []);
  const choose = async (c: any) => {
    try {
      const r = await api("calendars/destination", { method: "PUT", body: { accountId: c.accountId, calendarId: c.calendarId } });
      setD({ ...d, destination: r.destination });
      setMsg(`Events will go to “${c.name}” (${c.accountAlias}).`);
    } catch (e) {
      setMsg((e as Error).message);
    }
  };
  const test = async () => {
    setMsg("Testing… (adds a private test event far in the future, checks it, removes it)");
    try {
      const r = await api("calendars/test-write", { body: {} });
      setMsg(`${r.ok ? "✅" : "⚠️"} ${r.detail}`);
      load(false);
    } catch (e) {
      setMsg(`⚠️ ${(e as Error).message}`);
    }
  };
  const byAccount: Record<string, any[]> = {};
  for (const c of d?.calendars ?? []) (byAccount[c.accountAlias] ??= []).push(c);
  const dest = d?.destination;
  return (
    <div class="section">
      <div class="inline" style={{ justifyContent: "space-between" }}>
        <h2>Calendars</h2>
        <button class="btn secondary small" disabled={busy} onClick={() => load(true)}>
          {busy ? "Checking…" : "Refresh"}
        </button>
      </div>
      <p class="help">Every calendar your connected Google accounts can see. Bots add events only to the one you choose here (never the default by guess). A calendar shared with you with “Make changes to events” (e.g. CMW) shows as “can edit”.</p>
      {dest ? (
        <p style={{ fontSize: ".9rem" }}>
          Destination: <strong>{dest.name}</strong> ({dest.accountAlias}){" "}
          {dest.writeTest ? <span class={`pill ${dest.writeTest.ok ? "ok" : "bad"}`}>{dest.writeTest.ok ? "write tested" : "write test failed"}</span> : <span class="pill warn">not tested</span>}
        </p>
      ) : (
        <p class="pill warn" style={{ display: "inline-block" }}>
          No destination chosen yet
        </p>
      )}
      {Object.entries(byAccount).map(([alias, list]) => (
        <div style={{ marginTop: ".6rem" }}>
          <div class="list-label" style={{ padding: ".3rem 0" }}>
            Account: {alias}
          </div>
          {list.map((c) => {
            const chosen = dest && dest.accountId === c.accountId && dest.calendarId === c.calendarId;
            return (
              <div class="toggle">
                <span style={{ minWidth: 0 }}>
                  {c.name} {c.primary ? <span class="pill">main</span> : null}{" "}
                  <span class={`pill ${c.writable ? "ok" : ""}`}>{c.writable ? (c.accessRole === "owner" ? "owner" : "can edit") : "read-only"}</span>
                </span>
                {chosen ? (
                  <span class="pill ok">chosen</span>
                ) : c.writable ? (
                  <button class="btn secondary small" onClick={() => choose(c)}>
                    Use for events
                  </button>
                ) : null}
              </div>
            );
          })}
        </div>
      ))}
      {d?.problems?.length ? (
        <div style={{ marginTop: ".6rem" }}>
          {d.problems.map((p: any) => (
            <p class="help" style={{ color: "var(--warn)" }}>
              ⚠️ {p.accountAlias ? `${p.accountAlias}: ` : ""}
              {p.error}
            </p>
          ))}
        </div>
      ) : null}
      {dest ? (
        <button class="btn secondary" style={{ marginTop: ".5rem" }} onClick={test}>
          Test write access
        </button>
      ) : null}
      {msg ? <p class="help" style={{ marginTop: ".5rem" }}>{msg}</p> : null}
      <CompassSync />
    </div>
  );
}
