import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { startEngine, wait } from "./_engine.mjs";

test("a tracker reminder survives restart, fires once, and clears when its occurrence is paid", async (t) => {
  let engine = await startEngine();
  const dir = engine.dir;
  t.after(async () => {
    if (engine) await engine.stop();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const dueDate = "2090-01-31";
  const expense = await engine.call("/api/payday/expenses", "POST", {
    title: "Water bill", kind: "bill", amountCents: 8600, frequency: "monthly", firstDueDate: dueDate,
  });
  assert.equal(expense.status, 201);
  const path = "/api/payday/expenses/" + expense.data.id;
  const at = new Date(Date.now() + 900).toISOString();
  assert.equal((await engine.call(path + "/reminder", "POST", { dueDate: "2090-02-28", at })).status, 409);
  assert.equal((await engine.call(path + "/reminder", "POST", { dueDate, at: "2000-01-01T00:00:00.000Z" })).status, 400);
  assert.equal((await engine.call(path + "/reminder", "POST", { dueDate, at })).status, 200);
  assert.equal((await engine.call("/api/payday")).data.reminders.length, 1);
  await engine.stop();
  engine = null;
  await wait(Math.max(0, Date.parse(at) - Date.now() + 50));
  engine = await startEngine({ dir });
  const alerts = async () => (await engine.call("/api/alerts")).data.filter((item) => item.type === "payday-reminder");
  await engine.until(async () => (await alerts()).length, "tracker reminder");
  const [alert] = await alerts();
  assert.equal(alert.tier, "act");
  assert.equal(alert.link, "payday:" + expense.data.id);
  assert.equal((await engine.call("/api/payday")).data.reminders.length, 0);
  await engine.stop();
  engine = null;
  engine = await startEngine({ dir });
  assert.equal((await alerts()).length, 1);
  assert.equal((await engine.call(path + "/complete", "POST", { dueDate })).status, 200);
  assert.equal((await alerts())[0].read, true);

  const nextDue = "2090-02-28";
  const future = new Date(Date.now() + 60_000).toISOString();
  assert.equal((await engine.call(path + "/reminder", "POST", { dueDate: nextDue, at: future })).status, 200);
  assert.equal((await engine.call(path + "/reminder", "DELETE", { dueDate })).status, 200);
  assert.equal((await engine.call("/api/payday")).data.reminders.length, 1);
  assert.equal((await engine.call(path + "/reminder", "DELETE", { dueDate: nextDue })).status, 200);
  assert.equal((await engine.call("/api/payday")).data.reminders.length, 0);
});
