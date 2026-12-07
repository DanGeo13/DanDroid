import { createHash } from "node:crypto";
import { collection } from "./store.ts";
import { PaydayInputError } from "./payday.ts";
import { feature } from "./features.ts";
import { notifyUser } from "./notify.ts";
import { TASKS } from "./decision/tasks.ts";
import type { Result } from "./decision/decide.ts";
import { decisionPrefs } from "./decision/manager.ts";

type Transaction = { id: string; account: string; accountName: string; provider: string; date: string; postedDate: string; amountCents: number; direction: "credit" | "debit"; type: string; description: string; merchant: string; category: string; included: boolean };
type Check = { key: string; date: string; merchant: string; amountCents: number; why: "duplicate" | "unusual"; detail: string; at: string };
type Ledger = { transactions: Record<string, Transaction>; importedAt: string | null; sourceTimes?: Record<string, number>; checks?: Check[] };
const ledger = collection<Ledger>("frollo-transactions", { transactions: {}, importedAt: null });
const required = ["transaction_id", "description", "amount", "currency", "transaction_date", "posted_date", "account_number", "account_name", "credit_debit", "transaction_type", "provider_name", "merchant_name", "category_name", "included"];
function invalid(message: string): never { throw new PaydayInputError(message); }

// RFC 4180 fields, including quoted commas, escaped quotes and embedded newlines.
function csv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [], field = "", quoted = false, closed = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c !== '"') field += c;
      else if (text[i + 1] === '"') { field += '"'; i++; }
      else { quoted = false; closed = true; }
    } else if (c === ',' || c === '\n' || c === '\r') {
      row.push(field); field = ""; closed = false;
      if (c !== ',') {
        if (c === '\r' && text[i + 1] === '\n') i++;
        if (row.some(Boolean)) rows.push(row);
        row = [];
      }
    } else if (c === '"' && !field && !closed) quoted = true;
    else {
      if (closed || c === '"') invalid("Malformed CSV quoting.");
      field += c;
    }
  }
  if (quoted) invalid("Unterminated CSV field.");
  row.push(field);
  if (row.some(Boolean)) rows.push(row);
  return rows;
}
function date(value: string, optional = false) {
  if (!value && optional) return "";
  if (!/^20\d{2}-\d{2}-\d{2}$/.test(value) || !Number.isFinite(Date.parse(value)) || new Date(value).toISOString().slice(0, 10) !== value) invalid("Invalid transaction date.");
  return value;
}
function parse(raw: unknown): Record<string, Transaction> {
  if (typeof raw !== "string" || Buffer.byteLength(raw) > 10 * 1024 * 1024) invalid("Provide a CSV export under 10 MB.");
  const [headers, ...rows] = csv(raw.replace(/^\uFEFF/, ""));
  if (!headers || new Set(headers).size !== headers.length || required.some(k => !headers.includes(k))) invalid("Missing or duplicate Frollo CSV columns.");
  if (!rows.length || rows.length > 50_000) invalid("Export must contain 1 to 50,000 transactions.");
  const parsed: Record<string, Transaction> = Object.create(null);
  for (const values of rows) {
    if (values.length !== headers.length) invalid("CSV row has the wrong number of fields.");
    const r = Object.fromEntries(headers.map((k, i) => [k, values[i]]));
    if (!r.transaction_id || !r.account_number || !r.provider_name || r.currency !== "AUD" || !["credit", "debit"].includes(r.credit_debit) || !["true", "false"].includes(r.included)) invalid("Invalid transaction identity, currency or status.");
    if (!/^-?\d+(?:\.\d{1,2})?$/.test(r.amount)) invalid("Invalid transaction amount.");
    const cents = Math.round(Math.abs(Number(r.amount)) * 100);
    if (!Number.isSafeInteger(cents)) invalid("Transaction amount is too large.");
    const account = createHash("sha256").update(JSON.stringify([r.provider_name, r.account_number])).digest("hex");
    const key = createHash("sha256").update(JSON.stringify([account, r.transaction_id])).digest("hex");
    const transaction: Transaction = { id: r.transaction_id, account, accountName: r.account_name, provider: r.provider_name, date: date(r.transaction_date), postedDate: date(r.posted_date, true), amountCents: cents, direction: r.credit_debit as Transaction["direction"], type: r.transaction_type, description: r.user_description || r.description, merchant: r.merchant_name, category: r.category_name, included: r.included === "true" };
    if (parsed[key] && JSON.stringify(parsed[key]) !== JSON.stringify(transaction)) invalid("Conflicting duplicate transaction IDs in export.");
    parsed[key] = transaction;
  }
  return parsed;
}
export function importFrollo(raw: unknown, commit = false, sourceAt?: number) {
  const incoming = parse(raw);
  const prior = ledger.get();
  let added = 0, updated = 0, unchanged = 0;
  const accepted = { ...incoming };
  const sourceTimes = { ...prior.sourceTimes };
  for (const [key, row] of Object.entries(incoming)) {
    if (sourceAt !== undefined && (sourceTimes[key] ?? 0) > sourceAt) { delete accepted[key]; unchanged++; continue; }
    if (sourceAt !== undefined) sourceTimes[key] = sourceAt;
    if (!prior.transactions[key]) added++;
    else if (JSON.stringify(prior.transactions[key]) !== JSON.stringify(row)) updated++;
    else unchanged++;
  }
  if (commit) {
    const fresh = Object.keys(accepted).filter((key) => !prior.transactions[key]);
    ledger.set({ ...prior, transactions: { ...prior.transactions, ...accepted }, sourceTimes, importedAt: new Date().toISOString() });
    ledger.flush();
    if (fresh.length) void checkNew(fresh).catch((e) => console.error(`[transactions] checks: ${(e as Error).message}`));
  }
  return { added, updated, unchanged, committed: commit, transactionsInExport: Object.keys(incoming).length };
}
export function transactionSummary() {
  const { transactions, importedAt } = ledger.get();
  const rows = Object.values(transactions);
  const result = { importedAt, transactions: rows.length, accounts: new Set(rows.map(r => r.account)).size, confirmedIncomeCents: 0, confirmedSpendingCents: 0, unclassifiedTransferCents: 0, pending: 0, excluded: 0, firstDate: rows.length ? rows.map(r => r.date).sort()[0] : null, lastDate: rows.length ? rows.map(r => r.date).sort().at(-1) : null };
  for (const r of rows) {
    if (!r.included) { result.excluded++; continue; }
    if (!r.postedDate) { result.pending++; continue; }
    // Frollo's transfer label does not prove an own-account transfer or spending.
    if (r.type.startsWith("transfer")) result.unclassifiedTransferCents += r.amountCents;
    else if (r.direction === "debit") result.confirmedSpendingCents += r.amountCents;
    else result.confirmedIncomeCents += r.amountCents;
  }
  return result;
}

// ---------------- Decision Intelligence: new spending worth a look (switch decisions.unusualSpending) ----------------

const DAY = 86_400_000;
const CHECK_MAX = 15;
const dollars = (cents: number) => `$${(cents / 100).toFixed(2)}`;
const median = (l: number[]) => {
  const s = [...l].sort((a, b) => a - b);
  return s.length % 2 ? s[(s.length - 1) / 2] : Math.round((s[s.length / 2 - 1] + s[s.length / 2]) / 2);
};
const nameOf = (t: Transaction) => (t.merchant || t.description).trim().toLowerCase();
const spending = (t: Transaction) => t.included && t.direction === "debit" && !t.type.startsWith("transfer");

/** Plain-code facts about one new purchase: history with this merchant, usual amount, and a likely duplicate. */
export function spendFacts(key: string, all: Record<string, Transaction>) {
  const t = all[key];
  const others = Object.entries(all).filter(([k, o]) => k !== key && spending(o) && nameOf(o) === nameOf(t));
  const before = others.filter(([, o]) => o.date < t.date || (o.date === t.date && o.id < t.id)).map(([, o]) => o);
  const duplicate = others.some(([, o]) => o.amountCents === t.amountCents && o.account === t.account && Math.abs(Date.parse(o.date) - Date.parse(t.date)) <= 3 * DAY);
  const usual = before.length ? median(before.map((o) => o.amountCents)) : null;
  return {
    duplicate,
    state: {
      merchant: (t.merchant || t.description).slice(0, 80),
      category: t.category.slice(0, 40),
      amount: dollars(t.amountCents),
      date: t.date,
      weekday: new Date(`${t.date}T12:00:00Z`).toLocaleDateString("en-AU", { weekday: "long", timeZone: "UTC" }),
      timesBefore: before.length,
      usualAmount: usual === null ? "first time" : dollars(usual),
      ...(usual ? { timesUsual: Math.round((t.amountCents / usual) * 10) / 10 } : {}),
    },
  };
}

type Decider = (state: Record<string, unknown>) => Promise<Pick<Result, "key" | "fallback">>;
let decider: Decider = async (state) => {
  const { decide } = await import("./decision/manager.ts");
  // Plain-code facts only (no account numbers); the options are the fixed unusual-transaction ones in tasks.ts.
  return decide(TASKS["unusual-transaction"](state), { source: "transactions" });
};
let budgetMs = 60_000;
/** Tests replace the decision model and the time limit. */
export const setSpendDeciderForTests = (f: Decider, ms = 60_000) => void ((decider = f), (budgetMs = ms));

/** New purchases from an import: likely duplicates (plain code) and ones the Decision model calls unusual. One notification. */
async function checkNew(keys: string[]) {
  if (!feature("decisions.unusualSpending") || decisionPrefs().mode === "disabled") return;
  const all = ledger.get().transactions;
  const recent = Date.now() - 14 * DAY; // an import of old history isn't news
  const candidates = keys.filter((k) => all[k] && spending(all[k]) && Date.parse(all[k].date) >= recent).sort((a, b) => all[b].date.localeCompare(all[a].date));
  const found: Check[] = [];
  const asks: Promise<void>[] = [];
  for (const key of candidates) {
    const t = all[key];
    const f = spendFacts(key, all);
    const base = { key, date: t.date, merchant: f.state.merchant, amountCents: t.amountCents, at: new Date().toISOString() };
    if (f.duplicate) {
      found.push({ ...base, why: "duplicate", detail: "same amount at the same place within 3 days" });
      continue;
    }
    if (asks.length >= CHECK_MAX) continue;
    asks.push((async () => {
      try {
        const r = await decider(f.state);
        if (!r.fallback && r.key === "yes") found.push({ ...base, why: "unusual", detail: f.state.timesBefore ? `usually ${f.state.usualAmount} there` : "first time there" });
      } catch {
        /* no answer: not flagged */
      }
    })());
  }
  let timer: NodeJS.Timeout | undefined;
  await Promise.race([Promise.all(asks), new Promise((res) => (timer = setTimeout(res, budgetMs)))]);
  clearTimeout(timer);
  const flagged = [...found];
  if (!flagged.length) return;
  ledger.update((l) => {
    l.checks = [...(l.checks ?? []), ...flagged].slice(-100);
  });
  ledger.flush();
  const lines = flagged.slice(0, 5).map((c) => `• ${c.date} ${c.merchant} ${dollars(c.amountCents)}: ${c.why === "duplicate" ? "possible duplicate" : "looks unusual"} (${c.detail})`);
  await notifyUser({
    title: `${flagged.length} transaction${flagged.length === 1 ? "" : "s"} worth a look`,
    body: `${lines.join("\n")}${flagged.length > 5 ? `\n• …and ${flagged.length - 5} more` : ""}\nNothing has been changed or reported. Check them in your bank app.`,
    type: "transactions",
    source: "Payday",
    priority: "low",
    link: "payday:",
  });
}

/** Transactions flagged to check (newest first). */
export const transactionChecks = () => (ledger.get().checks ?? []).slice().reverse();
