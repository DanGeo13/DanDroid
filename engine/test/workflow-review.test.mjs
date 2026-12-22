import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { load } from "./_load.mjs";

const { checkWorkflowEffect, predictWorkflowStep } = await load("src/workflow/prediction.ts");
test("predictions keep forecasts separate and require verified calendar outcomes", () => {
  const prediction = predictWorkflowStep("addCalendarEvent", true);
  assert.equal(prediction.kind, "prediction");
  assert.equal(prediction.currentState[0].verification, "verified");
  assert.equal(prediction.currentState[0].data.approved, true);
  assert.match(prediction.recovery, /before retrying/);
  assert.equal(checkWorkflowEffect("addCalendarEvent", { added: true, verified: false }), "unconfirmed");
  assert.equal(checkWorkflowEffect("addCalendarEvent", { added: true, verified: true }), "matched");
  assert.equal(checkWorkflowEffect("addCalendarEvent", { added: false }), "mismatch");
});

test("five distinct reviewed runs unlock one workflow version, and repair restarts supervision", { timeout: 10000 }, async () => {
  const data = fs.mkdtempSync(path.join(os.tmpdir(), "md-wf-supervision-"));
  process.env.MAUSDROID_DATA_DIR = data;
  const m = await load("test/_supervision-entry.ts");
  m.ensureDefaultBots();
  const workflow = {
    id: "supervised-checklist", name: "Supervised checklist",
    trigger: { type: "manual", match: {} },
    steps: [{ id: "check", tool: "buildChecklist", inputs: { template: "trip" } }],
    permissions: { makeList: true },
  };
  const old = m.saveVersion({ ...workflow, id: "legacy-checklist" }).record;
  assert.equal(m.supervisionOf(old), undefined);
  m.updateSettings((s) => { s.experts = { workflowReviewer: "chatgpt" }; });
  const { record } = m.saveVersion(workflow);
  const id = record.id;
  assert.equal((await m.startRun("legacy-checklist", { scheduledFor: "2026-12-09T06:00:00" })).status, "done");
  const pending = await m.startRun(id, { scheduledFor: "2026-12-09T06:00:00" });
  assert.equal(pending.status, "waiting");
  const approval = m.pendingItems().find((x) => x.runId === pending.id);
  assert.equal(approval.tool, "supervision");
  await assert.rejects(m.startRun(id, { manual: true }), /already in progress/);
  assert.equal(m.resolveItem(approval.id, "approved"), true);
  for (let j = 0; j < 20 && m.getRun(pending.id)?.status !== "done"; j++) await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(m.getRun(pending.id)?.status, "done");
  const credit = (runId) => m.recordReview(id, record.activeVersion, { runId, provider: "chatgpt", at: new Date().toISOString() });
  credit(pending.id);
  credit(pending.id);
  assert.equal(m.reviewStatus(id).completed, 1);
  for (let j = 0; j < 4; j++) {
    const run = await m.startRun(id, { manual: true });
    assert.equal(run.status, "done");
    assert.equal(run.supervised, true);
    credit(run.id);
  }
  assert.equal(m.reviewStatus(id).completed, 5);
  const allowed = await m.startRun(id, { scheduledFor: "2026-12-10T06:00:00" });
  assert.equal(allowed.status, "done");
  assert.equal(allowed.supervised, undefined);

  m.reportFailure(id);
  await assert.rejects(m.startRun(id), /suspended/);
  m.updateSettings((s) => { s.experts = {}; });
  m.saveVersion(workflow);
  assert.deepEqual(m.reviewStatus(id), { completed: 0, suspended: false, reviewRun: undefined });
  assert.equal((await m.startRun(id)).status, "waiting");
});
