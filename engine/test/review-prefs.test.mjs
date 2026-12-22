import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { load } from "./_load.mjs";
import { startEngine } from "./_engine.mjs";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "md-review-"));
process.env.MAUSDROID_DATA_DIR = dir;
const file = path.join(dir, "settings.json");
const legacy = { external: "blocked", workflowReviewer: "claude", enabled: true };
const expected = { external: "blocked", workflowReviewer: "chatgpt" };
const m = await load("test/_supervision-entry.ts");
const seed = () => {
  m.updateSettings((s) => { s.experts = legacy; });
  m.flushAll();
};

test("saved choices carry over and clearing the reviewer keeps the external setting", async () => {
  assert.deepEqual(m.reviewPrefs(), { external: "explicit" });
  seed();
  assert.deepEqual(m.reviewPrefs(), expected);
  assert.deepEqual(m.saveReviewPrefs({ workflowReviewer: null }), { external: "blocked" });
  m.flushAll();
  assert.deepEqual(JSON.parse(fs.readFileSync(file)).experts, { enabled: true, external: "blocked" });
});

test("manual reviews stay supervised after saving review preferences", () => {
  m.updateSettings((s) => { s.experts = { enabled: true }; });
  assert.deepEqual(m.saveReviewPrefs({ external: "blocked" }), { external: "blocked" });
  m.flushAll();
  assert.equal(JSON.parse(fs.readFileSync(file)).experts.enabled, true);
  const { record } = m.saveVersion({
    id: "manual-review", name: "Manual review",
    trigger: { type: "manual", match: {} },
    steps: [{ id: "check", tool: "buildChecklist", inputs: { template: "trip" } }],
    permissions: { makeList: true },
  });
  assert.ok(m.supervisionOf(record));
});

test("review preferences round trip through the API", async (t) => {
  seed();
  const e = await startEngine({ dir });
  t.after(() => e.stop());
  const url = "/api/review-prefs";
  assert.deepEqual((await e.call(url)).data, expected);
  const changed = { ...expected, external: "explicit" };
  assert.deepEqual((await e.call(url, "PUT", { external: "explicit" })).data, changed);
  assert.deepEqual((await e.call(url)).data, changed);
});
