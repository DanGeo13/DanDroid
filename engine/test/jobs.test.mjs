// Jobs view: status mapping, honest "in progress", stale sources, separate attempts,
// Jobs-only holds, and that looking never approves, installs or starts anything.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fakeModel, startEngine, useModel } from "./_engine.mjs";
import { load } from "./_load.mjs";

process.env.MAUSDROID_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "md-jobs-"));
const J = await load("src/jobs.ts");

const T0 = Date.parse("2026-12-01T10:00:00Z");
const iso = (minAgo) => new Date(T0 - minAgo * 60_000).toISOString();
const L = (o = {}) => ({ attempts: [], holds: [], verified: {}, checks: {}, ...o });
const prop = (o = {}) => ({ id: "imp_1", runId: "r", createdAt: iso(600), showFrom: "2026-12-01", title: "A change", problem: "p", change: "c", area: "code", risk: "low", status: "shown", ...o });
const build = (o = {}) => ({ startedAt: iso(20), direct: true, attempt: 1, agent: "claude", ...o });
const one = (input, key = "imp:imp_1") => J.buildJobs({ proposals: [], routines: [], runs: [], ledger: L(), ...input }, T0).find((j) => j.key === key);

test("status mapping: Active labels say exactly what is needed and link to the existing action", () => {
  assert.equal(one({ proposals: [prop({ status: "waiting" })] }).label, "Active · Queued");
  const approve = one({ proposals: [prop({ area: "skill" })] });
  assert.equal(approve.label, "Active · Needs approval");
  assert.equal(approve.needsAction, true);
  const ready = one({ proposals: [prop({ build: build({ prNumber: 7, prUrl: "https://x/pr/7" }), result: "Built and every test passed." })] });
  assert.equal(ready.label, "Active · Ready to install");
  assert.equal(ready.group, "active");
  assert.match(ready.outcome, /Build succeeded/);
  assert.match(ready.outcome, /Not installed yet/);
  // The link goes to the existing approve endpoint, so its checks still apply.
  assert.equal(ready.nextAction.endpoint, "POST /api/improve/imp_1/approve");
  assert.equal(ready.nextAction.approvalCheck, true);
  assert.equal(ready.nextAction.screen, "improve");
  assert.equal(ready.improvementId, "imp_1");
  const asked = one({ proposals: [prop({ status: "building", build: build({ questions: "1. Which colour?\n2. Which screen?" }) })] });
  assert.equal(asked.label, "Active · Needs your answer");
  assert.match(asked.questions, /Which colour/);
  assert.equal(asked.nextAction.endpoint, "POST /api/improve/imp_1/answer");
  assert.equal(one({ proposals: [prop({ status: "applying", area: "other" })] }).nextAction, null);
  assert.match(one({ proposals: [prop({ status: "applying", area: "other" })] }).nothingNeeded, /Nothing needed/);
});

test("installed ≠ verified ≠ completed: a finished build is not an improvement completed", () => {
  const installed = prop({ status: "applied", decidedAt: iso(5), build: build({ prNumber: 7 }), result: "Installed." });
  const a = one({ proposals: [installed] });
  assert.equal(a.label, "Active · Installed — verification pending");
  assert.equal(a.needsAction, true);
  const v = one({ proposals: [installed], ledger: L({ verified: { imp_1: iso(1) } }) });
  assert.equal(v.label, "Finished · Verified");
  assert.equal(one({ proposals: [prop({ status: "applied", area: "skill", decidedAt: iso(5), result: "Skill added." })] }).label, "Finished · Completed");
  assert.equal(one({ proposals: [prop({ status: "failed", decidedAt: iso(5), result: "Tests failed." })] }).label, "Finished · Failed");
  assert.equal(one({ proposals: [prop({ status: "declined", decidedAt: iso(5) })] }).label, "Finished · Cancelled");
});

test("In progress only with current evidence; progress and ETA are never guessed", () => {
  const p = prop({ status: "building", build: build({ progress: "Running every test" }) });
  const fresh = one({ proposals: [p], ledger: L({ checks: { imp_1: { at: iso(1) } } }) });
  assert.equal(fresh.group, "in_progress");
  assert.equal(fresh.label, "In progress");
  assert.equal(fresh.stage, "Running every test");
  assert.equal(fresh.startedAt, p.build.startedAt, "elapsed comes from the real start time");
  assert.equal(fresh.progress, "Progress unavailable");
  assert.equal(fresh.eta, "ETA unavailable");
  assert.equal(JSON.stringify(fresh).includes("percent"), false);
  // Never checked, checked long ago, or the last check failed: not "in progress".
  for (const checks of [{}, { imp_1: { at: iso(60) } }, { imp_1: { at: iso(30), errorAt: iso(2), error: "offline" } }]) {
    const s = one({ proposals: [p], ledger: L({ checks }) });
    assert.notEqual(s.group, "in_progress");
    assert.equal(s.stale, true);
    assert.equal(s.progress, undefined);
    assert.equal(s.eta, undefined);
    assert.match(s.staleNote, /Last known state: building/);
    assert.match(s.staleNote, /may or may not still be running/);
  }
  assert.match(one({ proposals: [p], ledger: L({ checks: { imp_1: { at: iso(30), errorAt: iso(2), error: "offline" } } }) }).staleNote, /last check failed/);
  assert.match(one({ proposals: [p], ledger: L({ checks: { imp_1: { at: iso(60) } } }) }).staleNote, /Last checked/);
});

test("attempts stay separate under their parent; a cancelled attempt stays visible beside its replacement", () => {
  const led = L({
    attempts: [
      { id: "att_a", parentId: "imp_1", number: 1, startedAt: iso(90), endedAt: iso(80), outcome: "cancelled", detail: "Dismissed by you." },
      { id: "att_b", parentId: "imp_1", number: 2, startedAt: iso(30) },
    ],
    checks: { imp_1: { at: iso(1) } },
  });
  const j = one({ proposals: [prop({ status: "building", build: build({ attempt: 2 }) })], ledger: led });
  assert.equal(j.attempts.length, 2);
  assert.deepEqual(j.attempts.map((a) => a.id), ["att_a", "att_b"]);
  assert.equal(j.attempts[0].label, "Cancelled");
  assert.equal(j.attempts[0].status, "cancelled");
  assert.equal(j.attempts[1].label, "Running");
  // An attempt with no recorded end, whose card is no longer building, is not turned into a success or failure.
  const gone = one({ proposals: [prop({ status: "shown" })], ledger: L({ attempts: [{ id: "att_c", parentId: "imp_1", number: 1, startedAt: iso(50) }] }) });
  assert.equal(gone.attempts[0].label, "Ended — outcome not recorded");
  assert.equal(gone.attempts[0].status, "unknown");
});

test("past outcomes are imported only where a record supports them", () => {
  const ok = one({ proposals: [prop({ status: "applied", decidedAt: iso(1), build: build({ prNumber: 3 }) })] });
  assert.deepEqual(ok.attempts.map((a) => [a.label, a.source]), [["Build succeeded", "record"]]);
  assert.equal(one({ proposals: [prop({ status: "failed", build: build(), result: "no" })] }).attempts[0].label, "Failed");
  assert.equal(one({ proposals: [prop({ status: "declined", build: build() })] }).attempts[0].label, "Cancelled");
  // A card shown with a build record but no pull request and no outcome: nothing is inferred.
  assert.equal(one({ proposals: [prop({ status: "shown", build: build() })] }).attempts[0].label, "Outcome not recorded");
  // No build record, no attempts.
  assert.equal(one({ proposals: [prop({ area: "skill" })] }).attempts.length, 0);
});

test("routine runs are separate attempts; a running routine needs a live record; holds are flags only", () => {
  const r = { id: "rt_1", botId: "b", title: "Morning Brief", prompt: "x", schedule: { kind: "daily", time: "07:00" }, enabled: true, createdAt: iso(9999), nextRunAt: iso(-600), timeoutMinutes: 15 };
  const run = (id, status, extra = {}) => ({ id, routineId: "rt_1", botId: "b", key: id, trigger: "schedule", queuedAt: iso(30), attempt: 1, status, ...extra });
  const runs = [run("run_1", "failed", { queuedAt: iso(300), error: "boom" }), run("run_2", "succeeded", { queuedAt: iso(200) }), run("run_3", "running", { startedAt: iso(3), queuedAt: iso(3) })];
  const j = one({ routines: [r], runs }, "routine:rt_1");
  assert.equal(j.group, "in_progress");
  assert.equal(j.attempts.length, 3);
  assert.deepEqual(new Set(j.attempts.map((a) => a.id)).size, 3);
  assert.equal(j.progress, "Progress unavailable");
  // A "running" record far past its time limit is last-known, not still running.
  const old = one({ routines: [r], runs: [run("run_9", "running", { startedAt: iso(120), queuedAt: iso(120) })] }, "routine:rt_1");
  assert.equal(old.group, "active");
  assert.equal(old.stale, true);
  assert.equal(old.attempts[0].label, "Last known: running");
  assert.equal(one({ routines: [{ ...r, enabled: false }], runs: [] }, "routine:rt_1").label, "Active · Switched off");
  assert.match(one({ routines: [r], runs: [] }, "routine:rt_1").label, /Scheduled/);
  // A held manual test run shows on its own as On hold; the routine itself is unchanged and enabled.
  const manual = run("run_m", "succeeded", { trigger: "manual" });
  const hold = { key: "run:run_m", reason: "Paused by Dan — wait for explicit approval to resume testing", at: iso(10) };
  const input = { routines: [r], runs: [manual], ledger: L({ holds: [hold] }) };
  const held = one(input, "run:run_m");
  assert.equal(held.label, "On hold");
  assert.equal(held.group, "on_hold");
  assert.match(held.hold.reason, /Paused by Dan/);
  assert.equal(held.routine.enabled, true);
  assert.equal(one(input, "routine:rt_1").routine.enabled, true);
  assert.equal(one(input, "routine:rt_1").attempts[0].onHold, true);
});

test("Marking the Improvements card complete doesn't overwrite the build attempts", () => {
  const attempts = [{ id: "att_1", parentId: "imp_1", number: 1, startedAt: iso(60), endedAt: iso(40), outcome: "succeeded" }];
  const before = one({ proposals: [prop({ status: "shown", build: build({ prNumber: 1 }) })], ledger: L({ attempts }) });
  const after = one({ proposals: [prop({ status: "applied", decidedAt: iso(1), build: build({ prNumber: 1 }) })], ledger: L({ attempts }) });
  assert.deepEqual(after.attempts, before.attempts);
  assert.equal(after.attempts[0].label, "Build succeeded");
});

test("the engine: Jobs only reads; holds are flags; clearing starts nothing; approval checks stay", async () => {
  const m = await fakeModel(() => ({ text: "done" }));
  const e = await startEngine();
  try {
    await useModel(e, m.url);
    const bot = (await e.call("/api/state")).data.bots[0];
    const mk = async (title) => (await e.call("/api/routines", "POST", { botId: bot.id, title, prompt: "do it", schedule: { kind: "daily", time: "07:30" } })).data;
    const brief = await mk("Morning Brief");
    const audio = await mk("Weekly Audio Overview");
    const other = await mk("Something else");
    for (const r of [brief, audio, other]) await e.call(`/api/routines/${r.id}/run`, "POST");
    // Messages that reach a busy bot are combined into one AI request, so the number of requests varies with timing:
    // wait for what matters, every routine finishing with a result (slow machines get time).
    await e.until(async () => (await e.call("/api/routines")).data.filter((r) => [brief.id, audio.id, other.id].includes(r.id)).every((r) => r.lastResult), "results", 45000);

    const first = (await e.call("/api/jobs")).data;
    const held = first.jobs.filter((j) => j.group === "on_hold");
    assert.equal(held.length, 2, "only the manual Morning Brief and Weekly Audio Overview tests");
    for (const j of held) assert.equal(j.hold.reason, "Paused by Dan — wait for explicit approval to resume testing");
    assert.deepEqual(held.map((j) => j.name).sort(), ["Morning Brief — manual test", "Weekly Audio Overview — manual test"]);
    // Their routines stay enabled and unchanged.
    const routinesBefore = JSON.stringify((await e.call("/api/routines")).data);
    assert.equal((await e.call("/api/routines")).data.filter((r) => r.enabled).length >= 3, true);
    // Asking again doesn't re-seed or change anything.
    assert.equal((await e.call("/api/jobs")).data.jobs.filter((j) => j.group === "on_hold").length, 2);

    // Clearing a hold removes the flag only: no new run, routines identical.
    const seenBefore = m.seen.length;
    const key = encodeURIComponent(held[0].key);
    assert.equal((await e.call(`/api/jobs/${key}/hold`, "DELETE")).status, 200);
    assert.equal((await e.call(`/api/jobs/${key}/hold`, "DELETE")).status, 400, "already clear");
    await new Promise((r) => setTimeout(r, 800));
    assert.equal(m.seen.length, seenBefore, "no model call = no run started");
    assert.equal(JSON.stringify((await e.call("/api/routines")).data), routinesBefore);
    assert.equal((await e.call("/api/jobs")).data.jobs.filter((j) => j.group === "on_hold").length, 1);

    // A hold can be set again (a flag in Jobs only), but only on something that exists.
    assert.equal((await e.call(`/api/jobs/${key}/hold`, "PUT", { reason: "Waiting for Dan" })).status, 200);
    assert.equal((await e.call(`/api/jobs/${encodeURIComponent("imp:nope")}/hold`, "PUT", { reason: "x" })).status, 400);
    assert.equal(JSON.stringify((await e.call("/api/routines")).data), routinesBefore);

    // Monitoring doesn't decide anything: a card stays as it was, and approval checks still run.
    const rec = (await e.call("/api/improve/build", "POST", { title: "x", spec: "password: hunter2 token sk-aaaaaaaaaaaaaaaaaaaaaaaa" })).status;
    assert.notEqual(rec, 200, "the existing credential check still guards builds");
    assert.equal((await e.call("/api/improve/imp_missing/approve", "POST")).status >= 400, true, "approve still checks the card");
    assert.equal((await e.call("/api/jobs/imp_missing/verified", "POST")).status, 400, "verifying needs an installed change");
    const ov = (await e.call("/api/improve")).data;
    assert.equal(ov.shown.length + ov.building.length, 0);
  } finally {
    await e.stop();
    m.close();
  }
});
