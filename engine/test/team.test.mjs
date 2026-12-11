import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { load } from "./_load.mjs";

process.env.MAUSDROID_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "md-team-"));
const roles = await load("src/intelligence/roles.ts");
const tasks = await load("src/intelligence/tasks.ts");

test("expert roles: narrow duties, their own instructions, limits, and the dispatcher is plain code", () => {
  const { ROLES } = roles;
  assert.deepEqual(Object.keys(ROLES), ["dispatcher", "planner", "executor", "inspector", "synthesiser"]);
  assert.equal(ROLES.dispatcher.family, undefined, "classification is plain code, not a model");
  assert.deepEqual(["planner", "executor", "inspector", "synthesiser"].map((r) => ROLES[r].family), ["phi", "qwen", "granite", "gemma"]);
  for (const r of ["planner", "executor", "inspector", "synthesiser"]) {
    assert.match(ROLES[r].prompt, /^Role: \w+\./);
    assert.ok(ROLES[r].contextChars > 0 && ROLES[r].maxTokens > 0 && ROLES[r].done);
  }
  assert.equal(ROLES.executor.tools, "read");
  assert.equal(ROLES.inspector.tools, "none", "the inspector works only from what it's given");
  assert.match(ROLES.inspector.prompt, /Do not accept a claim because the draft says it is correct/);
  assert.match(ROLES.synthesiser.prompt, /Add no new facts/);
});

test("plain code checks the planner's and inspector's answers; unreadable never counts as a pass", () => {
  const plan = roles.readPlan('Sure! ```json\n{"steps":[{"id":"a","do":"Find bills","doneWhen":"Listed"},{"do":"Compare","after":["a","zz"]},{"do":""}],"assumptions":["Pay is weekly"]}\n```');
  assert.equal(plan.steps.length, 2);
  assert.deepEqual(plan.steps[1].after, ["a"], "unknown dependencies are dropped");
  assert.equal(plan.steps[1].id, "s2");
  assert.deepEqual(plan.assumptions, ["Pay is weekly"]);
  assert.equal(roles.readPlan("I think you should first..."), undefined);
  assert.equal(roles.readPlan('{"steps":[]}'), undefined);

  assert.equal(roles.readVerdict('{"verdict":"pass","problems":[]}').verdict, "pass");
  assert.equal(roles.readVerdict('{"verdict":"pass","problems":["Date is wrong"]}').verdict, "fail", "a pass that lists problems isn't a pass");
  const unreadable = roles.readVerdict("Looks good to me!");
  assert.equal(unreadable.verdict, "fail");
  assert.match(unreadable.problems[0], /couldn't be read/);
  assert.deepEqual(roles.firstJson('x {"a":"} {","b":{"c":1}} y'), { a: "} {", b: { c: 1 } });
});

test("a role moves to another model only on clearly better measured results", () => {
  const all = ["qwen", "phi", "granite", "gemma", "lfm"];
  assert.deepEqual(roles.roleFamily("inspector", all), { family: "granite", why: "default for this role" });
  assert.equal(roles.roleFamily("inspector", ["qwen", "phi"]).why, "standing in for the usual model");
  for (let i = 0; i < 8; i++) roles.recordRole("inspector", "phi", { ok: true, firstTry: true, ms: 100 });
  assert.equal(roles.roleFamily("inspector", all).family, "granite", "not enough runs for the default yet, so no switch");
  for (let i = 0; i < 8; i++) roles.recordRole("inspector", "granite", { ok: i < 5, ms: 100, failedCheck: i >= 5 });
  const moved = roles.roleFamily("inspector", all);
  assert.equal(moved.family, "phi");
  assert.match(moved.why, /measured results \(100% accepted\)/);
  for (let i = 0; i < 8; i++) roles.recordRole("planner", "qwen", { ok: true, ms: 1 });
  for (let i = 0; i < 8; i++) roles.recordRole("planner", "phi", { ok: i < 7, ms: 1 });
  assert.equal(roles.roleFamily("planner", all).family, "phi", "a small difference doesn't move a role");
  const stats = roles.roleStats();
  assert.equal(stats["inspector:granite"].failedChecks, 3);
  assert.equal(roles.roleOverview().find((r) => r.role === "inspector").records.phi.runs, 8);
});

test("team tasks: a saved dependency graph that survives a restart and can be paused, resumed or cancelled", () => {
  const t = tasks.createTask({ botId: "b1", objective: "Plan a trip", pattern: "parallel", nodes: [
    { id: "a", role: "executor", title: "A", after: [], maxAttempts: 1 },
    { id: "b", role: "executor", title: "B", after: [], maxAttempts: 2 },
    { id: "check", role: "inspector", title: "Check", after: ["a", "b"], maxAttempts: 1 },
  ] });
  assert.deepEqual(tasks.readyNodes(t).map((n) => n.id), ["a", "b"], "independent steps are ready together");
  tasks.startNode(t.id, "a", { family: "qwen", device: "This phone" });
  tasks.finishNode(t.id, "a", { ok: true, output: "first" });
  tasks.startNode(t.id, "b", { family: "granite", device: "This phone" });
  assert.deepEqual(tasks.readyNodes(tasks.getTeamTask(t.id)).map((n) => n.id), [], "the check waits for both");

  // DanDroid restarts while b is running: b goes back to waiting (one try left), a stays done.
  tasks.settleInterruptedTasks();
  let saved = tasks.getTeamTask(t.id);
  assert.equal(saved.status, "interrupted");
  assert.equal(saved.nodes.find((n) => n.id === "a").status, "done");
  assert.equal(saved.nodes.find((n) => n.id === "b").status, "waiting");
  assert.match(saved.history.at(-1), /restarted/);
  tasks.reopenTask(t.id);
  tasks.startNode(t.id, "b", { device: "This phone" });
  tasks.finishNode(t.id, "b", { ok: false, note: "bad", retry: true });
  assert.equal(tasks.getTeamTask(t.id).nodes.find((n) => n.id === "b").status, "failed", "two tries used, so no more retries");
  tasks.retryNode(t.id, "b");
  assert.equal(tasks.getTeamTask(t.id).nodes.find((n) => n.id === "b").status, "waiting");

  tasks.addNode(t.id, { id: "a", role: "executor", title: "A again", after: [], maxAttempts: 1 });
  tasks.addNode(t.id, { id: "fix1", role: "executor", title: "Fix", after: ["check"], maxAttempts: 1 });
  tasks.addNode(t.id, { id: "fix1", role: "executor", title: "Fix", after: ["check"], maxAttempts: 1 });
  const nodes = tasks.getTeamTask(t.id).nodes;
  assert.equal(nodes.filter((n) => n.id === "fix1").length, 1, "resuming never duplicates a step");
  assert.equal(nodes.find((n) => n.id === "a").status, "done", "a finished step stays finished");
  tasks.noteTask(t.id, { verified: ["Bills: none due"], hypotheses: ["Leave Friday"], correction: true });
  assert.throws(() => tasks.controlTeamTask(t.id, "resume") && tasks.controlTeamTask(t.id, "resume") && tasks.controlTeamTask(t.id, "pause") && tasks.controlTeamTask(t.id, "pause"), /Only a running task/);
  tasks.controlTeamTask(t.id, "cancel");
  tasks.endTeamTask(t.id, "done", "late");
  saved = tasks.getTeamTask(t.id);
  assert.equal(saved.status, "cancelled", "a cancel wins over a late finish");
  assert.deepEqual(saved.verified, ["Bills: none due"]);
  assert.deepEqual(saved.hypotheses, ["Leave Friday"]);
  assert.equal(saved.corrections, 1);
  assert.ok(saved.nodes.every((n) => n.status !== "waiting"), "nothing left waiting after a cancel");
  assert.throws(() => tasks.controlTeamTask(t.id, "pause"), /already finished/);
  assert.equal(tasks.listTeamTasks()[0].id, t.id);
});
