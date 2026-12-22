// Decision Stage D (first hook): check-ins ask ChatGPT whether each new email should interrupt now, wait,
// or be kept quietly. Off by default; Advisory only labels; Assisted/Proactive reorder and leave quiet ones out;
// no answer, unsure or slow = exactly as before.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { load } from "./_load.mjs";

process.env.MAUSDROID_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "md-dec-mail-"));
const m = await load("test/_proactive-entry.ts");
m.ensureDefaultBots();
m.setFeature("proactive.heartbeats", true);
m.updateSettings((s) => void (s.quietHours = null));

let n = 0;
let mail = [];
const newMail = () => {
  n++;
  mail = [
    { key: `mail:urgent${n}`, kind: "mail", line: `School office: Pick-up changed today ${n}` },
    { key: `mail:promo${n}`, kind: "mail", line: `ShopCo: 20% off everything ${n}` },
    { key: `mail:normal${n}`, kind: "mail", line: `Sam: Photos from Sunday ${n}` },
  ];
};
m.setGatherersForTests({ mail: async () => mail, calendar: async () => [], failed: async () => [], stale: async () => [] });
const asked = [];
const answer = (f) => (/Pick-up/.test(f.line) ? "interrupt_now" : /ShopCo/.test(f.line) ? "log_only" : "later");
m.setMailSorterForTests(async (f) => (asked.push(f.line), { key: answer(f) }));
// listAlerts is newest first.
const lastAlert = () => m.listAlerts().find((a) => a.type === "heartbeat");

test("off by default: the check-in is unchanged and the model isn't asked", { timeout: 20000 }, async () => {
  newMail();
  const r = await m.heartbeat();
  assert.equal(r.result, "sent");
  assert.equal(asked.length, 0);
  assert.match(r.summary, /^Unread mail:\n• School office.*\n• ShopCo.*\n• Sam/);
  assert.doesNotMatch(r.summary, /looks|quieter|Needs attention/);
});

test("Disabled mode: unchanged even with the switch on", { timeout: 20000 }, async () => {
  m.setFeature("decisions.checkinMail", true);
  m.saveDecisionPrefs({ mode: "disabled" });
  newMail();
  const r = await m.heartbeat();
  assert.equal(asked.length, 0);
  assert.doesNotMatch(r.summary, /looks|quieter|Needs attention/);
});

test("Advisory: every email still shown, with a label", { timeout: 20000 }, async () => {
  m.saveDecisionPrefs({ mode: "advisory" });
  newMail();
  const r = await m.heartbeat();
  assert.equal(asked.length, 3);
  assert.match(r.summary, /• ⚡ School office: Pick-up changed today \d+ \(looks urgent\)/);
  assert.match(r.summary, /• ShopCo: 20% off everything \d+ \(looks like it can wait\)/);
  assert.match(r.summary, /• Sam: Photos from Sunday \d+$/m);
  assert.doesNotMatch(r.summary, /quieter|Needs attention/);
  assert.equal(lastAlert().priority, "low", "advisory doesn't change the alert itself");
});

test("Assisted: urgent first at normal priority; quiet ones left out and counted", { timeout: 20000 }, async () => {
  m.saveDecisionPrefs({ mode: "assisted" });
  newMail();
  const r = await m.heartbeat();
  assert.match(r.summary, /^Needs attention now:\n• School office: Pick-up changed today \d+\n\nUnread mail:\n• Sam: Photos from Sunday \d+\n\n1 quieter email left out of this summary/);
  assert.doesNotMatch(r.summary, /ShopCo/);
  const a = lastAlert();
  assert.match(a.title, /^Check-in: 1 needs attention now, 1 unread mail/);
  assert.equal(a.priority, "normal");
  // The quiet one isn't brought up again next time.
  assert.equal((await m.heartbeat()).result, "nothing new");
});

test("only quiet mail: no summary at all", { timeout: 20000 }, async () => {
  mail = [{ key: "mail:onlypromo", kind: "mail", line: "ShopCo: Last chance" }];
  const before = m.listAlerts().filter((a) => a.type === "heartbeat").length;
  const r = await m.heartbeat();
  assert.match(r.result, /^kept quiet: 1 quieter email/);
  assert.equal(m.listAlerts().filter((a) => a.type === "heartbeat").length, before);
});

test("no answer, invalid answers, errors: shown as before", { timeout: 20000 }, async () => {
  m.setMailSorterForTests(async (f) => {
    if (/Pick-up/.test(f.line)) return { key: "later", fallback: "no-ai" };
    if (/ShopCo/.test(f.line)) throw new Error("runner crashed");
    return { key: "log_only", fallback: "invalid-output" };
  });
  newMail();
  const r = await m.heartbeat();
  assert.match(r.summary, /^Unread mail:\n• School office.*\n• ShopCo.*\n• Sam/);
  assert.doesNotMatch(r.summary, /looks|quieter|Needs attention/);
});

test("too slow: the check-in doesn't wait past its limit, and late answers don't change it", { timeout: 20000 }, async () => {
  m.setMailSorterForTests((f) => new Promise((res) => setTimeout(() => res({ key: answer(f) }), /Sam/.test(f.line) ? 0 : 3000)), 300);
  newMail();
  const t0 = Date.now();
  const r = await m.heartbeat();
  assert.ok(Date.now() - t0 < 2500, "didn't wait for the slow answers");
  // Only Sam's answer ("later") came in time: everything shows as before.
  assert.match(r.summary, /^Unread mail:\n• School office.*\n• ShopCo.*\n• Sam/);
  assert.doesNotMatch(r.summary, /quieter|Needs attention/);
});
