import { createHash } from "node:crypto";
import { collection } from "./store.ts";
import { PaydayInputError } from "./payday.ts";

type Transaction = { id: string; account: string; accountName: string; provider: string; date: string; postedDate: string; amountCents: number; direction: "credit" | "debit"; type: string; description: string; merchant: string; category: string; included: boolean };
type Ledger = { transactions: Record<string, Transaction>; importedAt: string | null; sourceTimes?: Record<string, number> };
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
    ledger.set({ transactions: { ...prior.transactions, ...accepted }, sourceTimes, importedAt: new Date().toISOString() });
    ledger.flush();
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
