import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { load } from "./_load.mjs";

process.env.MAUSDROID_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "md-goals-"));
const g = await load("test/_goals-entry.ts");

test("DanDroid's own goals are set up from the start and each is checked against what it records", () => {
  const fresh = g.goalReport();
  assert.deepEqual(fresh.goals.map((x) => x.id), ["secrets", "approval", "paid-ai", "errors", "on-time", "code-for-repeats", "on-device-work", "tested-team", "supervised"]);
  for (const goal of fresh.goals) assert.ok(goal.title && goal.why && goal.detail, goal.id);
  assert.equal(fresh.goals.find((x) => x.id === "secrets").state, "rule");
  assert.equal(fresh.goals.find((x) => x.id === "errors").state, "ok");
  // No benchmark yet: the team jobs still use the default models.
  assert.equal(fresh.goals.find((x) => x.id === "tested-team").state, "attention");

  // A routine that fails and missed a run, and one that repeats without code.
  const daily = { kind: "daily", time: "07:00" };
  const brief = g.createRoutine({ botId: "b1", title: "Morning brief", prompt: "Brief me", schedule: daily });
  const bills = g.createRoutine({ botId: "b1", title: "Bill check", prompt: "Check bills", schedule: daily });
  const at = (h) => new Date(Date.now() - h * 3600_000).toISOString();
  for (let i = 0; i < 3; i++) g.addRun({ routineId: bills.id, botId: "b1", key: `k${i}`, trigger: "schedule", status: "succeeded", attempt: 1, finishedAt: at(30 - i) });
  g.addRun({ routineId: brief.id, botId: "b1", key: "a", trigger: "schedule", status: "succeeded", attempt: 1, finishedAt: at(5) });
  g.addRun({ routineId: brief.id, botId: "b1", key: "b", trigger: "schedule", status: "failed", attempt: 1, error: "Calendar lookup timed out", finishedAt: at(2) });
  g.addRun({ routineId: brief.id, botId: "b1", key: "m", trigger: "schedule", status: "missed", attempt: 1, scheduledFor: at(26), finishedAt: at(26) });
  const report = g.goalReport();
  const byId = Object.fromEntries(report.goals.map((x) => [x.id, x]));
  assert.equal(byId.errors.state, "attention");
  assert.deepEqual(byId.errors.items, ["Morning brief: Calendar lookup timed out"]);
  assert.equal(byId["on-time"].state, "attention");
  assert.match(byId["on-time"].items[0], /^Morning brief: missed \d{4}-\d{2}-\d{2} \d{2}:\d{2}$/);
  assert.equal(byId["code-for-repeats"].state, "attention");
  assert.deepEqual(byId["code-for-repeats"].items, ["Bill check (3 runs)"]);
  assert.ok(report.attention >= 4);

  // It works again on its next run: the error goal is back on track.
  g.addRun({ routineId: brief.id, botId: "b1", key: "c", trigger: "retry", status: "succeeded", attempt: 2, finishedAt: at(1) });
  assert.equal(g.goalReport().goals.find((x) => x.id === "errors").state, "ok");
});
