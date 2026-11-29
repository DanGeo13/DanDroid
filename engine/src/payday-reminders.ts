import { collection } from "./store.ts";
import { listAlerts, markAlertsRead, notifyUser } from "./notify.ts";
import { outstandingExpense, PaydayInputError } from "./payday.ts";

type Reminder = { expenseId: string; dueDate: string; at: string; sent?: boolean };
const store = collection<Reminder[]>("payday-reminders", []);
let timer: ReturnType<typeof setTimeout> | undefined;

const eventId = (reminder: Reminder) => `payday:${reminder.expenseId}:${reminder.dueDate}:${reminder.at}`;
export const reminders = () => store.get().filter((reminder) => !reminder.sent);

function replace(next: Reminder[]) {
  store.set(next);
  store.flush();
}

function schedule() {
  clearTimeout(timer);
  const next = reminders().reduce((earliest, reminder) => Math.min(earliest, Date.parse(reminder.at)), Infinity);
  if (!Number.isFinite(next)) return;
  timer = setTimeout(() => {
    void wake().catch((error) => {
      console.error("Tracker reminders could not run", error);
      clearTimeout(timer);
      timer = setTimeout(schedule, 60_000);
      timer.unref();
    });
  }, Math.min(2_147_483_647, Math.max(0, next - Date.now())));
  timer.unref();
}

async function wake() {
  for (const reminder of reminders()) {
    if (!store.get().includes(reminder) || Date.parse(reminder.at) > Date.now()) continue;
    const expense = outstandingExpense(reminder.expenseId);
    if (expense?.dueDate === reminder.dueDate) {
      await notifyUser({
        title: expense.kind === "bill" ? "Bill reminder" : "Maintenance reminder",
        body: expense.title,
        type: "payday-reminder",
        source: "Tracker",
        priority: "normal",
        eventId: eventId(reminder),
        link: `payday:${reminder.expenseId}`,
        durableEvent: true,
      });
    }
    if (store.get().includes(reminder)) replace(store.get().map((row) => row === reminder ? { ...row, sent: true } : row));
  }
  schedule();
}

export function setReminder(expenseId: string, body: unknown) {
  const expense = outstandingExpense(expenseId);
  if (!expense) throw new PaydayInputError("No outstanding expense.", 404);
  const input = body as { dueDate?: unknown; at?: unknown } | null;
  if (input?.dueDate !== expense.dueDate) throw new PaydayInputError("The due date changed. Open the expense again.", 409);
  const time = typeof input?.at === "string" && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(input.at) ? new Date(input.at) : null;
  if (!time || !Number.isFinite(time.getTime()) || time.toISOString() !== input?.at || time.getTime() <= Date.now()) {
    throw new PaydayInputError("Choose a reminder time in the future.");
  }
  const reminder = { expenseId, dueDate: expense.dueDate, at: time.toISOString() };
  const prior = store.get().find((row) => row.expenseId === expenseId);
  if (prior && eventId(prior) === eventId(reminder)) return prior;
  replace([...store.get().filter((row) => row.expenseId !== expenseId), reminder]);
  if (prior) acknowledge(prior);
  schedule();
  return reminder;
}

function acknowledge(reminder: Reminder) {
  const ids = listAlerts().filter((alert) => alert.eventId === eventId(reminder) && !alert.read).map((alert) => alert.id);
  if (ids.length) markAlertsRead(ids);
}

export function clearReminder(expenseId: string, dueDate: unknown) {
  const prior = store.get().find((row) => row.expenseId === expenseId && row.dueDate === dueDate);
  if (!prior) return;
  replace(store.get().filter((row) => row !== prior));
  acknowledge(prior);
  schedule();
}

export function startPaydayReminders() {
  for (const reminder of store.get()) {
    if (outstandingExpense(reminder.expenseId)?.dueDate !== reminder.dueDate) clearReminder(reminder.expenseId, reminder.dueDate);
  }
  schedule();
}
