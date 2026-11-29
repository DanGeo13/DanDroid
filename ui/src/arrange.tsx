import { useEffect, useRef, useState } from "preact/hooks";
import { api } from "./api.ts";
import { CardView } from "./chat.tsx";
import { IconBack } from "./icons.tsx";
import type { Card } from "./types.ts";

type Calendar = { accountId: string; calendarId: string; name: string; accountAlias: string; accessRole: string };
type Destination = Pick<Calendar, "accountId" | "calendarId" | "name" | "accountAlias">;
type Calendars = { calendars: Calendar[]; destination: Destination | null };
type Slot = { start: string; end: string };
type Check = { status: "available" | "conflict" | "unverified"; requested: Slot; conflicts: (Slot & { title: string; calendar: string })[]; alternatives: Slot[]; unchecked: string[] };
type Draft = { summary: string; location: string; preferred: string; durationMinutes: number; bufferMinutes: number };
type Appointment = { id: string; event: { summary: string; start: string; location?: string }; calendar: string; status: "pending" | "verifying" | "synced" | "needs-attention"; detail?: string; link?: string };
const minute = 60_000;
const keyFor = (calendar: Pick<Calendar, "accountId" | "calendarId">) => JSON.stringify([calendar.accountId, calendar.calendarId]);
const time = (value: string) => new Date(value).toLocaleTimeString("en-AU", { hour: "numeric", minute: "2-digit" });
const date = (value: string) => new Date(value).toLocaleDateString("en-AU", { weekday: "short", day: "numeric", month: "short", year: "numeric" });
const randomId = () => Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte) => byte.toString(16).padStart(2, "0")).join("");
const syncStatus = { pending: "Waiting to sync", verifying: "Checking Google Calendar", synced: "Synced to Google Calendar", "needs-attention": "Calendar sync needs attention" };

function localDateTime(value: string) {
  const parsed = new Date(value);
  if (!Number.isFinite(parsed.getTime())) throw new Error("Choose a valid start date and time.");
  const local = new Date(parsed.getTime() - parsed.getTimezoneOffset() * minute).toISOString().slice(0, 16);
  if (local !== value) throw new Error("That local time doesn’t exist because the clocks change. Choose another time.");
  return parsed;
}

export function ArrangeTime({ onBack, openSettings }: { onBack: () => void; openSettings: () => void }) {
  const [calendars, setCalendars] = useState<Calendars | null>(null);
  const [calendarError, setCalendarError] = useState("");
  const [calendarLoading, setCalendarLoading] = useState(false);
  const [selected, setSelected] = useState<string[]>([]);
  const [draft, setDraft] = useState<Draft>({ summary: "", location: "", preferred: "", durationMinutes: 30, bufferMinutes: 15 });
  const [result, setResult] = useState<(Check & { destination: Destination }) | null>(null);
  const [card, setCard] = useState<Card | null>(null);
  const [appointments, setAppointments] = useState<Appointment[]>([]);
  const [appointmentsError, setAppointmentsError] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [feedback, setFeedback] = useState("");
  const action = useRef(false);
  const review = useRef<{ start: string; id: string } | null>(null);

  async function loadCalendars(refresh = false) {
    setCalendarError("");
    setCalendarLoading(true);
    try {
      setCalendars(await api<Calendars>("calendars" + (refresh ? "" : "?refresh=0")));
    } catch {
      setCalendarError("Couldn’t load your calendars. Try again.");
    } finally {
      setCalendarLoading(false);
    }
  }
  async function loadAppointments() {
    try {
      setAppointments((await api<{ appointments: Appointment[] }>("calendars/commitments")).appointments);
      setAppointmentsError(false);
    } catch {
      setAppointmentsError(true);
    }
  }
  useEffect(() => {
    void loadCalendars();
    void loadAppointments();
    const timer = setInterval(() => void loadAppointments(), 5000);
    return () => clearInterval(timer);
  }, []);
  const destination = calendars?.destination ?? null;

  async function run(fn: () => Promise<void>) {
    if (action.current) return;
    action.current = true;
    setBusy(true);
    setError("");
    try {
      await fn();
    } catch (problem) {
      setError(problem instanceof Error ? problem.message : "Couldn’t continue. Try again.");
    } finally {
      action.current = false;
      setBusy(false);
    }
  }

  async function check() {
    if (!destination) return;
    const preferred = localDateTime(draft.preferred);
    const end = preferred.getTime() + draft.durationMinutes * minute;
    const requested = { start: preferred.toISOString(), end: new Date(end).toISOString() };
    const startOfDay = new Date(preferred);
    startOfDay.setHours(0, 0, 0, 0);
    const nextDay = new Date(startOfDay);
    nextDay.setDate(nextDay.getDate() + 1);
    const sources = [destination, ...(calendars?.calendars.filter((item) => selected.includes(keyFor(item)) && keyFor(item) !== keyFor(destination)) ?? [])];
    try {
      const checked = await api<Check>("calendars/check-plan", { body: {
        preferredStart: requested.start,
        windowStart: new Date(Math.max(startOfDay.getTime(), preferred.getTime() - 120 * minute)).toISOString(),
        windowEnd: new Date(Math.max(end, Math.min(nextDay.getTime(), end + 120 * minute))).toISOString(),
        durationMinutes: draft.durationMinutes, bufferMinutes: draft.bufferMinutes,
        calendars: sources.map(({ accountId, calendarId }) => ({ accountId, calendarId })),
      } });
      setResult({ ...checked, destination });
    } catch (problem) {
      if ((problem as { status?: number })?.status === 400) throw problem;
      setResult({ status: "unverified", requested, alternatives: [], conflicts: [], unchecked: sources.map((item) => item.name), destination });
    }
  }

  async function requestReview(start: string) {
    if (!result) return;
    const checkedDestination = result.destination;
    if (!destination || keyFor(checkedDestination) !== keyFor(destination)) throw new Error("The destination changed. Edit the details and check again.");
    if (review.current?.start !== start) review.current = { start, id: randomId() };
    const id = review.current.id;
    const reply = await api<{ cardId?: string; saved?: boolean }>("calendars/commitments/review", { body: {
      id, summary: draft.summary, location: draft.location.trim(), start, durationMinutes: draft.durationMinutes,
      accountId: checkedDestination.accountId, calendarId: checkedDestination.calendarId,
    } });
    if (reply.saved) {
      setResult(null);
      review.current = null;
      setFeedback("Appointment saved. See its calendar status below.");
      await loadAppointments();
      return;
    }
    const pending = (await api<Card[]>("cards")).find((item) => item.id === reply.cardId);
    if (!pending) throw new Error("That approval expired. Review the appointment again.");
    setCard(pending);
  }

  const change = (patch: Partial<Draft>) => { setDraft((value) => ({ ...value, ...patch })); review.current = null; };
  return <>
    <div class="topbar"><button class="icon-btn" aria-label="Back" onClick={onBack}><IconBack /></button><h1>Arrange a time</h1></div>
    <div class="page payday-page arrange-page">
      {error ? <p role="alert">{error}</p> : null}
      {feedback ? <p role="status">{feedback}</p> : null}
      {calendarError ? <section class="section"><p role="alert">{calendarError}</p><button class="btn secondary" onClick={() => void loadCalendars(true)}>Try again</button></section> : null}
      {!calendars && !calendarError ? <p role="status">Loading calendars…</p> : null}
      {calendars && !destination ? <section class="section"><h2>Choose a Google Calendar</h2><p>Connect Google Calendar and choose where DanDroid should save appointments.</p><button class="btn" onClick={openSettings}>Open Connected apps</button></section> : null}

      {card ? <CardView card={card} showIcon={false} onError={() => setError("Couldn’t save your decision. Try again.")} onDone={() => void run(async () => {
        setCard(null);
        const id = review.current?.id;
        const list = (await api<{ appointments: Appointment[] }>("calendars/commitments")).appointments;
        setAppointments(list);
        setAppointmentsError(false);
        review.current = null;
        if (list.some((item) => item.id === id)) {
          setResult(null);
          setFeedback("Appointment saved. See its calendar status below.");
          setDraft({ summary: "", location: "", preferred: "", durationMinutes: 30, bufferMinutes: 15 });
        }
      })} /> : result ? (
        <section class="section">
          <h2>{result.status === "available" ? "Time available" : result.status === "conflict" ? "Calendar clash" : "Calendar check incomplete"}</h2>
          <p><strong>{draft.summary}</strong><br />{date(result.requested.start)} · {time(result.requested.start)} · {draft.durationMinutes} min{draft.location.trim() ? <><br />{draft.location.trim()}</> : null}</p>
          {result.conflicts.map((item, index) => <div class="payday-line" key={index}><div><strong>{item.title}</strong><small>{item.calendar} · {time(item.start)}–{time(item.end)}</small></div></div>)}
          {result.unchecked.length ? <p class="help">Couldn’t fully check {result.unchecked.join(", ")}.</p> : null}
          {result.alternatives.length ? <><h3>Times that fit</h3><div class="payday-actions">{result.alternatives.map((slot) => <button class="btn secondary" key={slot.start} disabled={busy} onClick={() => void run(() => requestReview(slot.start))}>Review {time(slot.start)}</button>)}</div></> : null}
          {result.status === "conflict" && !result.alternatives.length && !result.unchecked.length ? <p>No other time fits this search window.</p> : null}
          <p class="help">Checks your selected calendars. Other people’s availability hasn’t been checked.</p>
          <div class="payday-actions">
            {result.status !== "conflict" ? <button class="btn" disabled={busy} onClick={() => void run(() => requestReview(result.requested.start))}>{result.status === "available" ? "Review appointment" : "Review with incomplete check"}</button> : null}
            <button class="btn secondary" disabled={busy} onClick={() => { setResult(null); review.current = null; setError(""); }}>Edit details</button>
          </div>
        </section>
      ) : destination ? (
        <form class="section" onSubmit={(event) => { event.preventDefault(); if (calendarLoading) return; setFeedback(""); void run(check); }}>
          <h2>Appointment details</h2>
          <fieldset class="arrange-inputs" disabled={busy || calendarLoading}>
          <div class="field"><label for="arrange-title">Title</label><input id="arrange-title" required maxLength={120} value={draft.summary} onInput={(event) => change({ summary: event.currentTarget.value })} /></div>
          <div class="field"><label for="arrange-location">Venue, address or meeting link</label><input id="arrange-location" maxLength={240} value={draft.location} onInput={(event) => change({ location: event.currentTarget.value })} /></div>
          <div class="field"><label for="arrange-start">Preferred date and time</label><input id="arrange-start" type="datetime-local" required value={draft.preferred} onInput={(event) => change({ preferred: event.currentTarget.value })} /></div>
          <div class="arrange-fields">
            <div class="field"><label for="arrange-duration">Duration (minutes)</label><input id="arrange-duration" type="number" min="5" max="480" required value={draft.durationMinutes} onInput={(event) => change({ durationMinutes: Number(event.currentTarget.value) })} /></div>
            <div class="field"><label for="arrange-buffer">Buffer (minutes)</label><input id="arrange-buffer" type="number" min="0" max="180" required value={draft.bufferMinutes} onInput={(event) => change({ bufferMinutes: Number(event.currentTarget.value) })} /></div>
          </div>
          <p class="help">Saves to {destination.name} ({destination.accountAlias}). Checks up to two hours either side.</p>
          <details>
            <summary>Calendars to check</summary>
            <p class="help">{destination.name} is included.</p>
            {calendars?.calendars.filter((item) => keyFor(item) !== keyFor(destination)).map((item) => {
              const key = keyFor(item);
              const checked = selected.includes(key);
              return <label class="arrange-calendar" key={key}><input type="checkbox" checked={checked} disabled={!checked && selected.length >= 9} onChange={() => setSelected((items) => checked ? items.filter((other) => other !== key) : [...items, key])} />{item.name} ({item.accountAlias})</label>;
            })}
            <button class="btn secondary" type="button" onClick={() => void loadCalendars(true)}>Refresh calendars</button>
          </details>
          <button class="btn">{busy ? "Checking calendars…" : "Check calendars"}</button>
          </fieldset>
        </form>
      ) : null}

      {appointmentsError ? <p role="alert">Couldn’t load saved appointments.</p> : null}
      {appointments.length ? <section class="section">
        <h2>Saved appointments</h2>
        {[...appointments].sort((a, b) => a.event.start.localeCompare(b.event.start)).map((item) => <div class="arrange-saved" key={item.id}>
          <strong>{item.event.summary}</strong>
          <p>{date(item.event.start)} · {time(item.event.start)}{item.event.location ? <><br />{item.event.location}</> : null}</p>
          <p class="help">{syncStatus[item.status]} · {item.calendar}</p>
          {item.detail ? <p class="help">{item.detail}</p> : null}
          <div class="payday-actions">
            {item.link ? <a class="btn secondary" href={item.link}>Open in Google Calendar</a> : null}
            {item.status === "needs-attention" || item.status === "pending" ? <button class="btn secondary" disabled={busy} onClick={() => void run(async () => { await api(`calendars/commitments/${item.id}/recheck`, { body: {} }); await loadAppointments(); })}>Check sync</button> : null}
          </div>
        </div>)}
      </section> : null}
    </div>
  </>;
}
