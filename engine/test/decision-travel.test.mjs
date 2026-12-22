// Decision Stage D: after the leave alert, a new incident adding 10+ minutes still gets the one extra alert (plain
// code, as before). With the switch on, ChatGPT is asked about smaller or unknown-delay incidents.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { load } from "./_load.mjs";

process.env.MAUSDROID_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "md-dec-travel-"));
const m = await load("test/_travel-decision-entry.ts");

const inc = (id, kind, delayMinutes, description = "Incident") => ({ id, kind, road: "Victoria Rd", description, ...(delayMinutes === undefined ? {} : { delayMinutes }), route: "both" });
const trip = { title: "Dentist", minutes: 24, lateMinutes: 0, minutesToStart: 35 };
const asked = [];
m.setTravelDeciderForTests(async (s) => (asked.push(s), { key: s.incident === "road closed" ? "alert" : "no_alert" }), 500);

test("plain code first: 10+ minutes always alerts, and the model isn't asked", { timeout: 20000 }, async () => {
  m.setFeature("decisions.travel", true);
  m.saveDecisionPrefs({ mode: "advisory" });
  const r = await m.incidentWorthAlert([inc("a", "jam", 4), inc("b", "accident", 15), inc("c", "accident", 12)], trip);
  assert.deepEqual({ id: r.incident.id, by: r.by }, { id: "b", by: "rule" });
  assert.equal(asked.length, 0);
});

test("off by default: smaller incidents don't alert and nothing is asked", { timeout: 20000 }, async () => {
  m.setFeature("decisions.travel", false);
  assert.equal(await m.incidentWorthAlert([inc("d", "road closed", undefined)], trip), null);
  assert.equal(asked.length, 0);
});

test("on: the model can pick a smaller or unknown-delay incident; only incident and trip facts are passed", { timeout: 20000 }, async () => {
  m.setFeature("decisions.travel", true);
  const r = await m.incidentWorthAlert([inc("e", "jam", 3), inc("f", "road closed", undefined, "Closed between A and B")], trip);
  assert.deepEqual({ id: r.incident.id, by: r.by }, { id: "f", by: "model" });
  assert.deepEqual(asked.map((s) => s.incident), ["jam", "road closed"]);
  assert.deepEqual(Object.keys(asked[1]).sort(), ["delay", "description", "incident", "road", "trip"]);
  assert.equal(asked[1].delay, "unknown");
  assert.deepEqual(asked[1].trip, { driveMinutes: 24, minutesUntilStart: 35, lateMinutes: 0 });
  // Nothing that matters: no alert.
  assert.equal(await m.incidentWorthAlert([inc("g", "jam", 2)], trip), null);
});

test("no answer, invalid answers, errors, slow or Disabled: no alert (as before)", { timeout: 20000 }, async () => {
  m.setTravelDeciderForTests(async (s) => {
    if (s.road === "unsure") return { key: "alert", fallback: "invalid-output" };
    throw new Error("crash");
  }, 500);
  assert.equal(await m.incidentWorthAlert([{ ...inc("h", "road closed", undefined), road: "unsure" }, inc("i", "road closed", 5)], trip), null);
  m.setTravelDeciderForTests(() => new Promise((r) => setTimeout(() => r({ key: "alert" }), 2000)), 300);
  const t0 = Date.now();
  assert.equal(await m.incidentWorthAlert([inc("j", "road closed", undefined)], trip), null);
  assert.ok(Date.now() - t0 < 1500, "didn't wait for the slow answer");
  m.setTravelDeciderForTests(async (s) => (asked.push(s), { key: "alert" }), 500);
  m.saveDecisionPrefs({ mode: "disabled" });
  const n = asked.length;
  assert.equal(await m.incidentWorthAlert([inc("k", "road closed", undefined)], trip), null);
  assert.equal(asked.length, n);
});
