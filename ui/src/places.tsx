import { useEffect, useState } from "preact/hooks";
import type { ComponentChildren } from "preact";
import { api } from "./api.ts";
import { toast } from "./actions.tsx";
import { IconArrow, IconBack, IconBell, IconCloudRain, IconPlus, IconRing } from "./icons.tsx";

type Stop = { key: string; start: string; title: string; venue?: string; place?: { id: string; name: string; district?: string }; confidence: "confirmed" | "likely" | "unknown"; ambiguous?: string[]; note: string; home?: boolean; calendar?: string };
type Day = { day: "today" | "tomorrow"; date: string; stops: Stop[]; checkedAt: string; unchecked: string[]; problem?: string };
type Place = { id: string; name: string; aliases: string[]; address?: string; district?: string; bufferMinutes: number; lat?: number; lon?: number; home?: boolean; work?: boolean };
type WorkRules = { calendars: { accountId: string; calendarId: string }[]; keywords: string[] };
type Cal = { accountId: string; accountAlias: string; calendarId: string; name: string; primary: boolean };
type Related = { key: string; title: string; start: string; place: string };
type WarningView = { id: string; title: string; link: string; issued?: string; expires?: string; districts: string[]; related: Related[] };
type Weather = { enabled: boolean; checkedAt: string | null; ok: boolean; error?: string; stale: boolean; placesWithDistrict: number; affecting: WarningView[]; other: WarningView[]; tomorrow: Related[]; nextCheck: string | null; sourceUrl: string };

const hm = (iso: string) => {
  const d = new Date(iso);
  return `${d.getHours() % 12 || 12}:${String(d.getMinutes()).padStart(2, "0")}${d.getHours() < 12 ? " am" : " pm"}`;
};
const shortName = (title: string) => title.replace(/\s+for\s+.*$/i, "");
const isToday = (iso: string) => new Date(iso).toDateString() === new Date().toDateString();
/** "9:30 am", or "Tomorrow 9:30 am" for a plan that isn't today. */
const when = (iso: string) => (isToday(iso) ? hm(iso) : `Tomorrow ${hm(iso)}`);
const confidenceLabel = { confirmed: "confirmed", likely: "likely", unknown: "to confirm" } as const;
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

/** A destination row in the sign world: drawn pictogram in a black square, title and note, arrow at the edge. */
export function SignRow({ icon, title, note, onClick, href, urgent }: { icon: ComponentChildren; title: ComponentChildren; note?: ComponentChildren; onClick?: () => void; href?: string; urgent?: boolean }) {
  const body = (
    <>
      <span class={urgent ? "sign-sq urgent" : "sign-sq"}>{icon}</span>
      <span class="sign-what">
        <strong>{title}</strong>
        {note ? <small>{note}</small> : null}
      </span>
      {onClick || href ? (
        <span class="sign-go">
          <IconArrow />
        </span>
      ) : null}
    </>
  );
  if (href)
    return (
      <a class="sign-row" href={href} target="_blank" rel="noopener">
        {body}
      </a>
    );
  if (onClick)
    return (
      <button class="sign-row" onClick={onClick}>
        {body}
      </button>
    );
  return <div class="sign-row">{body}</div>;
}

/** Places: where your calendar says you'll be, venues to confirm, saved places and a one-time location check. */
export function Places({ onBack, openWeather }: { onBack: () => void; openWeather: () => void }) {
  const [day, setDay] = useState<"today" | "tomorrow">("today");
  const [data, setData] = useState<Day | null>(null);
  const [places, setPlaces] = useState<{ places: Place[]; districts: string[]; settings?: { work?: WorkRules } } | null>(null);
  const [editing, setEditing] = useState<Place | "new" | null>(null);
  const [busy, setBusy] = useState(false);
  const [located, setLocated] = useState<string>("");
  const loadDay = (refresh = false) => void api<Day>(`places/expected?day=${day}${refresh ? "&refresh=1" : ""}`).then(setData).catch((e) => setData({ day, date: "", stops: [], checkedAt: "", unchecked: [], problem: (e as Error).message }));
  const loadPlaces = () => void api("places").then(setPlaces).catch(() => {});
  useEffect(() => loadDay(), [day]);
  useEffect(loadPlaces, []);
  const toConfirm = (data?.stops ?? []).filter((s) => !s.home && (s.ambiguous?.length || s.confidence === "unknown"));
  const choose = async (stop: Stop, value: { placeId?: string; venue?: string }) => {
    setBusy(true);
    try {
      await api("places/venue", { body: { key: stop.key, ...value } });
      toast("Venue saved");
      loadDay();
    } catch (e) {
      fail(e);
    } finally {
      setBusy(false);
    }
  };
  const checkOnce = async (saveTo?: string) => {
    setBusy(true);
    try {
      const r = await api("places/check-location", { body: saveTo ? { saveTo } : {} });
      setLocated(!r.ok ? r.problem : saveTo ? "Saved this position for the place." : r.at ? `You're at ${r.at.name}.` : "You're not at a saved place.");
      if (saveTo) loadPlaces();
    } catch (e) {
      setLocated((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <Header title="Places" sub="Based on events in your calendar" onBack={onBack} />
      <div class="page plan-page">
        <div class="seg" role="tablist" aria-label="Day">
          {(["today", "tomorrow"] as const).map((d) => (
            <button role="tab" aria-selected={day === d} class={day === d ? "on" : ""} onClick={() => setDay(d)}>
              {d === "today" ? "Today" : "Tomorrow"}
            </button>
          ))}
        </div>

        <section class="section">
          <h2>Expected locations</h2>
          {!data ? (
            <p class="muted" role="status">Reading your calendar…</p>
          ) : data.problem ? (
            <p role="alert">{data.problem}</p>
          ) : !data.stops.length ? (
            <p class="muted">Nothing with a time in your calendar {day === "today" ? "today" : "tomorrow"}.</p>
          ) : (
            <ol class="timeline">
              {data.stops.map((s) => (
                <li key={s.key} class={s.home ? "confirmed" : s.confidence}>
                  <span class="t">{s.home ? "" : hm(s.start)}</span>
                  <span class="mark" aria-hidden="true" />
                  <span class="what">
                    <strong>{s.title}</strong>
                    <small>
                      {s.home ? s.note : [s.place?.name ?? s.venue, s.place ? s.note : s.venue ? "Calendar venue" : s.note, confidenceLabel[s.confidence]].filter(Boolean).join(" · ")}
                    </small>
                  </span>
                </li>
              ))}
            </ol>
          )}
          {data?.unchecked?.length ? <p class="help">Couldn't fully read: {data.unchecked.join(", ")}. Some plans may be missing.</p> : null}
          {data?.checkedAt ? (
            <button class="linkish" onClick={() => loadDay(true)}>
              Checked {hm(data.checkedAt)} · check again
            </button>
          ) : null}
        </section>

        {toConfirm.length ? (
          <section class="section">
            <h2>Venue to confirm</h2>
            {toConfirm.map((s) => (
              <VenueChooser key={s.key} stop={s} places={places?.places ?? []} busy={busy} onChoose={(v) => choose(s, v)} />
            ))}
          </section>
        ) : null}

        <section class="section">
          <div class="section-head">
            <h2>Saved places</h2>
            <button class="btn small" onClick={() => setEditing("new")}>
              <IconPlus /> Add place
            </button>
          </div>
          {editing ? (
            <PlaceForm place={editing === "new" ? null : editing} districts={places?.districts ?? []} onDone={() => (setEditing(null), loadPlaces(), loadDay(true))} />
          ) : null}
          {!places?.places.length && !editing ? <p class="muted">Add Home and the places you go often. Give each a weather district so DanDroid can match warnings.</p> : null}
          {places?.places.map((p) => (
            <div class="place-row" key={p.id}>
              <button class="place-main" onClick={() => setEditing(p)} aria-label={`Edit ${p.name}`}>
                <span class="sign-sq">
                  <IconRing />
                </span>
                <span class="sign-what">
                  <strong>
                    {p.name}
                    {p.home ? <span class="pill">Home</span> : null}
                    {p.work ? <span class="pill">Work</span> : null}
                  </strong>
                  <small>{[p.address, p.district ? `${p.district} district` : "No weather district", `${p.bufferMinutes} min buffer`, p.lat !== undefined ? "position saved" : ""].filter(Boolean).join(" · ")}</small>
                </span>
              </button>
              <button class="btn secondary small" disabled={busy} onClick={() => void checkOnce(p.id)} aria-label={`Save my current position for ${p.name}`}>
                I'm here
              </button>
            </div>
          ))}
        </section>

        <section class="section">
          <h2>Location sharing</h2>
          <div class="kv">
            <span>Default</span>
            <strong>Calendar and saved places</strong>
          </div>
          <p class="help">DanDroid never tracks you. Check your phone's location once when you want to know which saved place you're at. Journeys can also check it once before a trip (switch that off in Journeys).</p>
          <button class="btn" disabled={busy} onClick={() => void checkOnce()}>
            Check location once
          </button>
          {located ? (
            <p role="status" class="located">
              {located}
            </p>
          ) : null}
        </section>

        <WorkEvents rules={places?.settings?.work} hasWork={Boolean(places?.places.some((p) => p.work))} onSaved={() => (loadPlaces(), loadDay(true))} />

        <section class="section">
          <SignRow icon={<IconCloudRain />} title="Weather warnings" note="For the places in these plans" onClick={openWeather} />
        </section>
      </div>
    </>
  );
}

function VenueChooser({ stop, places, busy, onChoose }: { stop: Stop; places: Place[]; busy: boolean; onChoose: (v: { placeId?: string; venue?: string }) => void }) {
  const [open, setOpen] = useState(false);
  const [typed, setTyped] = useState("");
  const [placeId, setPlaceId] = useState("");
  const byName = (n: string) => places.find((p) => p.name.toLowerCase() === n.toLowerCase());
  return (
    <div class="venue">
      <SignRow icon={<IconRing />} title={`${stop.title} · ${hm(stop.start)}`} note={stop.note} />
      {!open ? (
        <button class="btn" onClick={() => setOpen(true)}>
          Choose venue
        </button>
      ) : (
        <div class="venue-other">
          {stop.ambiguous?.length ? (
            <div class="inline">
              {stop.ambiguous.map((option) => {
                const p = byName(option);
                return (
                  <button class="btn secondary small" disabled={busy} onClick={() => onChoose(p ? { placeId: p.id } : { venue: option })}>
                    {option}
                  </button>
                );
              })}
            </div>
          ) : null}
          {places.length ? (
            <select aria-label="Choose a saved place" value={placeId} onChange={(e) => setPlaceId((e.target as HTMLSelectElement).value)}>
              <option value="">A saved place…</option>
              {places.map((p) => (
                <option value={p.id}>{p.name}</option>
              ))}
            </select>
          ) : null}
          <input aria-label="Or type the venue" placeholder="Or type the venue" value={typed} maxLength={200} onInput={(e) => setTyped((e.target as HTMLInputElement).value)} />
          <div class="inline">
            {placeId || typed.trim() ? (
              <button class="btn small" disabled={busy} onClick={() => onChoose(placeId ? { placeId } : { venue: typed.trim() })}>
                Use this venue
              </button>
            ) : null}
            <button class="btn secondary small" onClick={() => setOpen(false)}>
              Cancel
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

/** Which events are work: a work calendar, or words in the title. Work events with no address go to Work. */
function WorkEvents({ rules, hasWork, onSaved }: { rules?: WorkRules; hasWork: boolean; onSaved: () => void }) {
  const [cals, setCals] = useState<Cal[] | null>(null);
  const [picked, setPicked] = useState<WorkRules["calendars"]>([]);
  const [words, setWords] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    setPicked(rules?.calendars ?? []);
    setWords((rules?.keywords ?? []).join(", "));
  }, [JSON.stringify(rules)]);
  useEffect(() => void api<{ calendars: Cal[] }>("calendars?refresh=0").then((d) => setCals(d.calendars ?? [])).catch(() => setCals([])), []);
  const on = (c: Cal) => picked.some((p) => p.accountId === c.accountId && p.calendarId === c.calendarId);
  const toggle = (c: Cal) => setPicked(on(c) ? picked.filter((p) => !(p.accountId === c.accountId && p.calendarId === c.calendarId)) : [...picked, { accountId: c.accountId, calendarId: c.calendarId }]);
  const save = async () => {
    setBusy(true);
    try {
      await api("places/settings", { method: "PUT", body: { work: { calendars: picked, keywords: words } } });
      toast("Work events saved");
      onSaved();
    } catch (e) {
      fail(e);
    } finally {
      setBusy(false);
    }
  };
  return (
    <section class="section">
      <h2>Work events</h2>
      <p class="help">Work events with no address (or just a room, like "Room 4") are planned at your Work place. Off-site addresses are kept.</p>
      {!hasWork ? <p class="help">Tick "This is work" on one of your saved places first.</p> : null}
      <h3 class="sub">Work calendars</h3>
      {cals === null ? <p class="muted">Loading calendars…</p> : !cals.length ? <p class="muted">No calendars found. Connect Google Calendar in Settings → Connected apps.</p> : null}
      {cals?.map((c) => (
        <label class="toggle" key={`${c.accountId}:${c.calendarId}`}>
          <span>
            {c.name}
            <small class="muted block">{c.accountAlias}</small>
          </span>
          <input type="checkbox" checked={on(c)} onChange={() => toggle(c)} />
        </label>
      ))}
      <div class="field">
        <label for="work-words">Words that mean work (in the event title)</label>
        <input id="work-words" value={words} maxLength={400} onInput={(e) => setWords((e.target as HTMLInputElement).value)} placeholder="staff, meeting, class, yard duty" />
      </div>
      <button class="btn" disabled={busy} onClick={() => void save()}>
        Save work events
      </button>
    </section>
  );
}

function PlaceForm({ place, districts, onDone }: { place: Place | null; districts: string[]; onDone: () => void }) {
  const [busy, setBusy] = useState(false);
  const save = async (form: HTMLFormElement) => {
    const f = new FormData(form);
    setBusy(true);
    try {
      const body = { name: f.get("name"), aliases: f.get("aliases"), address: f.get("address"), district: f.get("district") || undefined, bufferMinutes: Number(f.get("buffer") || 10), home: f.get("home") === "on", work: f.get("work") === "on" };
      await api(place ? `places/${place.id}` : "places", { method: place ? "PUT" : "POST", body });
      toast("Place saved");
      onDone();
    } catch (e) {
      fail(e);
    } finally {
      setBusy(false);
    }
  };
  const remove = async () => {
    if (!place || !confirm(`Remove ${place.name}?`)) return;
    await api(`places/${place.id}`, { method: "DELETE" }).catch(() => {});
    onDone();
  };
  return (
    <form class="place-form" onSubmit={(e) => (e.preventDefault(), void save(e.currentTarget))}>
      <div class="field">
        <label for="pl-name">Name</label>
        <input id="pl-name" name="name" required maxLength={80} value={place?.name ?? ""} placeholder="Home, School, Gym…" />
      </div>
      <div class="field">
        <label for="pl-aliases">Other names your calendar uses (optional)</label>
        <input id="pl-aliases" name="aliases" maxLength={300} value={place?.aliases.join(", ") ?? ""} placeholder="work, staff room" />
      </div>
      <div class="field">
        <label for="pl-address">Address (optional)</label>
        <input id="pl-address" name="address" maxLength={200} value={place?.address ?? ""} />
      </div>
      <div class="field">
        <label for="pl-district">Weather district</label>
        <select id="pl-district" name="district" value={place?.district ?? ""}>
          <option value="">Not set (no weather warnings)</option>
          {districts.map((d) => (
            <option value={d}>{d}</option>
          ))}
        </select>
      </div>
      <div class="field">
        <label for="pl-buffer">Minutes to park and walk in</label>
        <input id="pl-buffer" name="buffer" type="number" min={0} max={120} value={place?.bufferMinutes ?? 10} />
      </div>
      <label class="toggle">
        <span>This is home (where days start)</span>
        <input type="checkbox" name="home" checked={Boolean(place?.home)} />
      </label>
      <label class="toggle">
        <span>This is work (where work events happen)</span>
        <input type="checkbox" name="work" checked={Boolean(place?.work)} />
      </label>
      <div class="inline" style={{ marginTop: ".6rem" }}>
        <button class="btn" disabled={busy}>
          Save place
        </button>
        <button type="button" class="btn secondary" disabled={busy} onClick={onDone}>
          Cancel
        </button>
        {place ? (
          <button type="button" class="btn secondary" disabled={busy} onClick={() => void remove()}>
            Remove
          </button>
        ) : null}
      </div>
    </form>
  );
}

/** Weather: Bureau of Meteorology warnings that overlap places in your plans. */
export function WeatherScreen({ onBack, openPlaces }: { onBack: () => void; openPlaces: () => void }) {
  const [w, setW] = useState<Weather | null>(null);
  const [busy, setBusy] = useState(false);
  const load = () => void api<Weather>("weather").then(setW).catch(() => {});
  const refresh = async () => {
    setBusy(true);
    try {
      setW(await api<Weather>("weather/refresh", { body: {} }));
    } catch (e) {
      fail(e);
    } finally {
      setBusy(false);
    }
  };
  useEffect(() => {
    load();
  }, []);
  const lead = w?.affecting[0];
  return (
    <>
      <Header title="Weather" sub="Warnings for places in your plans" onBack={onBack} />
      <div class="page plan-page">
        {!w ? (
          <p class="muted" role="status">Loading…</p>
        ) : (
          <>
            {lead ? (
              <a class="callout" href={lead.link} target="_blank" rel="noopener">
                <span class="sq">
                  <IconBell />
                </span>
                <span class="what">
                  <b>{shortName(lead.title)}</b>
                  <span class="status">
                    {lead.expires ? `Until ${hm(lead.expires)} · ` : "Current · "}
                    {lead.related.length === 1 ? "1 plan" : `${lead.related.length} plans`}
                  </span>
                  <span>Official warning area includes {[...new Set(lead.related.map((r) => r.place))].join(", ")}</span>
                </span>
                <span class="go">
                  <IconArrow />
                </span>
              </a>
            ) : (
              <div class="callout calm" role="status">
                <span class="what">
                  <b>{!w.checkedAt ? "Not checked yet" : w.stale ? "Warnings unknown right now" : "No warnings for your plans"}</b>
                  <span>{!w.checkedAt ? "Tap Check now." : w.stale ? "The last check failed or is old. This isn't an all clear." : "For the places in your plans over the next 24 hours."}</span>
                </span>
              </div>
            )}

            {w.affecting.map((x) => (
              <section class="section" key={x.id}>
                <h2>{w.affecting.length > 1 ? `Related plans · ${shortName(x.title)}` : "Related plans"}</h2>
                {x.related.map((r) => (
                  <SignRow key={r.key} icon={<IconRing />} title={`${r.key.startsWith("home:") ? "All day" : when(r.start)} · ${r.title}`} note={r.place} onClick={openPlaces} />
                ))}
              </section>
            ))}

            <section class="section">
              <h2>Bureau of Meteorology</h2>
              <div class="kv">
                <span>Checked</span>
                <strong>{w.checkedAt ? hm(w.checkedAt) : "Not yet"}</strong>
              </div>
              {lead ? (
                <div class="kv">
                  <span>Warning ends</span>
                  <strong>{lead.expires ? hm(lead.expires) : "Not stated"}</strong>
                </div>
              ) : null}
              {w.error ? <p role="alert">{w.error}</p> : null}
              {w.stale && w.checkedAt ? <p class="help">This check is out of date, so warnings are unknown.</p> : null}
              <div class="inline">
                <a class="btn" href={lead?.link ?? w.sourceUrl} target="_blank" rel="noopener">
                  Read official warning
                </a>
                <button class="btn secondary" disabled={busy} onClick={() => void refresh()}>
                  {busy ? "Checking…" : "Check now"}
                </button>
              </div>
              <p class="help">From the Bureau of Meteorology's NSW warnings. DanDroid tells you once per warning for each affected plan. Always follow the official warning.</p>
            </section>

            {w.tomorrow.length ? (
              <section class="section">
                <h2>Tomorrow</h2>
                {w.tomorrow.map((r) => (
                  <SignRow key={r.key} icon={<IconRing />} title={`${hm(r.start)} · ${r.title}`} note={w.affecting.some((x) => x.related.some((y) => y.key === r.key)) ? `${r.place} · in the current warning area` : `${r.place} · checked again ${w.enabled ? "every hour" : "when you tap Check now"}`} onClick={openPlaces} />
                ))}
              </section>
            ) : null}

            {w.placesWithDistrict === 0 ? (
              <section class="section">
                <h2>Add a weather district</h2>
                <p class="help">Give your saved places a weather district so DanDroid can match warnings to your plans.</p>
                <button class="btn secondary" onClick={openPlaces}>
                  Open places
                </button>
              </section>
            ) : null}

            {w.other.length ? (
              <section class="section">
                <h2>Other NSW warnings</h2>
                {w.other.slice(0, 8).map((x) => (
                  <a class="plain-row" key={x.id} href={x.link} target="_blank" rel="noopener">
                    {x.title}
                  </a>
                ))}
              </section>
            ) : null}

            <section class="section">
              <label class="toggle">
                <span>Check warnings every hour</span>
                <input type="checkbox" checked={w.enabled} onChange={(e) => void api<Weather>("weather/settings", { method: "PUT", body: { enabled: (e.target as HTMLInputElement).checked } }).then(setW)} />
              </label>
            </section>
          </>
        )}
      </div>
    </>
  );
}
