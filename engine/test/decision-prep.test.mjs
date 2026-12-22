// Decision Stage D: the Morning Brief marks today's events ChatGPT thinks need preparation.
// Off by default; a label only; no answer, invalid answers, errors or slow = no label.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { load } from "./_load.mjs";

process.env.MAUSDROID_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "md-dec-prep-"));
const m = await load("test/_prep-decision-entry.ts");

const day = [
  { time: "9:00 am", title: "Present budget to the board", calendar: "Work (me)" },
  { time: "12:30 pm", title: "Lunch with Sam", calendar: "Personal (me)" },
  { time: "All day", title: "Bin night", calendar: "Home (me)" },
];
const asked = [];
m.setPrepDeciderForTests(async (e) => (asked.push(e), { key: /Present/.test(e.title) ? "yes" : "no" }), 500);

test("off by default: events unchanged, nothing asked", { timeout: 20000 }, async () => {
  assert.deepEqual(await m.markPrep(day), day);
  assert.equal(asked.length, 0);
});

test("on: events that need preparation are marked; only title, time and calendar are passed", { timeout: 20000 }, async () => {
  m.setFeature("decisions.prep", true);
  m.saveDecisionPrefs({ mode: "advisory" });
  const out = await m.markPrep(day);
  assert.deepEqual(out.map((e) => Boolean(e.prep)), [true, false, false]);
  assert.deepEqual(Object.keys(asked[0]).sort(), ["calendar", "time", "title"]);
  assert.equal(day[0].prep, undefined, "the input isn't changed");
  assert.match(m.MORNING_BRIEF_PROMPT, /prep: true may need preparation/);
});

test("Disabled mode: unchanged", { timeout: 20000 }, async () => {
  m.saveDecisionPrefs({ mode: "disabled" });
  const before = asked.length;
  assert.deepEqual(await m.markPrep(day), day);
  assert.equal(asked.length, before);
  m.saveDecisionPrefs({ mode: "advisory" });
});

test("no answer, invalid answers, errors or too slow: no label", { timeout: 20000 }, async () => {
  m.setPrepDeciderForTests(async (e) => {
    if (/Present/.test(e.title)) return { key: "yes", fallback: "invalid-output" };
    if (/Lunch/.test(e.title)) throw new Error("crash");
    return new Promise((r) => setTimeout(() => r({ key: "yes" }), 2000));
  }, 300);
  const t0 = Date.now();
  const out = await m.markPrep(day);
  assert.ok(Date.now() - t0 < 1500, "didn't wait for the slow answer");
  assert.ok(out.every((e) => !e.prep));
});
