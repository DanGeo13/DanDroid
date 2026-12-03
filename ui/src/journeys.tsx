import { useEffect, useState } from "preact/hooks";
import { api } from "./api.ts";
import { copyText, toast } from "./actions.tsx";
import { IconBack, IconBell, IconCar, IconClock, IconShare, IconArrow } from "./icons.tsx";
import { SignRow } from "./places.tsx";

type Option = { tolls: boolean; minutes: number; delayMinutes: number; km: number; arrive: string; leaveBy: string; lateMinutes: number };
type Drive = { key: string; title: string; start: string; destination: string; origin: string; bufferMinutes: number; options: Option[]; incidents?: { id: string; kind: string; road: string; description: string; delayMinutes?: number; route: "toll" | "no-toll" | "both" }[]; live: boolean; checkedAt: string; mapsUrl: string; lateMessage: string };
type Leg = { mode: string; line?: string; from: string; to: string; depart: string; arrive: string; delayMinutes?: number; realtime: boolean };
type TOption = { depart: string; arrive: string; minutes: number; legs: Leg[]; realtime: boolean; delayMinutes: number; alerts: string[] };
type Transit = { key: string; title: string; start: string; destination: string; origin: string; options: TOption[]; checkedAt: string; live: boolean; mapsUrl: string; problem?: string };
type ProviderStatus = { provider: "tomtom" | "tfnsw"; label: string; configured: boolean; enabled: boolean; used: number; cap: number };
type List = { providers: ProviderStatus[]; settings: { alerts: boolean; sound: boolean; useLocation?: boolean }; journeys: { key: string; title: string; start: string; place?: string; hasVenue: boolean; onMyWay: boolean; drive: Drive | null }[] };

const hm = (iso: string) => {
  const d = new Date(iso);
  return `${d.getHours() % 12 || 12}:${String(d.getMinutes()).padStart(2, "0")} ${d.getHours() < 12 ? "am" : "pm"}`;
};
const fail = (e: unknown) => toast(`Couldn't do that: ${(e as Error).message}`);

function Header({ title, sub, onBack }: { title: string; sub: string; onBack: () => void }) {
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
    </div>
  );
}

/** Journeys: today's trips with a venue, and the keys for driving and public transport. */
export function Journeys({ onBack, openJourney, openPlaces }: { onBack: () => void; openJourney: (key: string) => void; openPlaces: () => void }) {
  const [data, setData] = useState<List | null>(null);
  const load = () => void api<List>("journeys").then(setData).catch(() => {});
  useEffect(load, []);
  const missing = data?.providers.filter((p) => !p.configured) ?? [];
  return (
    <>
      <Header title="Journeys" sub="Driving and Sydney public transport" onBack={onBack} />
      <div class="page plan-page">
        {!data ? (
          <p class="muted" role="status">Loading…</p>
        ) : (
          <>
            <section class="section">
              <h2>Today</h2>
              {!data.journeys.length ? <p class="muted">No more plans with a time today.</p> : null}
              {data.journeys.map((j) => {
                const best = j.drive?.options.reduce((a, b) => (Date.parse(b.leaveBy) > Date.parse(a.leaveBy) ? b : a), j.drive.options[0]);
                const note = !j.hasVenue
                  ? "No venue yet · choose one in Places"
                  : j.onMyWay
                    ? `${j.place} · on your way`
                    : best
                      ? best.lateMinutes > 0
                        ? `${j.place} · leave now, about ${best.lateMinutes} min late`
                        : `${j.place} · leave by ${hm(best.leaveBy)}`
                      : `${j.place} · tap to check the drive and transport`;
                const urgent = !j.onMyWay && !!best && (best.lateMinutes > 0 || Date.parse(best.leaveBy) - Date.now() < 15 * 60_000);
                return <SignRow key={j.key} urgent={urgent} icon={urgent ? <IconClock /> : <IconCar />} title={`${hm(j.start)} · ${j.title}`} note={note} onClick={() => (j.hasVenue ? openJourney(j.key) : openPlaces())} />;
              })}
            </section>
            <Services data={data} reload={load} />
            {missing.length ? <p class="help">Until a key is added, {missing.map((p) => (p.provider === "tomtom" ? "driving times" : "public transport")).join(" and ")} can't be checked. Everything else keeps working.</p> : null}
          </>
        )}
      </div>
    </>
  );
}

function Services({ data, reload }: { data: List; reload: () => void }) {
  const [editing, setEditing] = useState<"tomtom" | "tfnsw" | null>(null);
  const [value, setValue] = useState("");
  const [busy, setBusy] = useState(false);
  const save = async (body: any, ok?: string) => {
    setBusy(true);
    try {
      await api("journeys/settings", { method: "PUT", body });
      if (ok) toast(ok);
      reload();
    } catch (e) {
      fail(e);
    } finally {
      setBusy(false);
    }
  };
  const test = async (provider: string) => {
    setBusy(true);
    try {
      const r = await api("journeys/test-key", { body: { provider } });
      toast(r.ok ? "The key works" : r.problem);
      reload();
    } finally {
      setBusy(false);
    }
  };
  return (
    <section class="section">
      <h2>Connected services</h2>
      {data.providers.map((p) => (
        <div class="service" key={p.provider}>
          <div class="service-head">
            <strong>{p.label}</strong>
            <small class="muted">{!p.configured ? "No key yet" : !p.enabled ? "Switched off" : `${p.used} of ${p.cap} checks used this month`}</small>
          </div>
          {editing === p.provider ? (
            <form class="inline" onSubmit={(e) => (e.preventDefault(), void save({ keys: { [p.provider]: value } }, "Key saved").then(() => (setEditing(null), setValue(""))))}>
              <input type="password" autocomplete="off" aria-label={`${p.label} key`} placeholder="Paste the key" value={value} onInput={(e) => setValue((e.target as HTMLInputElement).value)} />
              <button class="btn small" disabled={busy || !value.trim()}>
                Save key
              </button>
              <button type="button" class="btn secondary small" onClick={() => setEditing(null)}>
                Cancel
              </button>
            </form>
          ) : (
            <div class="inline">
              <button class="btn secondary small" onClick={() => setEditing(p.provider)}>
                {p.configured ? "Replace key" : "Add key"}
              </button>
              {p.configured ? (
                <button class="btn secondary small" disabled={busy} onClick={() => void test(p.provider)}>
                  Test key
                </button>
              ) : null}
              {p.configured ? (
                <button class="btn secondary small" disabled={busy} onClick={() => void save({ enabled: { [p.provider]: !p.enabled } })}>
                  {p.enabled ? "Switch off" : "Switch on"}
                </button>
              ) : null}
            </div>
          )}
        </div>
      ))}
      <label class="toggle">
        <span>
          Departure alerts
          <small class="muted block">Leave-by reminders before plans with a venue</small>
        </span>
        <input type="checkbox" checked={data.settings.alerts} onChange={(e) => void save({ alerts: (e.target as HTMLInputElement).checked })} />
      </label>
      <label class="toggle">
        <span>
          Sound for "leave now"
          <small class="muted block">Off: the alert waits quietly in Updates</small>
        </span>
        <input type="checkbox" checked={data.settings.sound} onChange={(e) => void save({ sound: (e.target as HTMLInputElement).checked })} />
      </label>
      <label class="toggle">
        <span>
          Start from where my phone is
          <small class="muted block">One quick location check before a trip in the next 3 hours. Otherwise trips start from your previous event, or Home.</small>
        </span>
        <input type="checkbox" checked={data.settings.useLocation !== false} onChange={(e) => void save({ useLocation: (e.target as HTMLInputElement).checked })} />
      </label>
      <p class="help">Keys are kept encrypted on this phone. Only the start and end points and times are sent to TomTom or Transport for NSW.</p>
    </section>
  );
}

/** One journey: drive (with and without tolls) or Sydney public transport. */
export function Journey({ journeyKey, onBack }: { journeyKey: string; onBack: () => void }) {
  const [mode, setMode] = useState<"drive" | "transit">("drive");
  const [drive, setDrive] = useState<Drive | null>(null);
  const [transit, setTransit] = useState<Transit | null>(null);
  const [problem, setProblem] = useState("");
  const [busy, setBusy] = useState(false);
  const [draft, setDraft] = useState<string | null>(null);
  const k = encodeURIComponent(journeyKey);
  const load = async (refresh = false) => {
    setBusy(true);
    setProblem("");
    try {
      if (mode === "drive") setDrive(await api<Drive>(`journeys/drive?key=${k}${refresh ? "&refresh=1" : ""}`));
      else setTransit(await api<Transit>(`journeys/transit?key=${k}${refresh ? "&refresh=1" : ""}`));
    } catch (e) {
      setProblem((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  useEffect(() => void load(), [mode]);
  const r = mode === "drive" ? drive : transit;
  const best = drive?.options.reduce((a, b) => (Date.parse(b.leaveBy) > Date.parse(a.leaveBy) ? b : a), drive.options[0]);
  const late = best && best.lateMinutes > 0;
  const RUNNING = drive ? (
            <section class="section">
              <h2>Running late?</h2>
              {draft === null ? (
                <div class="inline">
                  <button class="btn" onClick={() => setDraft(drive.lateMessage)}>
                    Draft a late message
                  </button>
                  <button class="btn secondary" onClick={() => void api("journeys/on-my-way", { body: { key: journeyKey } }).then(() => toast("No more reminders for this trip"))}>
                    I'm on my way
                  </button>
                </div>
              ) : (
                <>
                  <textarea class="reply-draft" rows={3} value={draft} onInput={(e) => setDraft((e.target as HTMLTextAreaElement).value)} aria-label="Late message" />
                  <div class="inline">
                    <button class="btn" onClick={() => void copyText(draft).then(() => toast("Copied. Paste it to the person and send it yourself."))}>
                      Copy message
                    </button>
                    <button class="btn secondary" onClick={() => void api("share/app", { body: { app: "other", text: draft } }).catch(() => copyText(draft).then(() => toast("Copied. Paste it to the person and send it yourself.")))}>
                      <IconShare /> Share
                    </button>
                  </div>
                  <p class="help">DanDroid never sends it for you. Choose who gets it and press send yourself.</p>
                </>
              )}
            </section>
  ) : null;
  return (
    <>
      <Header title={mode === "drive" ? "Driving journey" : "Sydney public transport"} sub={r ? `${hm(r.start)} · ${r.title}` : "Today's plan"} onBack={onBack} />
      <div class="page plan-page">
        <div class="seg" role="tablist" aria-label="How">
          {(["drive", "transit"] as const).map((m) => (
            <button role="tab" aria-selected={mode === m} class={mode === m ? "on" : ""} onClick={() => setMode(m)}>
              {m === "drive" ? "Drive" : "Public transport"}
            </button>
          ))}
        </div>
        {problem ? (
          <section class="section">
            <p role="alert">{problem}</p>
            <button class="btn secondary" onClick={() => void load(true)}>
              Try again
            </button>
          </section>
        ) : !r ? (
          <p class="muted" role="status">Checking…</p>
        ) : mode === "drive" && drive && best ? (
          <>
            {late ? (
              <div class="callout" role="alert">
                <span class="sq">
                  <IconBell />
                </span>
                <span class="what">
                  <b>Leave now</b>
                  <span class="status">You'd arrive about {best.lateMinutes} minutes late</span>
                  <span>Fastest route right now: {best.tolls ? "with tolls" : "without tolls"}</span>
                </span>
              </div>
            ) : null}
            {late ? RUNNING : null}
            <section class="section">
              <h2>Leave by</h2>
              <div class="big-time">{hm(best.leaveBy)}</div>
              {Date.parse(best.leaveBy) < Date.now() ? <p class="past">That was {Math.max(1, Math.round((Date.now() - Date.parse(best.leaveBy)) / 60_000))} minutes ago</p> : null}
              <p class="muted">
                Arrive by {hm(drive.start)} at {drive.destination}
              </p>
              <div class="kv">
                <span>Route</span>
                <strong>{best.tolls ? "With tolls" : "Avoid tolls"}</strong>
              </div>
              <div class="kv">
                <span>Drive with traffic</span>
                <strong>{best.minutes} min</strong>
              </div>
              <div class="kv">
                <span>Traffic delay</span>
                <strong>{best.delayMinutes} min</strong>
              </div>
              <div class="kv">
                <span>Arrive if you leave now</span>
                <strong>{hm(best.arrive)}</strong>
              </div>
              <a class="btn" href={`${drive.mapsUrl}${best.tolls ? "" : "&avoid=tolls"}`} target="_blank" rel="noopener">
                Open in Google Maps
              </a>
              {drive.options
                .filter((o) => o !== best)
                .map((o) => (
                  <p class="alt-route" key={String(o.tolls)}>
                    <span>
                      <strong>{o.tolls ? "With tolls" : "Avoid tolls"}</strong> · {o.minutes} min · arrive {hm(o.arrive)}
                      {o.lateMinutes > 0 ? ` · ${o.lateMinutes} min late` : ""}
                    </span>
                    <a class="linkish" href={`${drive.mapsUrl}${o.tolls ? "" : "&avoid=tolls"}`} target="_blank" rel="noopener">
                      Open this route
                    </a>
                  </p>
                ))}
            </section>
            {drive.incidents?.length ? (
              <section class="section">
                <h2>On your route</h2>
                {drive.incidents.map((i) => (
                  <div class="kv" key={i.id}>
                    <span>
                      {i.kind.charAt(0).toUpperCase() + i.kind.slice(1)}
                      {i.road ? ` on ${i.road}` : ""}
                      {drive.options.length > 1 && i.route !== "both" ? (i.route === "toll" ? " (with tolls route)" : " (avoid tolls route)") : ""}
                    </span>
                    <strong>{i.delayMinutes ? `${i.delayMinutes} min delay` : "No delay given"}</strong>
                  </div>
                ))}
              </section>
            ) : null}
            <p class="help">
              Includes {drive.bufferMinutes} min to park and walk. Start: {drive.origin}. Live traffic from TomTom, checked {hm(drive.checkedAt)}.{" "}
              <button class="linkish" disabled={busy} onClick={() => void load(true)}>
                Check again
              </button>
            </p>
            {late ? null : RUNNING}
          </>
        ) : mode === "transit" && transit ? (
          <>
            {transit.problem ? <p role="status">{transit.problem}</p> : null}
            {(() => {
              const o = transit.options[0];
              if (!o || (!o.delayMinutes && !o.alerts.length)) return null;
              return (
                <div class="callout" role="alert">
                  <span class="sq">
                    <IconBell />
                  </span>
                  <span class="what">
                    <b>{o.delayMinutes ? "Service delayed" : "Service alert"}</b>
                    {o.delayMinutes ? <span class="status">Running about {o.delayMinutes} minutes late</span> : null}
                    {o.alerts[0] ? <span>{o.alerts[0]}</span> : null}
                  </span>
                </div>
              );
            })()}
            {transit.options.map((o, i) => (
              <section class="section" key={i}>
                <h2>
                  {i === 0 ? "Suggested journey" : `Option ${i + 1}`} · {o.minutes} min
                </h2>
                <ol class="timeline">
                  {o.legs.map((l, n) => (
                    <li key={n} class={l.realtime ? "confirmed" : "likely"}>
                      <span class="t">{hm(l.depart)}</span>
                      <span class="mark" aria-hidden="true" />
                      <span class="what">
                        <strong>{l.mode === "Walk" ? `Walk to ${l.to}` : `${l.line ? `${l.line} ` : ""}${l.mode} to ${l.to}`}</strong>
                        <small>
                          From {l.from} · arrive {hm(l.arrive)}
                          {l.delayMinutes ? ` · ${l.delayMinutes} min late` : ""}
                          {l.mode !== "Walk" ? (l.realtime ? " · live" : " · timetable") : ""}
                        </small>
                      </span>
                    </li>
                  ))}
                </ol>
                {o.alerts.map((a) => (
                  <SignRow key={a} icon={<IconBell />} title="Service alert" note={a} />
                ))}
                <a class="btn" href={transit.mapsUrl} target="_blank" rel="noopener">
                  Open in Google Maps
                </a>
              </section>
            ))}
            <p class="help">
              {transit.live ? "Live times" : "Timetable times (no live data right now)"} from Transport for NSW, checked {hm(transit.checkedAt)}.{" "}
              <button class="linkish" disabled={busy} onClick={() => void load(true)}>
                Check again
              </button>
            </p>
          </>
        ) : null}
      </div>
    </>
  );
}

