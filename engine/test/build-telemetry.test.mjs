// Read-only GitHub build progress in the Jobs view: stage, steps, timing, ETA, failures. Mocked GitHub replies only.
import { test } from "node:test";
import assert from "node:assert/strict";
import { load } from "./_load.mjs";

const bt = await load("src/build-telemetry.ts");
const REPO = "me/app";
const T0 = Date.parse("2026-01-01T10:00:00Z");
const at = (sec) => new Date(T0 + sec * 1000).toISOString();
const NAMES = ["Set up job", "Check inputs and secret", "Claude Code makes the change", "Build and test", "Post Checkout", "Complete job"];

/** A job whose steps started at the given seconds (after job start at 60 s), done through `doneCount` steps. */
function job({ id = 1, started = 60, ended, steps, conclusion = null, name = "build" }) {
  return { id, name, started_at: started == null ? null : at(started), completed_at: ended == null ? null : at(ended), conclusion, steps };
}
const step = (name, s, e, conclusion = "success") => ({ name, status: e == null ? (s == null ? "queued" : "in_progress") : "completed", conclusion: e == null ? null : conclusion, started_at: s == null ? null : at(s), completed_at: e == null ? null : at(e) });
/** A finished successful run: step starts at 60 + offsets, ending at 60 + total. */
function doneJob(id, offs) {
  const [a, b, c] = offs; // starts of the three real steps; ends at c+total
  return job({ id, started: 60, ended: 60 + c + 100 + id, conclusion: "success", steps: [step("Set up job", 60, 61), step("Check inputs and secret", 60 + a, 60 + b), step("Claude Code makes the change", 60 + b, 60 + c), step("Build and test", 60 + c, 60 + c + 100 + id), step("Post Checkout", 60 + c + 100 + id, 60 + c + 101 + id), step("Complete job", 60 + c + 101 + id, 60 + c + 102 + id)] });
}
const run = (id, over = {}) => ({ id, display_title: `Improve imp_${id}`, html_url: `https://github.example/run/${id}`, status: "in_progress", conclusion: null, created_at: at(0), ...over });

/** A fake GitHub: runs list, jobs per run, annotations per job. */
function fake({ runs, jobs = {}, annotations = {}, listStatus = 200 }) {
  const calls = [];
  const get = async (p) => {
    calls.push(p);
    if (/\/workflows\/improver\.yml\/runs/.test(p)) return { status: listStatus, json: listStatus === 200 ? { workflow_runs: runs } : { message: "Resource not accessible by personal access token" } };
    const j = p.match(/\/actions\/runs\/(\d+)\/jobs$/);
    if (j) return { status: 200, json: { jobs: jobs[j[1]] ?? [] } };
    const a = p.match(/\/check-runs\/(\d+)\/annotations$/);
    if (a) return annotations[a[1]] ? { status: 200, json: annotations[a[1]] } : { status: 403, json: {} };
    return { status: 404, json: {} };
  };
  return { get, calls };
}
const NOW = T0 + 300_000; // 300 s after the run was created

const running = () => ({ id: 7, ...job({ id: 70, started: 60, steps: [step("Set up job", 60, 61), step("Check inputs and secret", 61, 70), step("Claude Code makes the change", 70, null), step("Build and test", null, null), step("Post Checkout", null, null), step("Complete job", null, null)] }) });
const history = (n) => Array.from({ length: n }, (_, i) => i + 10);

test("a running build shows the stage, X of Y steps, step progress, elapsed from job start and queue time apart", async () => {
  const f = fake({ runs: [run(7)], jobs: { 7: [running()] } });
  const t = await bt.collectTelemetry("imp_7", 1, f.get, NOW, REPO);
  assert.equal(t.state, "ok");
  assert.equal(t.runState, "Building");
  assert.equal(t.stage, "Claude Code makes the change");
  assert.equal(t.steps.text, "1 of 3 applicable tracked steps finished"); // set up/complete/post steps are not counted
  assert.equal(t.steps.percent, 33);
  assert.equal(t.steps.label, "step progress (of tracked steps)");
  assert.equal(t.queueText, "Queue time: 1 min"); // run created → job start
  assert.equal(t.elapsedText, "Elapsed time: 4 min"); // job start → now
});

test("with no job start, only queue time is shown and elapsed time is unavailable", async () => {
  const f = fake({ runs: [run(7, { status: "queued" })], jobs: { 7: [job({ started: null, steps: [] })] } });
  const t = await bt.collectTelemetry("imp_7", 1, f.get, NOW, REPO);
  assert.equal(t.runState, "Queued");
  assert.equal(t.queueText, "Queue time: 5 min");
  assert.equal(t.elapsedText, "Elapsed time unavailable");
  assert.match(t.progressUnavailable, /^Progress unavailable: no steps returned/);
});

test("skipped steps are not counted; the last finished step is the stage when none is running", async () => {
  const j = job({ steps: [step("Set up job", 60, 61), step("Check inputs and secret", 61, 70), { ...step("Questions for the person?", null, 71, "skipped"), conclusion: "skipped" }, step("Build and test", null, null)] });
  const t = await bt.collectTelemetry("imp_7", 1, fake({ runs: [run(7)], jobs: { 7: [j] } }).get, NOW, REPO);
  assert.equal(t.steps.text, "1 of 2 applicable tracked steps finished");
  assert.equal(t.stage, "Check inputs and secret");
});

test("a run with no readable steps says why: progress unavailable", async () => {
  const t = await bt.collectTelemetry("imp_7", 1, fake({ runs: [run(7)], jobs: { 7: [job({ steps: [] })] } }).get, NOW, REPO);
  assert.equal(t.steps, undefined);
  assert.match(t.progressUnavailable, /^Progress unavailable: no steps returned/);
});

test("fewer than three comparable runs: ETA unavailable with N of 3 and the missing stages named", async () => {
  const runs = [run(7), ...history(2).map((i) => run(i, { status: "completed", conclusion: "success" }))];
  const jobs = { 7: [running()], 10: [doneJob(10, [1, 10, 20])], 11: [doneJob(11, [1, 10, 20])] };
  const t = await bt.collectTelemetry("imp_7", 1, fake({ runs, jobs }).get, NOW, REPO);
  assert.match(t.eta.text, /^ETA unavailable: 2 of 3 comparable runs/);
  assert.match(t.eta.text, /Claude Code makes the change/);
  assert.equal(t.eta.lowSeconds, undefined);
});

test("runs that failed, or never reached the stage, are not comparable", async () => {
  const runs = [run(7), run(10, { status: "completed", conclusion: "success" }), run(11, { status: "completed", conclusion: "failure" }), run(12, { status: "completed", conclusion: "success" }), run(13, { status: "completed", conclusion: "success" })];
  const noStage = job({ id: 12, ended: 200, conclusion: "success", steps: [step("Set up job", 60, 61), step("Build and test", 61, 200)] });
  const jobs = { 7: [running()], 10: [doneJob(10, [1, 10, 20])], 11: [doneJob(11, [1, 10, 20])], 12: [noStage], 13: [{ ...doneJob(13, [1, 10, 20]), name: "other" }] };
  const t = await bt.collectTelemetry("imp_7", 1, fake({ runs, jobs }).get, NOW, REPO);
  assert.match(t.eta.text, /^ETA unavailable: 1 of 3 comparable runs/);
});

test("three or more comparable runs: an ETA range (25th to 75th percentile) with its basis; never negative", async () => {
  const runs = [run(7), ...history(4).map((i) => run(i, { status: "completed", conclusion: "success" }))];
  const jobs = { 7: [running()] };
  for (const i of history(4)) jobs[i] = [doneJob(i, [1, 10, 20])]; // remaining from "Claude Code makes the change": 100+i+10 → 120..123 s
  const t = await bt.collectTelemetry("imp_7", 1, fake({ runs, jobs }).get, NOW, REPO);
  // the stage began at T0+70 s and now is T0+300 s → 230 s in; the 120–123 s that earlier runs needed are already past
  assert.equal(t.eta.pastEstimate, true);
  // at T0+100 s the stage is 30 s old, so about 90–93 s are left
  const t2 = await bt.collectTelemetry("imp_7", 1, fake({ runs, jobs }).get, T0 + 100_000, REPO);
  assert.equal(t2.eta.comparable, 4);
  assert.ok(t2.eta.lowSeconds > 89 && t2.eta.lowSeconds <= t2.eta.highSeconds && t2.eta.highSeconds < 94);
  assert.match(t2.eta.text, /left/);
  assert.equal(t2.eta.basis, "Based on 4 comparable successful runs of improver.yml at the same stage.");
});

test("a run past its estimate shows elapsed time and the last confirmed state, and the estimate is not extended", async () => {
  const runs = [run(7), ...history(3).map((i) => run(i, { status: "completed", conclusion: "success" }))];
  const jobs = { 7: [running()] };
  for (const i of history(3)) jobs[i] = [doneJob(i, [1, 10, 20])];
  const t = await bt.collectTelemetry("imp_7", 1, fake({ runs, jobs }).get, T0 + 3_600_000, REPO);
  assert.equal(t.eta.pastEstimate, true);
  assert.equal(t.eta.lowSeconds, undefined);
  assert.equal(t.eta.highSeconds, undefined);
  assert.match(t.eta.text, /Elapsed time: 59 min/);
  assert.match(t.eta.text, /Last confirmed state: Claude Code makes the change/);
});

test("zero or two runs with the build's name: Run not matched, no guess", async () => {
  const none = await bt.collectTelemetry("imp_7", 1, fake({ runs: [run(8)] }).get, NOW, REPO);
  assert.equal(none.state, "unmatched");
  assert.match(none.message, /^Run not matched: no run is named "Improve imp_7"/);
  assert.equal(none.steps, undefined);
  const two = await bt.collectTelemetry("imp_7", 2, fake({ runs: [run(7), run(70, { display_title: "Improve imp_7" })] }).get, NOW, REPO);
  assert.equal(two.state, "unmatched");
  assert.match(two.message, /^Run not matched: 2 runs are named/);
  assert.equal(two.attempt, 2);
  assert.equal(two.buildId, "imp_7");
  // "imp_70" must not match "imp_7"
  const near = await bt.collectTelemetry("imp_7", 1, fake({ runs: [run(70, { display_title: "Improve imp_70" })] }).get, NOW, REPO);
  assert.equal(near.state, "unmatched");
});

test("a failed run shows the failed step and the first error line, with secrets removed", async () => {
  const failedJob = job({ id: 90, ended: 400, conclusion: "failure", steps: [step("Set up job", 60, 61), step("Build and test", 61, 400, "failure"), step("Complete job", 400, 401)] });
  const runs = [run(7, { status: "completed", conclusion: "failure" })];
  const ann = { 90: [{ annotation_level: "notice", message: "ignore me" }, { annotation_level: "failure", message: "Error: login failed with ghp_abcdefghijklmnopqrstuvwxyz0123 and api_key=SUPERSECRETVALUE\nsecond line" }] };
  const t = await bt.collectTelemetry("imp_7", 1, fake({ runs, jobs: { 7: [failedJob] }, annotations: ann }).get, NOW, REPO, ["SUPERSECRETVALUE"]);
  assert.equal(t.runState, "Build failed");
  assert.equal(t.failure.step, "Build and test");
  assert.match(t.failure.text, /^Failed step: Build and test\. First error: Error: login failed with \[removed\] and api_key=\[removed\]$/);
  assert.doesNotMatch(JSON.stringify(t), /ghp_|SUPERSECRET|second line/);
  // log can't be read
  const noLog = await bt.collectTelemetry("imp_7", 1, fake({ runs, jobs: { 7: [failedJob] } }).get, NOW, REPO);
  assert.equal(noLog.failure.text, "Failed step: Build and test (log needs sign-in)");
});

test("a token that can't read Actions: Steps unavailable, and nothing but reads is attempted", async () => {
  const f = fake({ runs: [], listStatus: 403 });
  const t = await bt.collectTelemetry("imp_7", 1, f.get, NOW, REPO);
  assert.equal(t.state, "unavailable");
  assert.equal(t.message, "Steps unavailable: the saved GitHub token can't read Actions");
  assert.equal(t.progressUnavailable, t.message);
  assert.equal(f.calls.length, 1);
  assert.ok(f.calls.every((c) => !/dispatches|merge|rerun|approve|cancel/.test(c)));
});

test("GitHub success alone is only 'Build succeeded', never Installed or Ready to install", async () => {
  const ok = job({ id: 91, ended: 500, conclusion: "success", steps: [step("Set up job", 60, 61), step("Build and test", 61, 500), step("Complete job", 500, 501)] });
  const t = await bt.collectTelemetry("imp_7", 1, fake({ runs: [run(7, { status: "completed", conclusion: "success" })], jobs: { 7: [ok] } }).get, NOW, REPO);
  assert.equal(t.runState, "Build succeeded");
  assert.equal(t.steps.percent, 100);
  assert.equal(t.elapsedText, "Build time: 7 min 20 s");
  assert.doesNotMatch(JSON.stringify(t), /Installed|Ready to install/i);
});

test("redaction and percentiles", () => {
  assert.equal(bt.redactSecrets("Bearer abcdefghijkl1234 and https://user:pw123@host/x"), "Bearer [removed] and https://[removed]@host/x");
  assert.equal(bt.redactSecrets("mytoken123abc here", ["mytoken123abc"]), "[removed] here");
  assert.equal(bt.percentile([1, 2, 3, 4, 5], 0.25), 2);
  assert.equal(bt.percentile([1, 2, 3, 4, 5], 0.75), 4);
});
