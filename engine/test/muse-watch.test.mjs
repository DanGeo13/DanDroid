// Muse watch: once a day DanDroid does, by itself and only when safe, what Muse's
// notifications show it anticipates. Mocked notifications only; nothing touches Muse.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { load } from "./_load.mjs";

process.env.MAUSDROID_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "md-muse-"));
const m = await load("test/_muse-entry.ts");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const SECRET = "ZEBRA-PHRASE-7731";
const logs = [];
for (const k of ["log", "error", "warn"]) {
  const orig = console[k];
  console[k] = (...a) => (logs.push(a.map(String).join(" ")), orig(...a));
}

const maus = m.createBot({ name: "Maus" });
let seq = 0;
/** Muse notifications at `hh:mm` local time on each of the last `days` days. */
function muse(title, text, hh, mm, days = 2) {
  const items = [];
  for (let d = 0; d < days; d++) {
    const at = new Date();
    at.setDate(at.getDate() - d);
    at.setHours(hh, mm, 0, 0);
    items.push({ key: `k${++seq}`, pkg: "com.meta.muse", app: "Muse", title, text: `${text} ${SECRET}`, postedAt: at.getTime() });
  }
  return m.addIncoming(items);
}
const mine = () => m.listRoutines().filter((r) => r.title.startsWith("Muse watch:"));
const notes = () => m.listAlerts().filter((a) => a.type === "muse-watch");
const noBuild = async () => assert.fail("no build expected");

test("no new Muse notifications: nothing happens, nothing sent", async () => {
  const r = await m.runWatch({ build: noBuild });
  assert.equal(r.ran, true);
  assert.equal(r.reason, "none");
  assert.equal(mine().length, 0);
  assert.equal(notes().length, 0);
  assert.equal(m.listProposals().length, 0);
  assert.ok(m.status().lastWatchAt, "last watch time is shown");
});

test("a daily reminder Muse sends that DanDroid lacks: one notify-only routine, history with Undo, one note", async () => {
  await sleep(5);
  muse("Evening walk", "Don't forget your walk", 18, 30);
  const r = await m.runWatch({ build: noBuild });
  assert.deepEqual([r.routines, r.cards, r.builds], [1, 0, 0]);
  const [rt] = mine();
  assert.equal(rt.botId, maus.id, "on the main bot");
  assert.deepEqual(rt.schedule, { kind: "daily", time: "18:30" });
  assert.equal(rt.enabled, true);
  assert.deepEqual(rt.allowedTools, m.WATCH_TOOLS);
  for (const t of rt.allowedTools) assert.ok(!/send|post|pay|buy|delete|accept|draft|create|composio|browser/.test(t), `${t} is read-only or notify`);
  assert.match(rt.prompt, /Never send, post, pay, buy, delete, accept or change anything outside DanDroid/);
  const hist = m.listProposals().filter((p) => p.museWatch);
  assert.equal(hist.length, 1);
  assert.equal(hist[0].status, "applied");
  assert.equal(hist[0].museWatch.routineId, rt.id);
  assert.match(hist[0].title, /Set up from Muse watch/);
  assert.match(hist[0].change, /Muse sent 2 of these/);
  assert.equal(notes().length, 1);
  assert.equal(notes()[0].priority, "normal");
  assert.match(notes()[0].title, /DanDroid now does 1 thing Muse was doing/);
  assert.equal(notes()[0].link, "improve:");
  assert.equal(m.status().setUp.length, 1);
});

test("a pattern DanDroid already covers: nothing is created; the same kind is never set up twice", async () => {
  await sleep(5);
  m.createRoutine({ botId: maus.id, title: "Weather check", prompt: "Look at the forecast and tell me if I need an umbrella.", schedule: { kind: "daily", time: "07:00" } });
  muse("Rain later", "Check the forecast: rain at 4", 7, 10);
  const before = m.listRoutines().length;
  const r = await m.runWatch({ build: noBuild });
  assert.deepEqual([r.routines, r.cards, r.builds], [0, 0, 0]);
  assert.equal(m.listRoutines().length, before);
  assert.equal(notes().length, 1, "no new note");
  // The walk reminder again: already set up, so not set up twice.
  await sleep(5);
  muse("Evening walk", "Don't forget your walk", 18, 35);
  assert.equal((await m.runWatch({ build: noBuild })).routines, 0);
  assert.equal(mine().length, 1);
});

test("a pattern that needs sending a message: no routine, one suggestion card", async () => {
  await sleep(5);
  const before = m.listRoutines().length;
  muse("Follow up with Sam", "Want me to send Sam a message about dinner?", 9, 0);
  const r = await m.runWatch({ build: noBuild });
  assert.deepEqual([r.routines, r.cards, r.builds], [0, 1, 0]);
  assert.equal(m.listRoutines().length, before);
  const cards = m.listProposals().filter((p) => /Muse does this for you/.test(p.title));
  assert.equal(cards.length, 1);
  assert.ok(["waiting", "shown"].includes(cards[0].status));
  assert.equal(notes().length, 1, "no note for a card");
  // Again: not suggested twice.
  await sleep(5);
  muse("Follow up with Sam", "Want me to send Sam a message about dinner?", 9, 5);
  assert.equal((await m.runWatch({ build: noBuild })).cards, 0);
});

test("undo removes exactly that routine; the kind isn't re-created on the next watch", async () => {
  await sleep(5);
  const others = m.listRoutines().filter((r) => !r.title.startsWith("Muse watch:")).map((r) => r.id);
  const [rt] = mine();
  const hist = m.listProposals().find((p) => p.museWatch?.routineId === rt.id);
  m.undo(hist.id);
  assert.equal(mine().length, 0);
  assert.deepEqual(m.listRoutines().map((r) => r.id).sort(), others.sort(), "nothing else changed");
  assert.equal(m.getProposal(hist.id).museWatch.undone, true);
  assert.throws(() => m.undo(hist.id), /Already undone/);
  assert.equal(m.status().setUp.length, 0);
  muse("Evening walk", "Don't forget your walk", 18, 30);
  const r = await m.runWatch({ build: noBuild });
  assert.equal(r.routines, 0, "Dan undid it");
  assert.equal(mine().length, 0);
});

test("at most one cloud build a day; switching Muse watch off stops it", async () => {
  await sleep(5);
  const calls = [];
  const build = async (title, spec) => (calls.push({ title, spec }), { status: "building", id: "imp_x" });
  muse("Lights", "Your lights usually go on at dusk, check the lights", 17, 0);
  muse("Steps", "Check your steps so far today", 12, 0);
  const r = await m.runWatch({ build });
  assert.equal(r.builds, 1);
  assert.equal(calls.length, 1);
  assert.match(calls[0].spec, /read-only/);
  assert.match(calls[0].spec, /never send, post, pay, buy, delete, accept or change anything outside DanDroid/);
  await sleep(5);
  muse("Steps", "Check your steps so far today", 12, 5);
  assert.equal((await m.runWatch({ build })).builds, 0, "the second one waits for another day");
  assert.equal(calls.length, 1);

  m.setEnabled(false);
  await sleep(5);
  muse("Pills", "Don't forget your medicine", 8, 0);
  const off = await m.runWatch({ build });
  assert.equal(off.ran, false);
  assert.equal(off.reason, "off");
  assert.equal(mine().length, 0);
  m.setEnabled(true);
});

test("no notification message body appears in logs, routine prompts, history or notes", async () => {
  await sleep(5);
  muse("Pills", "Don't forget your medicine", 8, 0);
  assert.equal((await m.runWatch({ build: noBuild })).routines, 1);
  assert.equal(mine().length, 1);
  m.flushAll();
  const seen = JSON.stringify({
    routines: m.listRoutines(),
    proposals: m.listProposals(),
    notes: notes(),
    others: m.listAlerts().filter((a) => a.type !== "phone-notification"),
    status: m.status(),
    state: fs.readFileSync(path.join(process.env.MAUSDROID_DATA_DIR, "muse-watch.json"), "utf8"),
  });
  assert.ok(!seen.includes(SECRET), "no message text kept");
  assert.ok(!/medicine|Sam a message|Evening walk/.test(seen), "no titles or words kept either");
  assert.ok(!logs.join("\n").includes(SECRET));
});
