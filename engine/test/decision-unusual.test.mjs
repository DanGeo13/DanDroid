// Decision Stage D: new purchases from an import are checked. Plain code flags likely duplicates and works out the
// usual amount at each place; ChatGPT judges "unusual". One low-priority notification. Off by default.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { load } from "./_load.mjs";

process.env.MAUSDROID_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "md-dec-spend-"));
const m = await load("test/_unusual-decision-entry.ts");

const HEAD = "transaction_id,description,amount,currency,transaction_date,posted_date,account_number,account_name,credit_debit,transaction_type,provider_name,merchant_name,category_name,included";
const day = (ago) => new Date(Date.now() - ago * 86_400_000).toISOString().slice(0, 10);
const row = (id, merchant, amount, ago, extra = {}) => {
  const r = { description: merchant, amount: `-${amount}`, account: "123", dir: "debit", type: "purchase", category: "Groceries", ...extra };
  return [id, r.description, r.amount, "AUD", day(ago), day(ago), r.account, "Everyday", r.dir, r.type, "Bank", merchant, r.category, "true"].join(",");
};
const csv = (rows) => [HEAD, ...rows].join("\n");
const asked = [];
m.setSpendDeciderForTests(async (state) => (asked.push(state), { key: state.timesUsual >= 5 || state.usualAmount === "first time" ? "yes" : "no" }), 1000);
const alerts = () => m.listAlerts().filter((a) => a.type === "transactions");
const settle = (ms = 200) => new Promise((r) => setTimeout(r, ms));

// History: weekly groceries around $80.
const history = [row("h1", "FreshMart", "78.20", 40), row("h2", "FreshMart", "82.10", 33), row("h3", "FreshMart", "80.00", 26), row("h4", "FreshMart", "79.50", 19)];

test("off by default: imports work as before and nothing is checked", { timeout: 20000 }, async () => {
  const r = m.importFrollo(csv([...history, row("n0", "FreshMart", "81.00", 5)]), true);
  assert.equal(r.added, 5);
  await settle();
  assert.equal(asked.length, 0);
  assert.equal(alerts().length, 0);
});

test("on: a duplicate (plain code) and an unusual one (model) give one notification; normal ones don't", { timeout: 20000 }, async () => {
  m.setFeature("decisions.unusualSpending", true);
  m.saveDecisionPrefs({ mode: "advisory" });
  m.importFrollo(csv([
    row("n1", "FreshMart", "79.00", 3), // normal
    row("n2", "FreshMart", "640.00", 2), // 8x usual
    row("n3", "StreamCo", "15.99", 2), // and the same again a day later
    row("n4", "StreamCo", "15.99", 1),
    row("n5", "Salary", "2000.00", 1, { dir: "credit", amount: "2000.00" }), // income: never checked
    row("n6", "Savings", "500.00", 1, { type: "transfer_outgoing" }), // transfer: never checked
  ]), true);
  await settle(400);
  // Duplicates aren't sent to the model; income and transfers aren't either.
  assert.deepEqual(asked.map((s) => s.merchant).sort(), ["FreshMart", "FreshMart"]);
  const big = asked.find((s) => s.amount === "$640.00");
  // 4 in history, the $81 import, and this import's $79 three days ago (the middle of the six is $79.75).
  assert.equal(big.timesBefore, 6);
  assert.equal(big.usualAmount, "$79.75");
  assert.equal(big.timesUsual, 8);
  assert.ok(!JSON.stringify(asked).includes("123"), "no account numbers");
  const a = alerts();
  assert.equal(a.length, 1);
  assert.equal(a[0].title, "3 transactions worth a look");
  assert.equal(a[0].priority, "low");
  assert.match(a[0].body, /StreamCo \$15\.99: possible duplicate/);
  assert.match(a[0].body, /FreshMart \$640\.00: looks unusual \(usually \$79\.75 there\)/);
  assert.match(a[0].body, /Nothing has been changed or reported/);
  assert.doesNotMatch(a[0].body, /\$79\.00|Salary|Savings/);
  const checks = m.transactionChecks();
  assert.equal(checks.length, 3);
  assert.ok(checks.every((c) => c.merchant && c.amountCents && c.why));
});

test("re-importing the same export adds nothing and doesn't notify again", { timeout: 20000 }, async () => {
  const before = alerts().length;
  const r = m.importFrollo(csv([row("n2", "FreshMart", "640.00", 2)]), true);
  assert.equal(r.added, 0);
  await settle();
  assert.equal(alerts().length, before);
});

test("old history isn't news; no answer, invalid answers, errors or slow: not flagged", { timeout: 20000 }, async () => {
  const before = alerts().length;
  const n = asked.length;
  m.importFrollo(csv([row("o1", "OldShop", "900.00", 60)]), true);
  await settle();
  assert.equal(asked.length, n, "a 60-day-old purchase isn't checked");
  m.setSpendDeciderForTests(async (s) => {
    if (s.merchant === "A") return { key: "yes", fallback: "invalid-output" };
    if (s.merchant === "B") throw new Error("crash");
    return new Promise((r) => setTimeout(() => r({ key: "yes" }), 2000));
  }, 300);
  m.importFrollo(csv([row("u1", "A", "999.00", 1), row("u2", "B", "999.00", 1), row("u3", "C", "999.00", 1)]), true);
  await settle(2500);
  assert.equal(alerts().length, before);
});

test("Disabled mode: nothing checked", { timeout: 20000 }, async () => {
  m.saveDecisionPrefs({ mode: "disabled" });
  m.setSpendDeciderForTests(async (s) => (asked.push(s), { key: "yes" }), 300);
  const n = asked.length;
  m.importFrollo(csv([row("d1", "D", "999.00", 1), row("d2", "D", "999.00", 1)]), true);
  await settle();
  assert.equal(asked.length, n);
  assert.equal(m.transactionChecks().filter((c) => c.merchant === "D").length, 0);
});
