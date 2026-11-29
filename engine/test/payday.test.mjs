import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { startEngine } from "./_engine.mjs";

test("payday uses independent bill occurrences and durable, retry-safe savings entries", async (t) => {
  let engine = await startEngine();
  const dir = engine.dir;
  t.after(async () => {
    if (engine) await engine.stop();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const initial = await engine.call("/api/payday");
  assert.equal(initial.status, 200);
  assert.equal(initial.data.leftCents, null);
  const unsigned = await fetch(engine.base + "/api/payday");
  assert.equal(unsigned.status, 401);

  const firstPayDate = "2090-01-15";
  assert.equal((await engine.call("/api/payday/settings", "POST", { amountCents: 200000, firstPayDate, cycleDays: 14 })).status, 200);
  const bill = { title: "Water bill", kind: "bill", amountCents: 10400, frequency: "monthly", firstDueDate: "2090-01-31" };
  assert.equal((await engine.call("/api/payday/expenses", "POST", { ...bill, firstDueDate: "2090-02-30" })).status, 400);
  const createdBill = await engine.call("/api/payday/expenses", "POST", bill);
  assert.equal(createdBill.status, 201);
  const billPath = "/api/payday/expenses/" + createdBill.data.id + "/complete";
  assert.equal((await engine.call(billPath, "POST", { dueDate: "2090-02-28" })).status, 409);
  for (const dueDate of ["2090-01-31", "2090-01-31", "2090-02-28"]) {
    assert.equal((await engine.call(billPath, "POST", { dueDate })).status, 200);
  }

  const maintenance = await engine.call("/api/payday/expenses", "POST", {
    title: "Replace filter", kind: "maintenance", amountCents: 20000, frequency: "once", firstDueDate: "2090-02-01",
  });
  assert.equal(maintenance.status, 201);
  const goal = await engine.call("/api/payday/goals", "POST", {
    title: "Filter fund", targetCents: 20000, dueDate: "2090-02-01", expenseId: maintenance.data.id,
  });
  assert.equal(goal.status, 201);
  const entries = "/api/payday/goals/" + goal.data.id + "/entries";
  const deposit = { id: "deposit-1", amountCents: 6000, date: firstPayDate };
  for (const entry of [deposit, deposit, { ...deposit, id: "withdrawal-1", amountCents: -2000 }]) {
    assert.equal((await engine.call(entries, "POST", entry)).status, 201);
  }
  assert.equal((await engine.call(entries, "POST", { ...deposit, amountCents: 7000 })).status, 409);
  assert.equal((await engine.call(entries, "POST", { ...deposit, id: "withdrawal-2", amountCents: -4100 })).status, 400);

  await engine.stop();
  engine = await startEngine({ dir });
  const { data } = await engine.call("/api/payday");
  assert.equal(data.expenses[0].nextDueDate, "2090-03-31");
  assert.equal(data.nextPayDate, firstPayDate);
  assert.equal(data.goals[0].savedCents, 4000);
  assert.equal(data.savingCents, 8000);
  assert.equal(data.oneOffCents, 0);
  assert.equal(data.leftCents, 200000 - data.recurringCents - 8000);
});
