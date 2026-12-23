// "Remind me when I get to work / leave work": fake phone location through the bridge, a fixed clock and a
// fixed calendar. Checks only happen around expected times; coordinates are never logged or stored.
// In-process; every test has a timeout so none can hang.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { load } from "./_load.mjs";
import { fakeModel, startEngine, useModel } from "./_engine.mjs";

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "md-prem-"));
const bridge = { fix: null, permission: "granted", gets: 0, permissionCalls: 0 };
const server = http.createServer((req, res) => {
  req.resume();
  req.on("end", () => {
    const send = (o) => (res.writeHead(200, { "content-type": "application/json" }), res.end(JSON.stringify(o)));
    if (req.url === "/location/get") {
      bridge.gets++;
      return send(bridge.fix);
    }
    if (req.url === "/location/permission") {
      bridge.permissionCalls++;
      return send({ permission: bridge.permission });
    }
    if (req.url === "/notify") return send({});
    send({});
  });
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
process.env.MAUSDROID_DATA_DIR = dataDir;
process.env.MAUSDROID_BRIDGE_URL = `http://127.0.0.1:${server.address().port}`;
process.env.MAUSDROID_BRIDGE_TOKEN = "x";
const m = await load("test/_place-entry.ts");
const T = { timeout: 20000 };
after(() => {
  server.closeAllConnections?.();
  server.close();
});

// Work is at (-33.8000, 151.2000). 0.005 degrees of latitude is about 555 m, 0.01 about 1.1 km.
const WORK = { lat: -33.8, lon: 151.2 };
const fixAt = (dLat, accuracy = 20) => ({ latitude: Math.round((WORK.lat + dLat) * 1e7) / 1e7 - 0.0000123, longitude: 151.2001234, accuracy_m: accuracy, timestamp: new Date().toISOString(), provider: "fused", permission: "granted", stale: false });
const INSIDE = () => fixAt(0.0003);
const FAR1 = () => fixAt(0.005);
const FAR2 = () => fixAt(0.01);

m.createBot({ name: "Maus" });
const work = m.setPlacePosition(m.savePlace({ name: "Work", aliases: ["the office"], work: true }).id, WORK.lat, WORK.lon);
m.savePlace({ name: "Home", home: true });

const day = (d, h = 0, min = 0) => new Date(2031, 2, d, h, min); // March 2031: the 3rd is a Monday
let stops = [];
m.deps.plans = async () => stops;
const stop = (d, from, to) => ({ key: `e${d}${from}`, start: day(d, from).toISOString(), end: day(d, to).toISOString(), title: "Class", place: { id: work.id, name: "Work" }, confidence: "likely", note: "" });
const reset = () => {
  for (const r of m.listPlaceReminders()) m.cancelPlaceReminder(r.id);
  bridge.gets = 0;
  bridge.permission = "granted";
  m.updateSettings((x) => void (x.quietHours = null));
};
const add = (over = {}) => m.addPlaceReminder({ place: work, when: "arrive", text: "Take the lab keys", ...over });
const sent = () => m.listAlerts().filter((a) => a.type === "place-reminder");

test("sanity: the test calendar is Monday 3 March 2031", T, () => {
  assert.equal(day(3).getDay(), 1);
});

test("when I get to Work: outside, then inside -> one notification with the text, then no more checks", T, async () => {
  reset();
  m.deps.now = () => day(3, 7, 0);
  stops = [stop(3, 9, 12)];
  const r = add();
  const before = sent().length;
  bridge.fix = FAR1();
  await m.runPlaceChecks(day(3, 8, 0)); // before the window opens (8:30)
  assert.equal(bridge.gets, 0, "no look before 30 minutes ahead");
  await m.runPlaceChecks(day(3, 8, 30));
  assert.equal(bridge.gets, 1);
  assert.equal(sent().length, before, "outside: nothing yet");
  bridge.fix = fixAt(0.0003, 400); // inside but too vague (400 m)
  await m.runPlaceChecks(day(3, 8, 35));
  assert.equal(sent().length, before, "a weak fix doesn't count");
  bridge.fix = INSIDE();
  await m.runPlaceChecks(day(3, 8, 40));
  const alerts = sent();
  assert.equal(alerts.length, before + 1);
  assert.equal(alerts[0].body, "Take the lab keys");
  assert.equal(alerts[0].priority, "normal");
  const gets = bridge.gets;
  await m.runPlaceChecks(day(3, 8, 45));
  await m.runPlaceChecks(day(3, 9, 0));
  assert.equal(bridge.gets, gets, "no further checks for a finished reminder");
  assert.equal(m.listPlaceReminders().some((x) => x.id === r.id), false, "marked done");
});

test("when I leave Work: inside, then two fixes moving away -> one notification; one weak far fix alone doesn't", T, async () => {
  reset();
  m.deps.now = () => day(4, 12, 0);
  stops = [stop(4, 9, 17)];
  add({ when: "leave", text: "Buy milk" });
  const before = sent().length;
  bridge.fix = INSIDE();
  await m.runPlaceChecks(day(4, 16, 55));
  assert.equal(bridge.gets, 0, "not before the last plan ends");
  await m.runPlaceChecks(day(4, 17, 0));
  bridge.fix = fixAt(0.01, 500); // far but vague
  await m.runPlaceChecks(day(4, 17, 5));
  bridge.fix = FAR1();
  await m.runPlaceChecks(day(4, 17, 10)); // one good far fix alone
  assert.equal(sent().length, before, "one far fix is not enough");
  bridge.fix = FAR2(); // farther than the last one
  await m.runPlaceChecks(day(4, 17, 15));
  assert.equal(sent().length, before + 1);
  assert.equal(sent()[0].body, "Buy milk");
  const gets = bridge.gets;
  await m.runPlaceChecks(day(4, 17, 20));
  assert.equal(bridge.gets, gets);
});

test("leaving needs to have been seen inside first, and the second fix must be farther", T, async () => {
  reset();
  m.deps.now = () => day(5, 12, 0);
  stops = [stop(5, 9, 17)];
  add({ when: "leave", text: "Water the plants" });
  const before = sent().length;
  bridge.fix = FAR1();
  await m.runPlaceChecks(day(5, 17, 0));
  bridge.fix = FAR2();
  await m.runPlaceChecks(day(5, 17, 5));
  assert.equal(sent().length, before, "never seen inside: no trigger");
  bridge.fix = INSIDE();
  await m.runPlaceChecks(day(5, 17, 10));
  bridge.fix = FAR2();
  await m.runPlaceChecks(day(5, 17, 15));
  bridge.fix = FAR1(); // closer than the last one: not moving away
  await m.runPlaceChecks(day(5, 17, 20));
  assert.equal(sent().length, before);
  bridge.fix = FAR2();
  await m.runPlaceChecks(day(5, 17, 25));
  assert.equal(sent().length, before + 1);
});

test("Work with nothing known: leave checks start at 3 pm on weekdays and stop after 2 hours", T, async () => {
  reset();
  stops = [];
  m.deps.now = () => day(6, 8, 0);
  add({ when: "leave", text: "Call the bank" });
  bridge.fix = INSIDE();
  await m.runPlaceChecks(day(6, 14, 55));
  assert.equal(bridge.gets, 0);
  await m.runPlaceChecks(day(6, 15, 0));
  assert.equal(bridge.gets, 1);
  await m.runPlaceChecks(day(6, 17, 10));
  assert.equal(bridge.gets, 1, "past 5 pm: no more looking");
});

test("no plan at Work today: slower checks (every 15 minutes, 7 am to 7 pm) and never more than 20 fixes a day", T, async () => {
  reset();
  stops = [];
  m.deps.now = () => day(10, 6, 0);
  add({ text: "Sign in" });
  add({ text: "Open the shutters" }); // two reminders share the same cap and the same fixes
  bridge.fix = FAR1();
  await m.runPlaceChecks(day(10, 6, 55));
  assert.equal(bridge.gets, 0, "before 7 am");
  // Every 5 minutes for the first hour -> only every 15 minutes count: 7:00, 7:15, 7:30, 7:45, 8:00.
  for (let min = 0; min <= 60; min += 5) await m.runPlaceChecks(day(10, 7, min));
  assert.equal(bridge.gets, 5);
  for (let t = 8 * 60 + 5; t <= 19 * 60 + 10; t += 5) await m.runPlaceChecks(day(10, Math.floor(t / 60), t % 60));
  assert.equal(bridge.gets, 20, "the daily cap holds");
  assert.equal(sent().filter((a) => /Sign in|Open the shutters/.test(a.body)).length, 0);
  // The next day starts fresh.
  m.deps.now = () => day(11, 6, 0);
  await m.runPlaceChecks(day(11, 7, 0));
  assert.equal(bridge.gets, 21);
});

test("an unknown place name returns a question listing the saved places", T, () => {
  const q = m.findPlaceByName("the gym");
  assert.ok("question" in q);
  assert.match(q.question, /Saved places: Work, Home\./);
  assert.match(q.question, /"the gym"/);
  assert.ok("place" in m.findPlaceByName("Work"));
  assert.ok("place" in m.findPlaceByName("work"));
  assert.ok("place" in m.findPlaceByName("the office"), "an alias matches");
  m.savePlace({ name: "Work Annex" });
  assert.ok("place" in m.findPlaceByName("Work"), "an exact name beats a longer one");
  assert.ok("question" in m.findPlaceByName("Work Annex or Home"), "two places: asks");
  assert.throws(() => m.addPlaceReminder({ place: m.listPlaces().find((p) => p.name === "Home"), when: "arrive", text: "x" }), /saved position/);
});

test("location permission missing: exactly one card, no repeated attempts, resumes when it changes", T, async () => {
  reset();
  stops = [stop(12, 9, 12)];
  m.deps.now = () => day(12, 7, 0);
  add({ text: "Bring the form" });
  bridge.permission = "denied";
  bridge.fix = { permission: "denied", error: "permission_denied" };
  const cards = () => m.pendingCards().filter((c) => /Place reminders need location/.test(c.title));
  await m.runPlaceChecks(day(12, 8, 30));
  assert.equal(bridge.gets, 1);
  assert.equal(cards().length, 1);
  assert.equal(cards()[0].link, "settings:phone");
  assert.match(cards()[0].detail, /Settings → Phone → Location/);
  for (const min of [35, 40, 45, 50, 55]) await m.runPlaceChecks(day(12, 8, min));
  await m.runPlaceChecks(day(12, 9, 0));
  assert.equal(bridge.gets, 1, "no more attempts while permission is missing");
  assert.equal(cards().length, 1, "still just one card");
  bridge.permission = "granted";
  bridge.fix = INSIDE();
  await m.runPlaceChecks(day(12, 9, 10));
  assert.equal(bridge.gets, 2, "tries again once the permission changed");
  assert.equal(sent().some((a) => a.body === "Bring the form"), true);
  assert.equal(cards().length, 0, "the card goes away when location is allowed");
});

test("a repeating weekday reminder fires again the next weekday, not on the weekend", T, async () => {
  reset();
  m.deps.now = () => day(7, 6, 0); // Friday
  const r = add({ repeat: "every weekday", text: "Check the roster" });
  const count = () => sent().filter((a) => a.body === "Check the roster").length;
  bridge.fix = INSIDE();
  stops = [stop(7, 9, 12)];
  await m.runPlaceChecks(day(7, 8, 30));
  assert.equal(count(), 1);
  assert.equal(m.listPlaceReminders().find((x) => x.id === r.id)?.notBefore, "2031-03-10", "kept for Monday");
  stops = [stop(8, 9, 12)];
  const gets = bridge.gets;
  for (const [d, min] of [[8, 8 * 60 + 30], [8, 8 * 60 + 35], [9, 8 * 60 + 30]]) await m.runPlaceChecks(day(d, Math.floor(min / 60), min % 60));
  assert.equal(bridge.gets, gets, "nothing on Saturday or Sunday");
  assert.equal(count(), 1);
  stops = [stop(10, 9, 12)];
  await m.runPlaceChecks(day(10, 8, 30));
  assert.equal(count(), 2, "Monday");
  assert.ok(m.listPlaceReminders().some((x) => x.id === r.id), "still active");
});

test("quiet hours hold the notification until they end", T, async () => {
  reset();
  m.deps.now = () => day(13, 6, 0);
  stops = [stop(13, 9, 12)];
  add({ text: "Quiet one" });
  // An hour either side of now: "all day" can't include its own last minute.
  const at = (h) => new Date(Date.now() + h * 3600_000).toTimeString().slice(0, 5);
  m.updateSettings((x) => void (x.quietHours = { start: at(-1), end: at(1) }));
  bridge.fix = INSIDE();
  await m.runPlaceChecks(day(13, 8, 30));
  assert.equal(sent().filter((a) => a.body === "Quiet one").length, 0, "held back");
  m.updateSettings((x) => void (x.quietHours = null));
  await m.runPlaceChecks(day(13, 8, 35));
  assert.equal(sent().filter((a) => a.body === "Quiet one").length, 1, "delivered once quiet hours ended");
  assert.equal(sent().find((a) => a.body === "Quiet one").tier, "act", "reaches the phone like other reminders");
});

test("sound is only on when asked for", T, async () => {
  reset();
  m.deps.now = () => day(14, 6, 0);
  stops = [stop(14, 9, 12)];
  add({ text: "Loud one", sound: true });
  bridge.fix = INSIDE();
  await m.runPlaceChecks(day(14, 8, 30));
  assert.equal(sent().find((a) => a.body === "Loud one").priority, "high");
});

test("coordinates never appear in the log or in stored data", T, async () => {
  m.flushAll();
  const checks = m.recentPlaceChecks();
  assert.ok(checks.length > 10);
  for (const c of checks) assert.deepEqual(Object.keys(c).sort(), ["at", "outcome", "place", "when"]);
  assert.ok(checks.every((c) => ["inside", "outside", "no fix"].includes(c.outcome)));
  const bad = [];
  for (const f of fs.readdirSync(dataDir)) {
    if (f === "places.json") continue; // the saved place's own position is saved on purpose
    const text = fs.readFileSync(path.join(dataDir, f), "utf8");
    // (A saved time such as 09:12:33.804 isn't a position.)
    if (/(?<!\d\d:\d\d:)33\.(79|80|81)|151\.2001/.test(text)) bad.push(f);
  }
  assert.deepEqual(bad, [], "no coordinates in any stored file");
});

test("bot tools: no approval needed, unknown place asks, add/list/cancel", { timeout: 60000 }, async (t) => {
  const queue = [];
  const model = await fakeModel((body) => {
    const last = body.messages.at(-1);
    if (last.role === "user" && /^TOOL /.test(String(last.content))) return queue.shift() ?? { text: "Done." };
    return { text: "Done." };
  });
  const e = await startEngine();
  t.after(async () => {
    await e.stop();
    model.close();
    fs.rmSync(e.dir, { recursive: true, force: true });
  });
  await useModel(e, model.url);
  const maus = (await e.call("/api/state")).data.bots.find((b) => b.name === "Main");
  let n = 0;
  const tool = async (name, args = {}) => {
    queue.length = 0;
    queue.push({ tool: name, args });
    const marker = `TOOL ${++n}`;
    await e.call(`/api/bots/${maus.id}/messages`, "POST", { text: marker });
    const result = await e.until(() => model.seen.find((b) => b.messages.at(-1).role === "tool" && b.messages.some((x) => x.role === "user" && String(x.content) === marker))?.messages.at(-1), `${name} result`);
    assert.equal((await e.call("/api/cards")).data.filter((c) => c.botId === maus.id).length, 0, `${name} asked for approval`);
    return String(typeof result.content === "string" ? result.content : JSON.stringify(result.content));
  };
  const cat = (await e.call("/api/tools")).data.tools;
  for (const name of ["place_reminder_add", "place_reminder_list", "place_reminder_cancel"]) assert.equal(cat.find((x) => x.name === name)?.risky, false, `${name} needs no approval`);
  await e.call("/api/places", "POST", { name: "Work", work: true });
  await e.call("/api/places", "POST", { name: "Home", home: true });
  assert.match(await tool("place_reminder_add", { place: "the gym", when: "arrive", text: "x" }), /Saved places: Work, Home/);
  assert.match(await tool("place_reminder_add", { place: "Work", when: "arrive", text: "x" }), /saved position/);
  assert.match(await tool("place_reminder_cancel", { id: "nope" }), /no active reminder/);
  const list0 = JSON.parse(await tool("place_reminder_list"));
  assert.deepEqual(list0, []);
});
