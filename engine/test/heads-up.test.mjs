// Heads-up cards: what's worth knowing now, with a reason, a source and one button. Plain code, read-only.
import test, { beforeEach } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { load } from "./_load.mjs";

process.env.MAUSDROID_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "heads-up-"));
const m = await load("test/_heads-up-entry.ts");
const bot = m.createBot({ name: "Helper", persona: "Helps." });
const HOUR = 3600_000;
const inHours = (n) => new Date(Date.now() + n * HOUR).toISOString();
const titles = (at) => m.headsUps(at).map((h) => h.title);
beforeEach(() => m.clearAlerts());

const trip = (title, extra = {}) => m.notifyUser({ title, body: "25 min drive", type: "journey", source: "Journeys", link: "journey:k1", until: inHours(1), ...extra });

test("every card has a reason, a source and one button that goes somewhere", async () => {
  const bill = m.addExpense({ title: "Water bill", kind: "bill", amountCents: 9000, frequency: "monthly", firstDueDate: "2099-01-09" });
  await trip("Leave by 3:10 for Dentist");
  await m.notifyUser({ title: "Storm warning near Parramatta", body: "Dinner at 6:00 pm.", type: "weather", source: "Bureau of Meteorology", link: "weather:", until: inHours(4) });
  await m.notifyUser({ title: "You're at Work", body: "Hand in the form", type: "place-reminder", source: "Place reminders" });
  await m.notifyUser({ title: "Missed call from Helper", body: "About dinner", type: "call", botId: bot.id });
  await m.notifyUser({ title: "Bill reminder", body: "Water bill", type: "payday-reminder", source: "Tracker", link: `payday:${bill.id}`, eventId: `payday:${bill.id}:2099-01-09:x` });
  await m.notifyUser({ title: "ChatGPT is nearly out of usage", body: "90%", type: "usage-limit", source: "ChatGPT", until: inHours(3) });
  await m.notifyUser({ title: "Server is down", body: "Restart it", botId: bot.id, priority: "high", source: "Helper" });
  const list = m.headsUps();
  assert.deepEqual(list.map((h) => h.title), ["Leave by 3:10 for Dentist", "Storm warning near Parramatta", "You're at Work", "Missed call from Helper", "Bill reminder", "ChatGPT is nearly out of usage", "Server is down"], "most urgent first");
  for (const h of list) {
    assert.ok(h.why.endsWith("."), h.title);
    assert.ok(h.source && h.at && h.action.label, h.title);
    assert.ok(Boolean(h.action.link) !== Boolean(h.action.botId), `${h.title} opens exactly one thing`);
    assert.deepEqual(Object.keys(h).sort(), ["action", "alertIds", "at", "detail", "id", "source", "title", "why"]);
  }
  assert.equal(list[4].why, "It's due on Friday 9 January.");
  assert.deepEqual(list[6].action, { label: "Open the chat", botId: bot.id });
});

test("quiet things and things shown elsewhere never become cards", async () => {
  await m.notifyUser({ title: "Morning Brief ready", body: "", type: "briefing" });
  await m.notifyUser({ title: "Muse: nudge", body: "", type: "phone-notification", priority: "low" });
  await m.notifyUser({ title: "A result", body: "", type: "bot-alert" });
  await m.notifyUser({ title: "Helper needs your OK", body: "", cardId: "c1", priority: "high" });
  await m.notifyUser({ title: "Message from Sam may need a reply", body: "", type: "reply-desk", link: "replydesk:gone" });
  await m.notifyUser({ title: "One failure", body: "", type: "routine-result", routineId: "nope" });
  assert.deepEqual(m.headsUps(), []);
});

test("a type added later still shows when it needs him", async () => {
  await m.notifyUser({ title: "Something new", body: "", type: "brand-new", priority: "high" });
  assert.deepEqual(m.headsUps().map((h) => [h.why, h.action]), [["It was marked as needing you.", { label: "See notifications", link: "feature:notifications" }]]);
});

test("a card goes away when it is too late to matter", async () => {
  await trip("Leave by 3:10");
  await m.notifyUser({ title: "Missed call", body: "", type: "call", botId: bot.id });
  assert.deepEqual(titles(), ["Leave by 3:10", "Missed call"]);
  assert.deepEqual(titles(Date.now() + 1.1 * HOUR), ["Missed call"], "the trip has started");
  assert.deepEqual(titles(Date.now() + 25 * HOUR), []);
});

test("repeats share one card, and dealing with the newest deals with the rest", async () => {
  await trip("Leave by 3:10");
  await trip("Leave now");
  const [one, ...rest] = m.headsUps();
  assert.equal(one.title, "Leave now");
  assert.equal(one.alertIds.length, 2);
  assert.equal(rest.length, 0);
  m.markAlertsRead([one.id]); // e.g. opened from the phone's notification
  assert.deepEqual(titles(), [], "the older one doesn't come back");
  await trip("Leave now: crash on the M4");
  assert.deepEqual(titles(), ["Leave now: crash on the M4"], "but something new does show");
});

test("sooner comes first", async () => {
  await trip("Later trip", { link: "journey:a", until: inHours(5) });
  await trip("Next trip", { link: "journey:b", until: inHours(0.4) });
  await trip("Later still", { link: "journey:c", until: inHours(6) });
  assert.equal(titles()[0], "Next trip");
});

test("a paid bill and a routine that works again clear themselves", async () => {
  const bill = m.addExpense({ title: "Power", kind: "bill", amountCents: 100, frequency: "monthly", firstDueDate: "2099-02-01" });
  await m.notifyUser({ title: "Bill reminder", body: "Power", type: "payday-reminder", link: `payday:${bill.id}`, eventId: `payday:${bill.id}:2099-02-01:x` });
  assert.deepEqual(titles(), ["Bill reminder"]);
  m.completeExpense(bill.id, { dueDate: "2099-02-01" });
  assert.deepEqual(titles(), []);

  const r = m.createRoutine({ botId: bot.id, title: "News", prompt: "Get the news", schedule: { type: "daily", time: "07:00" } });
  const run = (n, status) => m.addRun({ routineId: r.id, botId: bot.id, key: `k${n}`, trigger: "schedule", status, attempt: 1, finishedAt: new Date(Date.now() + n * 1000).toISOString() });
  run(1, "failed"); run(2, "failed");
  await m.notifyUser({ title: '"News" keeps failing', body: "", type: "routine-result", source: "News", routineId: r.id, botId: bot.id });
  assert.deepEqual(titles(), [], "two failures aren't worth a card");
  run(3, "failed");
  assert.equal(m.headsUps()[0].why, "It has failed 3 times in a row.");
  run(4, "succeeded");
  assert.deepEqual(titles(), []);
});

test("making cards changes nothing", async () => {
  await trip("Leave by 3:10");
  const before = JSON.stringify(m.listAlerts());
  m.headsUps();
  assert.equal(JSON.stringify(m.listAlerts()), before);
});
