import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { startEngine } from "./_engine.mjs";

test("My AMP requires a fresh approval and keeps scheduling separate from paying", async (t) => {
  const engine = await startEngine();
  t.after(async () => {
    await engine.stop();
    fs.rmSync(engine.dir, { recursive: true, force: true });
  });
  await engine.until(async () => (await engine.call("/api/state")).data.bots?.length, "default bots");
  const dueDate = "2090-01-31";
  const { data: expense } = await engine.call("/api/payday/expenses", "POST", {
    title: "Water bill", kind: "bill", amountCents: 8600, frequency: "monthly", firstDueDate: dueDate,
  });
  const path = "/api/payday/expenses/" + expense.id;
  const payment = path + "/payment";
  const draft = { dueDate, payee: "Water provider", reference: "SAMPLE-01", paymentDate: dueDate };
  const post = (route, body = { dueDate }) => engine.call(route, "POST", body);

  assert.equal((await post(payment + "/open")).status, 409);
  assert.equal((await post(payment + "/scheduled")).status, 409);
  assert.equal((await post(payment + "/review", { ...draft, payee: "Water\nAmount: 0" })).status, 400);
  const denied = await post(payment + "/review", draft);
  assert.equal(denied.status, 200);
  assert.equal((await post("/api/cards/" + denied.data.cardId, { allow: false })).data.ok, true);
  assert.equal((await post(payment + "/open")).status, 409);

  const review = await post(payment + "/review", draft);
  const { data: cards } = await engine.call("/api/cards");
  const card = cards.find((item) => item.id === review.data.cardId);
  assert.ok(card);
  assert.match(card.detail, /Amount: AUD 86\.00/);
  assert.equal(card.tool, undefined);
  assert.equal((await post("/api/cards/" + card.id, { allow: true, always: true })).data.ok, true);
  assert.equal((await post(payment + "/open", { dueDate: "2090-02-28" })).status, 409);
  assert.equal((await post(payment + "/open")).data.url, "https://secure.amp.com.au/public/login/#/");
  assert.equal((await post(payment + "/open")).status, 409);
  assert.equal((await engine.call("/api/payday")).data.payments[0].status, "handed-off");

  assert.equal((await post(payment + "/scheduled")).status, 200);
  const { data: scheduled } = await engine.call("/api/payday");
  assert.equal(scheduled.payments[0].status, "scheduled");
  assert.equal(scheduled.expenses[0].nextDueDate, dueDate);
  await post(path + "/complete");
  const { data: paid } = await engine.call("/api/payday");
  assert.equal(paid.payments.length, 0);
  assert.equal(paid.expenses[0].nextDueDate, "2090-02-28");
  assert.equal((await post(payment + "/open", { dueDate: "2090-02-28" })).status, 409);
});
