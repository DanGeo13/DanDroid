import { useEffect, useRef, useState } from "preact/hooks";
import type { ComponentChildren } from "preact";
import { api } from "./api.ts";
import { FrolloImport } from "./frollo.tsx";
import { CardView } from "./chat.tsx";
import type { Card } from "./types.ts";
import { IconArrow, IconBack, IconBell, IconCalendar, IconCar, IconClock, IconCloudRain, IconDoc, IconNews, IconRing } from "./icons.tsx";
import { SignRow } from "./places.tsx";
import { ScreenHeader } from "./nav/header.tsx";

type Pay = { amountCents: number; firstPayDate: string; cycleDays: number };
type Expense = { id: string; title: string; kind: "bill" | "maintenance"; amountCents: number; nextDueDate: string | null; frequency: string };
type Goal = { id: string; title: string; targetCents: number; savedCents: number; perPayCents: number | null; dueDate: string; expenseId?: string; entries: { id: string; amountCents: number; date: string }[] };
type Reminder = { expenseId: string; dueDate: string; at: string };
type Payment = { expenseId: string; dueDate: string; status: "handed-off" | "scheduled" };
type Overview = { payments?: Payment[]; reminders?: Reminder[]; pay: Pay | null; nextPayDate: string | null; leftCents: number | null; recurringCents: number; oneOffCents: number; savingCents: number; expenses: Expense[]; goals: Goal[] };
type Edit = "pay" | "expense" | "goal" | { goal: Goal };

const frequencies = { once: "Once", weekly: "Weekly", fortnightly: "Fortnightly", monthly: "Monthly", quarterly: "Quarterly", yearly: "Yearly" };
const currency = new Intl.NumberFormat("en-AU", { style: "currency", currency: "AUD" });
const dollars = (cents: number) => currency.format(cents / 100);
const dateLabel = (date: string) => new Date(date + "T12:00:00").toLocaleDateString("en-AU", { day: "numeric", month: "short", year: "numeric" });
function localDate(date: Date) {
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

export const todayDate = () => localDate(new Date());
function reminderInputDate(at?: string) {
  const date = at ? new Date(at) : new Date(Date.now() + 60 * 60_000);
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${localDate(date)}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function cents(value: FormDataEntryValue | null) {
  const amount = String(value ?? "");
  if (!/^\d+(?:\.\d{1,2})?$/.test(amount)) throw new Error("Enter dollars and up to two decimal places.");
  const [whole, fraction = ""] = amount.split(".");
  return Number(whole) * 100 + Number(fraction.padEnd(2, "0"));
}

function useOverview() {
  const [data, setData] = useState<Overview | null>(null);
  const [error, setError] = useState("");
  const latest = useRef(0);
  async function load() {
    const request = ++latest.current;
    setError("");
    try {
      const result = await api<Overview>("payday");
      if (request === latest.current) setData(result);
    } catch {
      if (request === latest.current) setError("Couldn’t load the tracker. Try again.");
    }
  }
  useEffect(() => {
    void load();
    return () => { latest.current++; };
  }, []);
  return { data, error, load };
}

const Header = ScreenHeader;

function Status({ error, load }: { error: string; load: () => void }) {
  return error ? <div class="section"><p role="alert">{error}</p><button class="btn secondary" onClick={load}>Try again</button></div> : <p class="muted" role="status">Loading tracker…</p>;
}

const openExpenses = (expenses: Expense[]) => expenses.filter((expense) => expense.nextDueDate !== null).sort((a, b) => a.nextDueDate!.localeCompare(b.nextDueDate!));

type Stop = { key: string; start: string; title: string; venue?: string; place?: { id: string; name: string }; home?: boolean };
type DayPlans = { stops: Stop[]; problem?: string; connect?: boolean };
type TodayJourney = { key: string; title: string; start: string; place?: string; onMyWay: boolean; drive: { options: { leaveBy: string; lateMinutes: number }[] } | null };
const hm = (iso: string) => {
  const d = new Date(iso);
  return `${d.getHours() % 12 || 12}:${String(d.getMinutes()).padStart(2, "0")} ${d.getHours() < 12 ? "am" : "pm"}`;
};

const cache = new Map<string, unknown>();
export function useRoute<T>(path: string) {
  const [data, setData] = useState<T | null>(() => cache.get(path) as T ?? null);
  const [error, setError] = useState("");
  const [revision, refresh] = useState(0);
  useEffect(() => {
    let live = true;
    setError("");
    const timer = setTimeout(() => live && setError("Taking longer than usual."), 8000);
    api<T>(path).then((value) => {
      if (!live) return;
      cache.set(path, value);
      setData(value);
      setError("");
    }).catch((e) => live && setError(e.message || "Couldn't load this.")).finally(() => clearTimeout(timer));
    return () => { live = false; clearTimeout(timer); };
  }, [path, revision]);
  return { data, error, retry: () => refresh((n) => n + 1) };
}

export function useDay() {
  const journeys = useRoute<{ journeys: TodayJourney[] }>("journeys");
  const todayPlans = useRoute<DayPlans>("places/expected?day=today");
  const weather = useRoute<{ affecting?: { title: string; related: { place: string }[] }[] }>("weather");
  const x = weather.data?.affecting?.[0];
  const warning = x ? { title: x.title.replace(/\s+for\s+.*$/i, ""), places: [...new Set(x.related.map((r) => r.place))], plans: x.related.length } : null;
  const journeyKeys = new Set((journeys.data?.journeys ?? []).map((j) => j.key));
  const todayStops = (todayPlans.data?.stops ?? []).filter((s) => !s.home);
  return { journeys, todayPlans, weather, warning, journeyKeys, todayStops };
}

export function upcomingPlans(day: ReturnType<typeof useDay>, now = new Date()) {
  const stops = new Map(day.todayStops.map((s) => [s.key, s]));
  for (const j of day.journeys.data?.journeys ?? []) {
    if (!stops.has(j.key)) stops.set(j.key, { ...j, venue: j.place, place: undefined });
  }
  return [...stops.values()].filter((s) => Date.parse(s.start) >= now.getTime() && localDate(new Date(s.start)) === localDate(now))
    .sort((a, b) => Date.parse(a.start) - Date.parse(b.start)).slice(0, 3);
}

type Next = { icon: ComponentChildren; title: string; status: string; note?: string; onClick: () => void };

function nextJourney(list: TodayJourney[], openJourney: (key: string) => void): Next | null {
  const now = Date.now();
  for (const j of list) {
    if (j.onMyWay || !j.drive?.options.length) continue;
    const best = j.drive.options.reduce((a, b) => (Date.parse(b.leaveBy) > Date.parse(a.leaveBy) ? b : a), j.drive.options[0]);
    const leave = Date.parse(best.leaveBy);
    if (leave - now > 60 * 60_000 || Date.parse(j.start) <= now) continue;
    const late = best.lateMinutes > 0 || leave <= now;
    return { icon: <IconClock />, title: late ? `Leave now for ${j.title}` : `Leave by ${hm(best.leaveBy)} for ${j.title}`, status: best.lateMinutes > 0 ? `About ${best.lateMinutes} min late` : `Starts ${hm(j.start)}`, note: j.place, onClick: () => openJourney(j.key) };
  }
  return null;
}

function nextBill(overview: Overview, openTracker: () => void): Next | null {
  const today = todayDate();
  const bills = overview.expenses.filter((e) => e.kind === "bill" && e.nextDueDate);
  const find = (id: string) => bills.find((e) => e.id === id);
  const waiting = (overview.payments ?? []).find((p) => p.status === "handed-off" && find(p.expenseId));
  const reminded = (overview.reminders ?? []).find((r) => Date.parse(r.at) <= Date.now() && find(r.expenseId));
  const overdue = bills.find((e) => e.nextDueDate! < today);
  const expense = (waiting && find(waiting.expenseId)) || (reminded && find(reminded.expenseId)) || overdue;
  if (!expense) return null;
  const isOverdue = expense.nextDueDate! < today;
  return { icon: <IconDoc />, title: `${expense.title} · ${dollars(expense.amountCents)}`, status: waiting && find(waiting.expenseId) === expense ? "Waiting for your OK" : isOverdue ? "Overdue" : `Due ${dateLabel(expense.nextDueDate!)}`, onClick: openTracker };
}

export function PlanRows({ plans, journeyKeys, openJourney, openPlaces }: { plans: Stop[]; journeyKeys: Set<string>; openJourney: (key: string) => void; openPlaces: () => void }) {
  return <>{plans.map((s) => {
    const where = s.place?.name || s.venue;
    return <SignRow key={s.key} icon={<IconRing />} title={`${hm(s.start)} · ${s.title}`} note={where || "No venue yet"} onClick={() => (where && journeyKeys.has(s.key) ? openJourney(s.key) : openPlaces())} />;
  })}</>;
}

type PlaceReminderRow = { id: string; place: string; when: "arrive" | "leave"; text: string };

/** Reminders that fire when you get to, or leave, a place. Shown only when there are some. */
function PlaceReminders() {
  const [rows, setRows] = useState<PlaceReminderRow[]>([]);
  const load = () => void api<{ reminders: PlaceReminderRow[] }>("place-reminders").then((r) => setRows(r.reminders)).catch(() => {});
  useEffect(load, []);
  if (!rows.length) return null;
  return <section class="section">
    <h2>Reminders at places</h2>
    {rows.map((r) => <div class="payday-line" key={r.id}>
      <div><strong>{r.text}</strong><small>{r.place} · {r.when === "arrive" ? "When I arrive" : "When I leave"}</small></div>
      <button class="btn secondary small" onClick={() => void api(`place-reminders/${r.id}`, { method: "DELETE" }).then(load).catch(() => {})} aria-label={`Cancel reminder: ${r.text}`}>Cancel</button>
    </div>)}
  </section>;
}

export function Today({ onBack, openTracker, openArrange, openPlaces, openWeather, openJourneys, openBriefing, openJourney }: { onBack: () => void; openTracker: () => void; openArrange: () => void; openPlaces: () => void; openWeather: () => void; openJourneys: () => void; openBriefing: () => void; openJourney: (key: string) => void }) {
  const { data, error, load } = useOverview();
  const { journeys, todayPlans, warning, journeyKeys, todayStops } = useDay();
  const tomorrowPlans = useRoute<DayPlans>("places/expected?day=tomorrow");
  const tomorrowStops = (tomorrowPlans.data?.stops ?? []).filter((s) => !s.home).slice(0, 5);
  // "Next" band: a journey first, then a bill waiting on Dan, then the weather warning, otherwise nothing.
  const nextItem: Next | null = nextJourney(journeys.data?.journeys ?? [], openJourney)
    ?? (data ? nextBill(data, openTracker) : null)
    ?? (warning ? { icon: <IconBell />, title: warning.title, status: `Weather · ${warning.plans === 1 ? "1 plan" : `${warning.plans} plans`}`, note: `Near ${warning.places.join(", ")}`, onClick: openWeather } : null);
  const upcoming: { title: string; date: string; amountCents?: number }[] = [];
  const next = data && openExpenses(data.expenses)[0];
  if (next?.nextDueDate) upcoming.push({ title: next.title, date: next.nextDueDate, amountCents: next.amountCents });
  if (data?.nextPayDate) upcoming.push({ title: "Next payday", date: data.nextPayDate });
  upcoming.sort((a, b) => a.date.localeCompare(b.date));
  return <>
    <Header title="Today" onBack={onBack} />
    <div class="page payday-page">
      <p class="muted payday-date">{new Date().toLocaleDateString("en-AU", { weekday: "long", day: "numeric", month: "long" })}</p>
      {nextItem ? <button class="callout" onClick={nextItem.onClick}>
        <span class="sq">{nextItem.icon}</span>
        <span class="what"><b>{nextItem.title}</b><span class="status">{nextItem.status}</span>{nextItem.note ? <span>{nextItem.note}</span> : null}</span>
        <span class="go"><IconArrow /></span>
      </button> : null}
      <section class="section">
        <h2>Today</h2>
        {todayPlans.error ? <p role="alert">{todayPlans.error}</p> : !todayPlans.data ? <p class="muted" role="status">Loading…</p> : todayPlans.data.problem ? <p role="alert">{todayPlans.data.problem}</p> : !todayStops.length ? <p class="muted">Nothing in your calendar today.</p> : <PlanRows plans={todayStops} journeyKeys={journeyKeys} openJourney={openJourney} openPlaces={openPlaces} />}
      </section>
      <PlaceReminders />
      <section class="section">
        <h2>Tomorrow</h2>
        {tomorrowPlans.error ? <p role="alert">{tomorrowPlans.error}</p> : !tomorrowPlans.data ? <p class="muted" role="status">Loading…</p> : tomorrowPlans.data.problem ? <p role="alert">{tomorrowPlans.data.problem}</p> : !tomorrowStops.length ? <p class="muted">Nothing in your calendar tomorrow.</p> : <PlanRows plans={tomorrowStops} journeyKeys={new Set()} openJourney={openJourney} openPlaces={openPlaces} />}
      </section>
      <section class="section">
        <h2>Coming up</h2>
        {error || !data ? <Status error={error} load={load} /> : <>
          {upcoming.map((item) => <div class="payday-line" key={item.amountCents === undefined ? "payday" : next?.id}>
            <div><strong>{item.title}</strong><small>{item.amountCents === undefined ? "" : item.date < todayDate() ? "Overdue · " : "Due · "}{dateLabel(item.date)}</small></div>
            {item.amountCents === undefined ? null : <strong>{dollars(item.amountCents)}</strong>}
          </div>)}
          {!next ? <p>No upcoming bills or maintenance.</p> : null}
        </>}
      </section>
      <section class="section plan-links">
        <SignRow icon={<IconNews />} title="Morning Brief" note="Today's briefing" onClick={openBriefing} />
        <SignRow icon={<IconCalendar />} title="Arrange a time" note="Check calendars and suggest a time" onClick={openArrange} />
        <SignRow icon={<IconDoc />} title="Tracker" note="Bills, payday and savings" onClick={openTracker} />
        <SignRow icon={<IconArrow />} title="Journeys" note="Leave-by times, tolls and public transport" onClick={openJourneys} />
        <SignRow icon={<IconRing />} title="Places" note="Where your calendar says you'll be" onClick={openPlaces} />
        <SignRow icon={<IconCloudRain />} title="Weather" note="Warnings for places in your plans" onClick={openWeather} />
      </section>
    </div>
  </>;
}

function Field({ name, label, children }: { name: string; label: string; children: ComponentChildren }) {
  return <div class="field"><label for={name}>{label}</label>{children}</div>;
}
const Amount = ({ name, label, value }: { name: string; label: string; value?: number }) => <Field name={name} label={label}><input id={name} name={name} inputMode="decimal" required value={value === undefined ? undefined : (value / 100).toFixed(2)} /></Field>;

function TrackerForm({ edit, data, busy, onCancel, onSave }: { edit: Edit; data: Overview; busy: boolean; onCancel: () => void; onSave: (edit: Edit, fields: FormData) => void }) {
  const linked = data.expenses.filter((expense) => expense.frequency === "once" && expense.nextDueDate && expense.amountCents > 0 && !data.goals.some((goal) => goal.expenseId === expense.id));
  const [expenseId, setExpenseId] = useState("");
  const expense = linked.find((item) => item.id === expenseId);
  const heading = edit === "pay" ? "Pay settings" : edit === "expense" ? "Add an expense" : edit === "goal" ? "Add a savings goal" : `Log savings · ${edit.goal.title}`;
  return <form class="section" onSubmit={(event) => { event.preventDefault(); onSave(edit, new FormData(event.currentTarget)); }}>
    <h2>{heading}</h2>
    {edit === "pay" ? <>
      <Amount name="amount" label="Take-home pay ($)" value={data.pay?.amountCents} />
      <Field name="date" label="First pay date"><input id="date" name="date" type="date" required value={data.pay?.firstPayDate ?? todayDate()} /></Field>
      <Field name="cycle" label="Days between pays"><input id="cycle" name="cycle" type="number" min="1" max="366" required value={data.pay?.cycleDays ?? 14} /></Field>
    </> : edit === "expense" ? <>
      <Field name="title" label="Expense name"><input id="title" name="title" required maxLength={120} /></Field>
      <Field name="kind" label="Type"><select id="kind" name="kind"><option value="bill">Bill</option><option value="maintenance">Maintenance</option></select></Field>
      <Amount name="amount" label="Amount ($)" />
      <Field name="date" label="First due date"><input id="date" name="date" type="date" required /></Field>
      <Field name="frequency" label="Repeats"><select id="frequency" name="frequency">{Object.entries(frequencies).map(([key, label]) => <option key={key} value={key}>{label}</option>)}</select></Field>
    </> : edit === "goal" ? <>
      <Field name="title" label="Goal name"><input id="title" name="title" required maxLength={120} /></Field>
      {linked.length ? <Field name="expense" label="Link to an expense (optional)"><select id="expense" name="expense" value={expenseId} onChange={(event) => setExpenseId(event.currentTarget.value)}><option value="">Choose an expense</option>{linked.map((item) => <option key={item.id} value={item.id}>{item.title}</option>)}</select></Field> : null}
      {expense ? <p>Target {dollars(expense.amountCents)} by {dateLabel(expense.nextDueDate!)}.</p> : <>
        <Amount name="amount" label="Target ($)" />
        <Field name="date" label="Due date"><input id="date" name="date" type="date" required /></Field>
      </>}
    </> : <>
      <Field name="direction" label="Type"><select id="direction" name="direction"><option value="deposit">Deposit</option><option value="withdrawal">Withdrawal</option></select></Field>
      <Amount name="amount" label="Amount ($)" />
      <Field name="date" label="Date"><input id="date" name="date" type="date" required value={todayDate()} /></Field>
    </>}
    <div class="payday-actions"><button class="btn" disabled={busy}>Save</button><button type="button" class="btn secondary" disabled={busy} onClick={onCancel}>Cancel</button></div>
  </form>;
}

function AmpReview({ expense, onClose, onOpened }: { expense: Expense; onClose: () => void; onOpened: () => void }) {
  const path = `payday/expenses/${expense.id}/payment`;
  const [card, setCard] = useState<Card | null>(null);
  const [approved, setApproved] = useState(false);
  const [details, setDetails] = useState({ payee: "", reference: "", paymentDate: "" });
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  async function run(action: () => Promise<void>) {
    setError("");
    setBusy(true);
    try {
      await action();
    } catch (problem) {
      setError(problem instanceof Error ? problem.message : "Couldn’t continue. Try again.");
    } finally {
      setBusy(false);
    }
  }

  return <div class="payday-payment">
    {error ? <p role="alert">{error}</p> : null}
    {card ? <CardView card={card} showIcon={false} onError={() => setError("Couldn’t save your decision. Try again.")} onDone={() => void run(async () => {
      const status = await api<{ approved: boolean }>(`${path}/review?dueDate=${expense.nextDueDate}`);
      setCard(null);
      setApproved(status.approved);
      if (!status.approved) onClose();
    })} /> : approved ? <>
      <p>Approved. Enter the payment details in My AMP. Come back to confirm it was scheduled or paid.</p>
      <p>Payee: {details.payee} · Amount: {dollars(expense.amountCents)} · Date: {details.paymentDate}</p>
      {details.reference ? <p>Reference: {details.reference}</p> : null}
      <button class="btn secondary" disabled={busy} onClick={() => void run(async () => {
        await navigator.clipboard.writeText(`Payee: ${details.payee}\nAmount: ${dollars(expense.amountCents)}\nDate: ${details.paymentDate}\nReference: ${details.reference}`);
      })}>Copy payment details</button>
      <div class="payday-actions">
        <button class="btn" disabled={busy} onClick={() => void run(async () => {
          const { url } = await api<{ url: string }>(`${path}/open`, { body: { dueDate: expense.nextDueDate } });
          onOpened();
          window.location.assign(url);
        })}>Open My AMP</button>
        <button class="btn secondary" disabled={busy} onClick={onClose}>Close</button>
      </div>
    </> : <form onSubmit={(event) => {
      event.preventDefault();
      const fields = new FormData(event.currentTarget);
      void run(async () => {
        const { cardId } = await api<{ cardId: string }>(`${path}/review`, { body: { dueDate: expense.nextDueDate, payee: fields.get("payee"), reference: fields.get("reference"), paymentDate: fields.get("paymentDate") } });
        const cards = await api<Card[]>("cards");
        const approval = cards.find((item) => item.id === cardId);
        if (!approval) throw new Error("The approval expired. Review the payment again.");
        setDetails({ payee: String(fields.get("payee") ?? ""), reference: String(fields.get("reference") ?? ""), paymentDate: String(fields.get("paymentDate") ?? "") });
        setCard(approval);
      });
    }}>
      <h2>Review My AMP payment</h2>
      <Field name="payee" label="Payee"><input id="payee" name="payee" maxLength={120} required /></Field>
      <Field name="reference" label="Payment reference (optional)"><input id="reference" name="reference" maxLength={80} /></Field>
      <Field name="paymentDate" label="Intended payment date"><input id="paymentDate" name="paymentDate" type="date" defaultValue={expense.nextDueDate && expense.nextDueDate > todayDate() ? expense.nextDueDate : todayDate()} required /></Field>
      <p class="help">DanDroid opens the My AMP website. You enter and confirm the payment there.</p>
      <div class="payday-actions"><button class="btn" disabled={busy}>Review payment</button><button type="button" class="btn secondary" disabled={busy} onClick={onClose}>Cancel</button></div>
    </form>}
  </div>;
}

export function PaydayTracker({ onBack, expenseId }: { onBack: () => void; expenseId?: string }) {
  const { data, error, load } = useOverview();
  const [tab, setTab] = useState(expenseId ? "Bills & maintenance" : "Payday");
  const [reminding, setReminding] = useState<string | null>(null);
  const [reviewing, setReviewing] = useState<string | null>(null);
  const [edit, setEdit] = useState<Edit | null>(null);
  const [failure, setFailure] = useState("");
  const [busy, setBusy] = useState(false);
  const [confirmExpense, setConfirmExpense] = useState<string | null>(null);
  const saving = useRef(false);
  const entry = useRef<{ key: string; id: string } | null>(null);

  function open(edit: Edit | null) {
    setFailure("");
    setConfirmExpense(null);
    setReminding(null);
    setReviewing(null);
    entry.current = null;
    setEdit(edit);
  }
  async function save(action: () => Promise<unknown>) {
    if (saving.current) return;
    saving.current = true;
    setBusy(true);
    setFailure("");
    try {
      await action();
      open(null);
      await load();
    } catch (problem) {
      setFailure(problem instanceof Error ? problem.message : "Couldn’t save. Try again.");
    } finally {
      saving.current = false;
      setBusy(false);
    }
  }
  function submit(edit: Edit, fields: FormData) {
    void save(async () => {
      const date = fields.get("date");
      if (edit === "pay") return api("payday/settings", { body: { amountCents: cents(fields.get("amount")), firstPayDate: date, cycleDays: Number(fields.get("cycle")) } });
      if (edit === "expense") return api("payday/expenses", { body: { title: fields.get("title"), kind: fields.get("kind"), amountCents: cents(fields.get("amount")), frequency: fields.get("frequency"), firstDueDate: date } });
      if (edit === "goal") {
        const linked = data?.expenses.find((item) => item.id === fields.get("expense"));
        return api("payday/goals", { body: { title: fields.get("title"), targetCents: linked?.amountCents ?? cents(fields.get("amount")), dueDate: linked?.nextDueDate ?? date, expenseId: linked?.id } });
      }
      const amountCents = cents(fields.get("amount")) * (fields.get("direction") === "withdrawal" ? -1 : 1);
      const key = JSON.stringify([edit.goal.id, date, amountCents]);
      if (entry.current?.key !== key) entry.current = { key, id: Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte) => byte.toString(16).padStart(2, "0")).join("") };
      return api(`payday/goals/${edit.goal.id}/entries`, { body: { date, amountCents, id: entry.current.id } });
    });
  }

  useEffect(() => {
    if (expenseId && data) document.getElementById(`expense-${expenseId}`)?.scrollIntoView({ block: "nearest" });
  }, [data, expenseId]);

  return <>
    <Header title="Tracker" onBack={onBack} />
    <div class="page payday-page">
      <div class="tabs" aria-label="Tracker sections">
        {["Payday", "Bills & maintenance", "Savings", "Imports"].map((label) => <button key={label} class={tab === label ? "tab on" : "tab"} aria-pressed={tab === label} disabled={busy} onClick={() => { setTab(label); open(null); }}>{label}</button>)}
      </div>
      {error || !data ? <Status error={error} load={load} /> : <>
        {failure ? <p role="alert">{failure}</p> : null}
        {tab === "Imports" ? <FrolloImport /> : edit ? <TrackerForm key={typeof edit === "string" ? edit : edit.goal.id} edit={edit} data={data} busy={busy} onCancel={() => open(null)} onSave={submit} /> : tab === "Payday" ? (
          <section class="section">
            <h2>Payday budget</h2>
            {data.pay && data.leftCents !== null ? <>
              <p class="payday-amount"><strong>{dollars(data.leftCents)}</strong> {data.leftCents < 0 ? "after set-asides · over budget" : "left after set-asides"}</p>
              <dl class="payday-totals">
                <div><dt>Next payday</dt><dd>{dateLabel(data.nextPayDate!)}</dd></div>
                <div><dt>Take-home pay</dt><dd>{dollars(data.pay.amountCents)}</dd></div>
                <div><dt>Recurring costs</dt><dd>{dollars(data.recurringCents)}</dd></div>
                <div><dt>One-off costs</dt><dd>{dollars(data.oneOffCents)}</dd></div>
                <div><dt>Savings goals</dt><dd>{dollars(data.savingCents)}</dd></div>
              </dl>
            </> : <p>Add your pay amount and schedule to see what’s left after bills and savings.</p>}
            <button class="btn" onClick={() => open("pay")}>{data.pay ? "Edit pay settings" : "Set up payday"}</button>
          </section>
        ) : tab === "Bills & maintenance" ? (
          <section class="section">
            <h2>Upcoming bills &amp; maintenance</h2>
            {openExpenses(data.expenses).map((expense) => {
              const reminder = data.reminders?.find((item) => item.expenseId === expense.id && item.dueDate === expense.nextDueDate);
              const path = `payday/expenses/${expense.id}/reminder`;
              const payment = data.payments?.find((item) => item.expenseId === expense.id && item.dueDate === expense.nextDueDate);
              return <div class="payday-expense" key={expense.id} id={`expense-${expense.id}`}>
              <div class="payday-line"><div><strong>{expense.title}</strong><small>{dateLabel(expense.nextDueDate!)} · {expense.kind === "bill" ? "Bill" : "Maintenance"}</small></div><strong>{dollars(expense.amountCents)}</strong></div>
              {payment ? <p class="help">{payment.status === "scheduled" ? "Scheduled in My AMP" : "Handed off to My AMP · payment unconfirmed"}</p> : null}
              {reviewing === expense.id ? <AmpReview expense={expense} onClose={() => setReviewing(null)} onOpened={() => { setReviewing(null); void load(); }} /> : confirmExpense === expense.id ? <>
                <p>Confirm {expense.title} due {dateLabel(expense.nextDueDate!)} as {expense.kind === "bill" ? "paid" : "done"}?</p>
                <div class="payday-actions">
                  <button class="btn" disabled={busy} onClick={() => void save(() => api(`payday/expenses/${expense.id}/complete`, { body: { dueDate: expense.nextDueDate } }))}>{expense.kind === "bill" ? "Confirm paid" : "Confirm done"}</button>
                  <button class="btn secondary" disabled={busy} onClick={() => setConfirmExpense(null)}>Cancel</button>
                </div>
              </> : <>
                {reminder ? <p class="help">Reminder set for {new Date(reminder.at).toLocaleString("en-AU")}</p> : null}
                {reminding === expense.id ? <form onSubmit={(event) => {
                  event.preventDefault();
                  const selected = new FormData(event.currentTarget).get("remindAt");
                  void save(async () => {
                    const when = new Date(String(selected));
                    if (!Number.isFinite(when.getTime()) || when.getTime() <= Date.now()) throw new Error("Choose a reminder time in the future.");
                    return api(path, { body: { dueDate: expense.nextDueDate, at: when.toISOString() } });
                  });
                }}>
                  <Field name="remindAt" label="Reminder date and time"><input id="remindAt" name="remindAt" type="datetime-local" defaultValue={reminderInputDate(reminder?.at)} required /></Field>
                  <div class="payday-actions">
                    <button class="btn" disabled={busy}>Set reminder</button>
                    <button type="button" class="btn secondary" disabled={busy} onClick={() => setReminding(null)}>Cancel</button>
                    {reminder ? <button type="button" class="btn secondary" disabled={busy} onClick={() => void save(() => api(path, { method: "DELETE", body: { dueDate: expense.nextDueDate } }))}>Remove reminder</button> : null}
                  </div>
                </form> : <div class="payday-actions">
                  <button class="btn secondary" disabled={busy} onClick={() => { open(null); setReminding(expense.id); }}>{reminder ? "Change reminder" : "Remind me"}</button>
                  {expense.kind === "bill" && expense.amountCents > 0 ? <button class="btn secondary" disabled={busy} onClick={() => { open(null); setReviewing(expense.id); }}>Review AMP payment</button> : null}
                  {payment?.status === "handed-off" ? <button class="btn secondary" disabled={busy} onClick={() => void save(() => api(`payday/expenses/${expense.id}/payment/scheduled`, { body: { dueDate: expense.nextDueDate } }))}>Scheduled in My AMP</button> : null}
                  <button class="btn secondary" disabled={busy} onClick={() => { open(null); setConfirmExpense(expense.id); }}>{expense.kind === "bill" ? "Mark paid" : "Mark done"}</button>
                </div>}
              </>}
            </div>;
            })}
            {!openExpenses(data.expenses).length ? <p>No outstanding expenses.</p> : null}
            <button class="btn" disabled={busy} onClick={() => open("expense")}>Add an expense</button>
          </section>
        ) : (
          <>
            {data.goals.map((goal) => <section class="section" key={goal.id}>
              <h2>{goal.title}</h2>
              <p>{dollars(goal.savedCents)} saved of {dollars(goal.targetCents)}</p>
              <progress aria-label={`${goal.title} savings progress`} value={Math.min(goal.savedCents, goal.targetCents)} max={goal.targetCents} />
              <p class="muted">Due {dateLabel(goal.dueDate)}{goal.perPayCents === null ? "" : ` · ${dollars(goal.perPayCents)} per payday`}</p>
              {goal.entries.length ? <details><summary>Transaction history</summary>
                {[...goal.entries].reverse().map((item) => <div class="payday-line" key={item.id}><span>{dateLabel(item.date)}</span><strong>{dollars(item.amountCents)}</strong></div>)}
              </details> : null}
              <button class="btn secondary" onClick={() => open({ goal })}>Log deposit or withdrawal</button>
            </section>)}
            {!data.goals.length ? <div class="section"><h2>Savings goals</h2><p>Add a goal to see how much to set aside each payday.</p></div> : null}
            <button class="btn" onClick={() => open("goal")}>Add a goal</button>
          </>
        )}
      </>}
    </div>
  </>;
}
