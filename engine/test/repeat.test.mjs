// Repeating tasks stay on saved code: outages, restarts, page changes and an AI that is down never send a job back to
// AI for good. The clock is moved by hand; the web server and the AI are small local stand-ins.
import { after, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { load } from "./_load.mjs";
import { fakeModel } from "./_engine.mjs";

process.env.MAUSDROID_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "md-repeat-"));
const DAY = 86_400_000, MIN = 60_000;
const RealDate = Date;
// The clock always starts at noon tomorrow. Started from the real time, the 60 days could end just before the 03:00 the
// later tests use, so those jobs also ran by themselves (any test run between about 00:00 and 00:35 UTC failed).
const noon = new RealDate();
noon.setHours(36, 0, 0, 0);
let offset = noon.getTime() - RealDate.now();
globalThis.Date = class extends RealDate {
  constructor(...a) { super(...(a.length ? a : [RealDate.now() + offset])); }
  static now() { return RealDate.now() + offset; }
};
const goTo = (t) => { offset = Math.max(offset, t - RealDate.now()); };

let down = false, aiDown = false, page = "Price: $10", hits = 0;
const web = http.createServer((_q, res) => { hits++; if (down) { res.writeHead(503); return res.end("busy"); } res.end(page); });
await new Promise((r) => web.listen(0, "127.0.0.1", r));
const URL_ = `http://127.0.0.1:${web.address().port}/`;

const code = {
  Price: (fixed) => `async ({ fetchText }) => { const m = /${fixed ? "Cost: AUD " : "Price: \\\\$"}(\\d+)/.exec(await fetchText("${URL_}")); if (!m) throw new Error("no price on the page"); return "The price is " + m[1] + " dollars."; }`.replaceAll("\\\\", "\\"),
  Count: () => `async ({ fetchText, loadState, saveState, notify }) => { const s = await loadState() || { n: 0 }; await saveState({ n: s.n + 1 }); await notify("Count", "Number " + (s.n + 1)); await fetchText("${URL_}"); return "Counted " + (s.n + 1) + "."; }`,
  Desk: () => `async ({ messages }) => "Messages waiting: " + (await messages({ needsReply: true })).length + "."`,
  Calls: () => `async ({ phoneNotifications }) => "Phone notices: " + (await phoneNotifications(24)).length + "."`,
  Storm: () => `async ({ alert, notify }) => { const a = await alert(); if (!a) throw new Error("no alert"); await notify("Storm noted", a.slice(0, 60)); return "Noted the alert."; }`,
};
const calls = { run: {}, write: {}, failed: 0 };
let writer = null;
const model = await fakeModel(async (body) => {
  const text = JSON.stringify(body.messages);
  if (aiDown) { calls.failed++; return { status: 500, error: "down" }; }
  const last = JSON.stringify(body.messages.at(-1));
  const title = Object.keys(code).find((k) => last.includes(`"${k} job`) || last.includes(`${k} job`)) ?? "other";
  const writing = /without AI|stopped working/.test(last);
  const kind = writing ? "write" : "run";
  calls[kind][title] = (calls[kind][title] ?? 0) + 1;
  if (writing && writer) return { text: await writer(text) };
  return { text: writing ? code[title](page.startsWith("Cost")) : "Checked, all fine." };
});
const m = await load("test/_repeat-entry.ts");
m.updateSettings((s) => { s.providers.push({ id: "standin", label: "Stand-in", kind: "openai", baseUrl: model.url, defaultModel: "fake", models: [], enabled: true, needsKey: false }); s.defaultProvider = "standin"; });
const bot = m.createBot({ name: "Tester", persona: "You test things." });
m.startScheduler();
after(() => { globalThis.Date = RealDate; model.close(); web.close(); setTimeout(() => process.exit(process.exitCode ?? 0), 200).unref(); });

const pause = (ms) => new Promise((r) => setTimeout(r, ms));
/** Waits until nothing is running and no code is being written. */
async function settle() {
  for (let i = 0, quiet = 0; i < 3000 && quiet < 4; i++) {
    await pause(4);
    quiet = m.listRuns(undefined, 40).some((r) => ["queued", "running"].includes(r.status)) ? 0 : quiet + 1;
  }
}
async function until(fn, what) {
  for (let i = 0; i < 1000; i++) { const v = fn(); if (v) return v; await pause(5); }
  assert.fail(`timed out waiting for: ${what}`);
}
const make = (k, schedule = { kind: "daily", time: "08:00" }) => m.createRoutine({ botId: bot.id, title: `${k} job`, prompt: `Do the ${k} job and report the number.`, schedule });
const total = (k) => (calls.run[k] ?? 0) + (calls.write[k] ?? 0);
const last = (r) => m.listRuns(r.id, 1)[0];

test("what counts as an outage: only the helper's own error decides", () => {
  const err = (p) => Object.assign(new Error("x"), p);
  for (const e of [err({ status: 503 }), err({ status: 408 }), err({ status: 429 }), err({ code: "ENOTFOUND" }), err({ name: "TimeoutError" }), Object.assign(new Error("fetch failed"), { cause: err({ code: "ECONNRESET" }) })]) assert.equal(m.temporary(e), true, JSON.stringify(e));
  for (const e of [err({ status: 404 }), err({ status: 401 }), err({ status: 403 }), err({ status: 410 }), new Error("HTTP 503"), new Error("ETIMEDOUT"), "503", null]) assert.equal(m.temporary(e), false, String(e));
});

test("60 days of five repeating jobs with outages, a changed page and the AI down", async (t) => {
  const daily = ["Price", "Count", "Desk", "Calls"].map((k, i) => make(k, { kind: "daily", time: `08:${i}0` })); // apart, so each AI request is one job
  const storm = make("Storm", { kind: "alert", alert: { type: "weather" } });
  const start = Date.now(), end = start + 60 * DAY;
  const on = (d, h = 0) => start + d * DAY + h * 3600_000;
  // [day, length in days]: two of about 15 minutes, one that outlasts every retry, and one of a whole day.
  const outages = [[7, 0.01], [14, 0.012], [21, 0.5], [40, 1.2]];
  let alertAt = on(0.1), n = 0;
  while (Date.now() < end) {
    const retry = m.listRuns(undefined, 300).filter((r) => r.retryAt && !r.retried).map((r) => Date.parse(r.retryAt));
    const next = Math.min(alertAt, ...daily.map((r) => Date.parse(m.getRoutine(r.id).nextRunAt)), ...retry);
    goTo(next + 500);
    const now = Date.now();
    const d8 = (d) => { const x = new RealDate(on(d)); x.setHours(8, 0, 0, 0); return x.getTime(); };
    down = outages.some(([d, len]) => now >= d8(d) - MIN && now < d8(d) + len * DAY);
    aiDown = now >= d8(30) - MIN && now < d8(32) + MIN;
    if (now >= d8(30) - MIN) page = "Cost: AUD 12";
    if (now >= alertAt) { m.handleAlert({ id: `a${n}`, type: "weather", source: "test", title: `Storm ${n}`, body: "Heavy rain", priority: "normal", eventId: `storm-${n++}`, at: new Date().toISOString(), tier: "info", read: false }); alertAt += 3 * DAY; }
    m.tick(new Date());
    await settle();
  }
  down = aiDown = false;
  for (const k of ["Count", "Desk", "Calls", "Storm"]) assert.deepEqual([calls.run[k], calls.write[k]], [1, 1], `${k}: one AI run and one time writing the code, in 60 days`);
  assert.equal(calls.write.Price, 2, "the changed page needed new code once");
  assert.ok(calls.run.Price <= 5, `Price used the AI ${calls.run.Price} times`);
  for (const r of [...daily, storm]) {
    assert.equal(m.routineDetails(m.getRoutine(r.id)).runLine, "Runs by saved code, no AI", r.title);
    assert.equal(last(r).status, "succeeded");
  }
  assert.equal(last(daily[0]).result, "The price is 12 dollars.");
  // The counter saves and notifies BEFORE the page is read, so a failed try must leave no trace.
  const counted = m.listRuns(daily[1].id, 300).filter((r) => r.via === "script" && r.status === "succeeded").map((r) => Number(/\d+/.exec(r.result)[0])).reverse();
  assert.deepEqual(counted, counted.map((_, i) => i + 1), "every number once, in order: no doubled or lost effects");
  assert.ok(counted.length >= 56, `${counted.length} of 59; only the long outages may cost a day`);
  const asked = Object.keys(code).reduce((a, k) => a + total(k), 0);
  const runs = [...daily, storm].reduce((a, r) => a + m.listRuns(r.id, 300).filter((x) => x.status === "succeeded").length, 0);
  t.diagnostic(`${runs} successful runs in 60 days, ${asked} AI answers (${calls.failed} more asked while the AI was down)`);
  assert.ok(asked <= 16);
  for (const r of [...daily, storm]) m.pauseRoutine(r.id);
});

test("an outage: same code again after 1, 5 and 15 minutes, then one plain failure; a pause or an edit drops the retry", async () => {
  page = "Price: $10";
  const r = make("Price", { kind: "daily", time: "03:00" });
  m.changeScript(r.id, (x) => { x.mode = "script"; x.script = code.Price(false); });
  const before = total("Price"), told = () => m.listAlerts().filter((a) => a.title.includes(r.title)).length, t0 = told();
  down = true;
  m.runRoutineNow(r.id);
  await settle();
  const waits = [];
  for (let i = 0; i < 3; i++) {
    const x = last(r);
    assert.equal(x.status, "failed"); assert.equal(told(), t0, "nothing said yet");
    waits.push(Math.round((Date.parse(x.retryAt) - Date.parse(x.finishedAt)) / MIN));
    goTo(Date.parse(x.retryAt) + 100); m.tick(new Date()); await settle();
  }
  assert.deepEqual(waits, [1, 5, 15]);
  assert.equal(last(r).retryAt, undefined); assert.match(last(r).error, /wasn't available/);
  assert.equal(told(), t0 + 1); assert.equal(total("Price"), before, "no AI call");
  assert.equal(m.getRoutine(r.id).scriptInfo.fails, 0, "no strike against the code");

  for (const stop of [() => m.pauseRoutine(r.id), () => m.updateRoutine(r.id, { enabled: true, prompt: "Do the Price job another way." })]) {
    m.updateRoutine(r.id, { enabled: true });
    m.runRoutineNow(r.id); await settle();
    const count = m.listRuns(r.id, 100).length, at = Date.parse(last(r).retryAt);
    stop(); goTo(at + 100); m.tick(new Date()); await settle();
    assert.equal(m.listRuns(r.id, 100).filter((x) => x.trigger === "retry").length, 3, "the old retry was dropped");
    assert.ok(m.listRuns(r.id, 100).length >= count);
  }
  down = false; m.deleteRoutine(r.id);
});

test("a restart in the middle of saved code runs the saved code again, not the AI", async () => {
  page = "Price: $10";
  const r = make("Price", { kind: "daily", time: "03:00" });
  m.changeScript(r.id, (x) => { x.mode = "script"; x.script = code.Price(false); });
  const before = total("Price");
  m.runRoutineNow(r.id);
  m.recoverAfterRestart();
  const x = last(r);
  assert.equal(x.status, "failed");
  await settle();
  goTo(Date.parse(x.retryAt) + 100); m.tick(new Date()); await settle();
  assert.deepEqual([last(r).via, last(r).status, last(r).trigger], ["script", "succeeded", "retry"]);
  assert.equal(total("Price"), before);
  m.deleteRoutine(r.id);
});

test("an address that is gone for good is treated as broken after three runs over two days", () => {
  const r = make("Desk", { kind: "daily", time: "03:00" });
  assert.equal(m.outageLasted(r.id), false); assert.equal(m.outageLasted(r.id), false); assert.equal(m.outageLasted(r.id), false, "three in one day is still an outage");
  offset += 2 * DAY; assert.equal(m.outageLasted(r.id), true);
  m.deleteRoutine(r.id);
});

test("three real failures pause the code; it is rewritten later, first after days, then monthly, never given up", async () => {
  const r = make("Desk", { kind: "daily", time: "03:00" });
  m.changeScript(r.id, (x) => { x.mode = "script"; x.script = "bad"; x.scriptInfo.aiWins = 1; });
  for (let i = 0; i < 3; i++) m.scriptFailed(r.id, "no data");
  const info = () => m.getRoutine(r.id).scriptInfo, days = () => Math.round((info().nextTry - Date.now()) / DAY);
  assert.equal(m.usesScript(m.getRoutine(r.id), "schedule"), false);
  const gaps = [days()];
  writer = async () => "async () => { throw new Error('still no data'); }";
  for (let i = 0; i < 6; i++) { offset += days() * DAY + MIN; await m.afterAiRun(r.id, true); gaps.push(days()); }
  assert.deepEqual(gaps, [1, 3, 7, 14, 30, 30, 30]);
  assert.match(m.routineDetails(m.getRoutine(r.id)).runLine, /^Saved code is being fixed \(next try \d+ \w{3}\)$/);
  // The AI being down when it's time doesn't use up a try.
  aiDown = true; offset += 31 * DAY; const tries = info().repairs; await m.afterAiRun(r.id, true);
  assert.equal(info().repairs, tries); assert.ok(info().nextTry - Date.now() < DAY); aiDown = false;
  writer = null; offset += DAY; await m.afterAiRun(r.id, true);
  assert.equal(m.usesScript(m.getRoutine(r.id), "schedule"), true, "back on saved code");
  m.deleteRoutine(r.id);
});

test("new code is tried before it is trusted, and a draft for an edited or deleted job is thrown away", async () => {
  page = "Price: $10";
  let r = make("Price", { kind: "daily", time: "03:00" });
  let drafts = 0;
  writer = async () => (++drafts === 1 ? "async () => undefined" : code.Price(false));
  await m.afterAiRun(r.id, true);
  assert.equal(drafts, 2, "the first draft returned nothing, so it was repaired once"); assert.equal(m.getRoutine(r.id).script, code.Price(false));
  for (const change of [(id) => m.updateRoutine(id, { prompt: "Something else entirely." }), (id) => m.deleteRoutine(id)]) {
    r = make("Price", { kind: "daily", time: "03:00" });
    writer = async () => { change(r.id); return code.Price(false); };
    await m.afterAiRun(r.id, true);
    assert.equal(m.getRoutine(r.id)?.script, undefined);
  }
  // The website is down while checking: keep the draft and check it later without another AI call.
  writer = null; down = true; r = make("Price", { kind: "daily", time: "03:00" });
  await m.afterAiRun(r.id, true);
  assert.equal(m.getRoutine(r.id).script, undefined); assert.ok(m.getRoutine(r.id).scriptInfo.pending);
  const n = total("Price"); down = false; offset += 16 * MIN; await m.checkPending();
  assert.equal(m.getRoutine(r.id).mode, "script"); assert.equal(total("Price"), n);
  m.deleteRoutine(r.id);
});

test("a job that watches for an outage still reports it, once every retry agrees the site is down", async () => {
  const r = make("Watch", { kind: "daily", time: "03:00" });
  m.changeScript(r.id, (x) => { x.mode = "script"; x.script = `async ({ fetchText, notify }) => { try { await fetchText("${URL_}"); return "The site is up."; } catch { await notify("Watch says", "The site is down."); return "The site is down."; } }`; });
  const said = () => m.listAlerts().filter((a) => a.title === "Watch says").length;
  down = true; m.runRoutineNow(r.id); await settle();
  for (let i = 0; i < 3; i++) { assert.equal(said(), 0, "a blip is not reported"); goTo(Date.parse(last(r).retryAt) + 100); m.tick(new Date()); await settle(); }
  assert.deepEqual([last(r).status, last(r).via, last(r).result, said()], ["succeeded", "script", "The site is down.", 1]);
  down = false; m.deleteRoutine(r.id);
});

test("a draft with a wrong address isn't re-checked forever, and a rename or new time keeps the code", async () => {
  let drafts = 0, r = make("Price", { kind: "daily", time: "03:00" });
  writer = async () => (++drafts === 1 ? 'async ({ fetchText }) => await fetchText("http://127.0.0.1:1/")' : code.Price(false));
  await m.afterAiRun(r.id, true);
  assert.ok(m.getRoutine(r.id).scriptInfo.pending);
  offset += DAY; await m.checkPending(); assert.equal(drafts, 1, "still waiting, no AI used");
  offset += 1.1 * DAY; await m.checkPending();
  assert.equal(drafts, 2); assert.equal(m.getRoutine(r.id).script, code.Price(false));
  writer = null;
  m.updateRoutine(r.id, { title: "Price job, renamed", schedule: { kind: "daily", time: "04:00", conditions: "" } });
  assert.equal(m.getRoutine(r.id).mode, "script");
  m.deleteRoutine(r.id);
});
