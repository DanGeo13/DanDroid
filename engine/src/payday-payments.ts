import { requestOneTimeApproval, settle } from "./approvals.ts";
import { listBots } from "./bots.ts";
import { outstandingExpense, PaydayInputError } from "./payday.ts";
import { collection } from "./store.ts";

const ampUrl = "https://secure.amp.com.au/public/login/#/";
type Status = "handed-off" | "scheduled";
type Handoff = { dueDate: string; status: Status };
const history = collection<Record<string, Handoff>>("payday-handoffs", {});
type Review = { at: number; dueDate: string; cardId: string; approved: boolean; amountCents: number; title: string };
const reviews = new Map<string, Review>();
const reviewMs = 10 * 60_000;

function bill(key: string, dueDate: unknown) {
  const expense = outstandingExpense(key);
  if (!expense || expense.kind !== "bill") throw new PaydayInputError("No outstanding bill.", 404);
  if (expense.dueDate !== dueDate) throw new PaydayInputError("The due date changed. Open the bill again.", 409);
  if (expense.amountCents <= 0) throw new PaydayInputError("Enter a bill amount before reviewing a payment.");
  return expense;
}

function field(value: unknown, name: string, max: number, required = true) {
  if (typeof value !== "string" || value.trim().length > max || /[\r\n\x00-\x1f]/.test(value) || (required && !value.trim())) {
    throw new PaydayInputError(`Enter a valid ${name}.`);
  }
  return value.trim();
}

export function startReview(key: string, input: { dueDate?: unknown; payee?: unknown; reference?: unknown; paymentDate?: unknown } | null) {
  const expense = bill(key, input?.dueDate);
  const payee = field(input?.payee, "payee", 120);
  const reference = field(input?.reference ?? "", "reference", 80, false);
  const paymentDate = field(input?.paymentDate, "payment date", 10);
  const parsed = new Date(paymentDate);
  if (!/^20\d{2}-\d{2}-\d{2}$/.test(paymentDate) || !Number.isFinite(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== paymentDate) {
    throw new PaydayInputError("Choose a valid payment date.");
  }
  const bots = listBots();
  const bot = bots.find((item) => item.pinned && !item.hidden) ?? bots.find((item) => !item.hidden);
  if (!bot) throw new PaydayInputError("A bot is needed to show the approval card.");
  cancelReview(key);
  const detail = [
    `Bill: ${expense.title}`, `Payee: ${payee}`, `Amount: AUD ${(expense.amountCents / 100).toFixed(2)}`,
    `Bill due: ${expense.dueDate}`, `Intended payment date: ${paymentDate}`,
    ...(reference ? [`Reference: ${reference}`] : []),
    "Open My AMP to enter the payment yourself.",
  ].join("\n");
  const request = requestOneTimeApproval(bot.id, "Open My AMP for this bill", detail, AbortSignal.timeout(reviewMs));
  const review = { at: Date.now(), dueDate: expense.dueDate, cardId: request.cardId, approved: false, amountCents: expense.amountCents, title: expense.title };
  reviews.set(key, review);
  const expiry = setTimeout(() => {
    if (reviews.get(key) === review) cancelReview(key);
  }, reviewMs);
  expiry.unref();
  void request.result.then(({ allow }) => {
    if (reviews.get(key) !== review) return;
    if (allow) review.approved = true;
    else {
      reviews.delete(key);
      clearTimeout(expiry);
    }
  });
  return { cardId: review.cardId };
}

export function reviewStatus(key: string, dueDate: unknown) {
  const expense = bill(key, dueDate);
  const review = reviews.get(key);
  return { approved: Boolean(review?.approved && review.amountCents === expense.amountCents && review.title === expense.title && review.dueDate === dueDate && Date.now() - review.at < reviewMs) };
}

function saveStatus(key: string, dueDate: string, status: Status) {
  history.set({ ...history.get(), [key]: { dueDate, status } });
  history.flush();
}

export function openAmp(key: string, dueDate: unknown) {
  const expense = bill(key, dueDate);
  if (!reviewStatus(key, dueDate).approved) throw new PaydayInputError("Approve this handoff first.", 409);
  const prior = history.get()[key];
  if (prior?.dueDate !== expense.dueDate || prior.status !== "scheduled") saveStatus(key, expense.dueDate, "handed-off");
  cancelReview(key);
  return { url: ampUrl };
}

export function markScheduled(key: string, dueDate: unknown) {
  const expense = bill(key, dueDate);
  if (history.get()[key]?.dueDate !== dueDate) throw new PaydayInputError("Open AMP before confirming a schedule.", 409);
  saveStatus(key, expense.dueDate, "scheduled");
  return { ok: true };
}

export function cancelReview(key: string) {
  const review = reviews.get(key);
  if (!review) return;
  reviews.delete(key);
  settle(review.cardId, { allow: false });
}

export function paymentStatuses() {
  return Object.entries(history.get()).flatMap(([expenseId, info]) =>
    outstandingExpense(expenseId)?.dueDate === info.dueDate ? [{ expenseId, ...info }] : []);
}
