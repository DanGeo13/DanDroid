import { collection } from "./store.ts";
import { localParts } from "./time.ts";
import { id } from "./util.ts";

const dayMs = 86_400_000;
const frequencies = { once: 0, weekly: 52, fortnightly: 26, monthly: 12, quarterly: 4, yearly: 1 } as const;
type Frequency = keyof typeof frequencies;
type PaySchedule = { amountCents: number; firstPayDate: string; cycleDays: number };
type Expense = { id: string; title: string; kind: "bill" | "maintenance"; amountCents: number; frequency: Frequency; firstDueDate: string; completed: string[] };
type Entry = { id: string; amountCents: number; date: string };
type Goal = { id: string; title: string; targetCents: number; dueDate: string; entries: Entry[]; expenseId?: string };
type Tracker = { version: 1; pay: PaySchedule | null; expenses: Expense[]; goals: Goal[] };

const store = collection<Tracker>("payday-tracker", { version: 1, pay: null, expenses: [], goals: [] });
export class PaydayInputError extends Error {
  constructor(message: string, public status = 400) { super(message); }
}

function integer(value: unknown, min: number, max: number, label: string): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < min || value > max) {
    throw new PaydayInputError(`Enter a valid ${label}.`);
  }
  return value;
}

function money(value: unknown, label: string): number {
  return integer(value, 0, 100_000_000_000, label);
}

function date(value: unknown, label: string): string {
  if (typeof value === "string" && /^20\d{2}-\d{2}-\d{2}$/.test(value)) {
    const ms = Date.parse(value);
    if (Number.isFinite(ms) && new Date(ms).toISOString().slice(0, 10) === value) return value;
  }
  throw new PaydayInputError(`Enter a valid ${label}.`);
}

const daysBetween = (first: string, second: string) => (Date.parse(second) - Date.parse(first)) / dayMs;
const addDays = (value: string, days: number) => new Date(Date.parse(value) + days * dayMs).toISOString().slice(0, 10);
const today = () => localParts(new Date()).ymd;
const paydaysThrough = (nextPayDate: string, dueDate: string, cycleDays: number) => Math.max(0, 1 + Math.floor(daysBetween(nextPayDate, dueDate) / cycleDays));
const saved = (goal: Goal) => goal.entries.reduce((sum, entry) => sum + entry.amountCents, 0);

function title(value: unknown): string {
  if (typeof value === "string" && value.trim() && value.trim().length <= 120) return value.trim();
  throw new PaydayInputError("Enter a name of up to 120 characters.");
}

function object(value: unknown): Record<string, unknown> {
  if (value && typeof value === "object" && !Array.isArray(value)) return value as Record<string, unknown>;
  throw new PaydayInputError("Enter the tracker details.");
}

function occurrence(expense: Expense, index: number): string {
  if (index === 0) return expense.firstDueDate;
  const { frequency, firstDueDate } = expense;
  if (frequency === "weekly" || frequency === "fortnightly") {
    return addDays(firstDueDate, index * (frequency === "weekly" ? 7 : 14));
  }
  // Anchor to the original day, so a short February does not move every later bill.
  const first = new Date(firstDueDate);
  const months = frequency === "monthly" ? 1 : frequency === "quarterly" ? 3 : 12;
  const month = first.getUTCMonth() + months * index;
  const last = new Date(Date.UTC(first.getUTCFullYear(), month + 1, 0)).getUTCDate();
  return new Date(Date.UTC(first.getUTCFullYear(), month, Math.min(last, first.getUTCDate()))).toISOString().slice(0, 10);
}

function firstOpenDue(expense: Expense): string | null {
  if (expense.frequency === "once") return expense.completed.length ? null : expense.firstDueDate;
  const completed = new Set(expense.completed);
  let index = 0;
  while (completed.has(occurrence(expense, index))) index++;
  return occurrence(expense, index);
}

export function outstandingExpense(key: string) {
  const expense = store.get().expenses.find((item) => item.id === key);
  const dueDate = expense && firstOpenDue(expense);
  return expense && dueDate ? { title: expense.title, kind: expense.kind, amountCents: expense.amountCents, dueDate } : null;
}

function found<T extends { id: string }>(items: T[], key: string, label: string): T {
  const value = items.find((item) => item.id === key);
  if (!value) throw new PaydayInputError(`No such ${label}.`, 404);
  return value;
}

function persist(next: Tracker) {
  store.set(next);
  store.flush();
}

export function overview(on = today()) {
  const { pay, expenses, goals } = store.get();
  const nextPayDate = pay && addDays(pay.firstPayDate, Math.max(0, Math.ceil(daysBetween(pay.firstPayDate, on) / pay.cycleDays)) * pay.cycleDays);
  const plannedGoals = goals.map((goal) => {
    const savedCents = saved(goal);
    const remainingCents = Math.max(0, goal.targetCents - savedCents);
    const linkedExpense = expenses.find((expense) => expense.id === goal.expenseId);
    const expenseCompleted = Boolean(linkedExpense?.completed.length);
    const paydays = pay && nextPayDate && !expenseCompleted ? paydaysThrough(nextPayDate, goal.dueDate, pay.cycleDays) : 0;
    return { ...goal, savedCents, remainingCents, paydays, perPayCents: paydays ? Math.ceil(remainingCents / paydays) : null };
  });
  const fundedExpenses = new Set(goals.map((goal) => goal.expenseId));
  const plannedExpenses = expenses.map((expense) => {
    const nextDueDate = firstOpenDue(expense);
    let perPayCents: number | null = null;
    if (pay && nextPayDate) {
      perPayCents = frequencyAllocation(expense, pay.cycleDays);
      if (expense.frequency === "once" && nextDueDate && !fundedExpenses.has(expense.id)) {
        perPayCents = Math.ceil(expense.amountCents / Math.max(1, paydaysThrough(nextPayDate, nextDueDate, pay.cycleDays)));
      }
    }
    return { ...expense, nextDueDate, perPayCents };
  });
  const recurringCents = plannedExpenses.reduce((sum, expense) => sum + (expense.frequency === "once" ? 0 : expense.perPayCents ?? 0), 0);
  const oneOffCents = plannedExpenses.reduce((sum, expense) => sum + (expense.frequency === "once" ? expense.perPayCents ?? 0 : 0), 0);
  const savingCents = plannedGoals.reduce((sum, goal) => sum + (goal.perPayCents ?? 0), 0);
  return { pay, nextPayDate, expenses: plannedExpenses, goals: plannedGoals, recurringCents, oneOffCents, savingCents, leftCents: pay ? pay.amountCents - recurringCents - oneOffCents - savingCents : null };
}

function frequencyAllocation(expense: Expense, cycleDays: number): number {
  if (expense.frequency === "once") return 0;
  if (expense.frequency === "weekly") return Math.round(expense.amountCents * cycleDays / 7);
  if (expense.frequency === "fortnightly") return Math.round(expense.amountCents * cycleDays / 14);
  return Math.round(expense.amountCents * frequencies[expense.frequency] * cycleDays / 365.2425);
}

export function setPay(raw: unknown) {
  const input = object(raw);
  const pay = { amountCents: money(input.amountCents, "pay amount"), firstPayDate: date(input.firstPayDate, "first pay date"), cycleDays: integer(input.cycleDays, 1, 366, "pay cycle in days") };
  persist({ ...store.get(), pay });
  return pay;
}

export function addExpense(raw: unknown) {
  const input = object(raw);
  if (input.kind !== "bill" && input.kind !== "maintenance") throw new PaydayInputError("Choose bill or maintenance.");
  if (typeof input.frequency !== "string" || !Object.hasOwn(frequencies, input.frequency)) throw new PaydayInputError("Choose a supported repeat frequency.");
  const expense: Expense = {
    id: id("expense"), title: title(input.title), kind: input.kind, amountCents: money(input.amountCents, "expense amount"),
    frequency: input.frequency as Frequency, firstDueDate: date(input.firstDueDate, "first due date"), completed: [],
  };
  const state = store.get();
  persist({ ...state, expenses: [...state.expenses, expense] });
  return expense;
}

export function completeExpense(key: string, raw: unknown) {
  const dueDate = date(object(raw).dueDate, "due date");
  const state = store.get();
  const expense = found(state.expenses, key, "expense");
  if (expense.completed.includes(dueDate)) return expense;
  if (firstOpenDue(expense) !== dueDate) throw new PaydayInputError("This is not the outstanding occurrence.", 409);
  const updated = { ...expense, completed: [...expense.completed, dueDate] };
  persist({ ...state, expenses: state.expenses.map((item) => item.id === key ? updated : item) });
  return updated;
}

export function addGoal(raw: unknown) {
  const input = object(raw);
  const state = store.get();
  let expenseId: string | undefined;
  if (input.expenseId !== undefined) {
    if (typeof input.expenseId !== "string") throw new PaydayInputError("Choose a valid expense.");
    const expense = found(state.expenses, input.expenseId, "expense");
    if (expense.completed.length) throw new PaydayInputError("Choose an outstanding expense.");
    if (expense.frequency !== "once") throw new PaydayInputError("Link a goal to a one-off expense.");
    if (state.goals.some((goal) => goal.expenseId === expense.id)) throw new PaydayInputError("This expense already has a savings goal.", 409);
    expenseId = expense.id;
  }
  const goal: Goal = {
    id: id("goal"), title: title(input.title), targetCents: integer(input.targetCents, 1, 100_000_000_000, "savings target"),
    dueDate: date(input.dueDate, "goal due date"), entries: [], expenseId,
  };
  if (expenseId) {
    const expense = found(state.expenses, expenseId, "expense");
    if (goal.targetCents !== expense.amountCents || goal.dueDate !== expense.firstDueDate) {
      throw new PaydayInputError("Use the linked expense amount and due date as the goal target.");
    }
  }
  persist({ ...state, goals: [...state.goals, goal] });
  return goal;
}

export function addEntry(key: string, raw: unknown) {
  const input = object(raw);
  const state = store.get();
  const goal = found(state.goals, key, "savings goal");
  if (typeof input.id !== "string" || !/^[a-zA-Z0-9_-]{1,80}$/.test(input.id)) throw new PaydayInputError("Enter a valid transaction identifier.");
  const amountCents = integer(input.amountCents, -100_000_000_000, 100_000_000_000, "transaction amount");
  const entry = { id: input.id, amountCents, date: date(input.date, "transaction date") };
  const existing = goal.entries.find((item) => item.id === entry.id);
  if (existing) {
    if (existing.amountCents !== entry.amountCents || existing.date !== entry.date) throw new PaydayInputError("This transaction identifier is already in use.", 409);
    return existing;
  }
  if (!amountCents || saved(goal) + amountCents < 0) throw new PaydayInputError("Enter a non-zero amount within the available savings.");
  const updated = { ...goal, entries: [...goal.entries, entry] };
  persist({ ...state, goals: state.goals.map((item) => item.id === key ? updated : item) });
  return entry;
}
