import assert from "node:assert/strict";
import http from "node:http";
import { test } from "node:test";
import { startEngine } from "./_engine.mjs";
import { load } from "./_load.mjs";

// Three specialists of different sizes. The wizard tests the smallest first.
const models = [
  { id: "a".repeat(64), name: "granite.gguf", size: 2.0 * 2 ** 30, metadata: { "general.architecture": "granitehybrid", "general.name": "Granite 4.1 3B" } },
  { id: "b".repeat(64), name: "qwen.gguf", size: 1.0 * 2 ** 30, metadata: { "general.architecture": "qwen35", "general.name": "Qwen3.5 4B" } },
  { id: "c".repeat(64), name: "phi.gguf", size: 3.0 * 2 ** 30, metadata: { "general.architecture": "phi3", "general.name": "Phi-4 Mini Reasoning" } },
];

test("the setup wizard pauses the other on-phone AIs, tests each model in turn, reports progress, alerts on slow or failed steps, and continues when one passes", { timeout: 60000 }, async (t) => {
  const calls = [];
  let resident = null;
  let mainModel = "ready"; // the ordinary on-phone AI is running when the wizard starts
  let decision = "ready";
  let wrongAnswer = new Set(); // models that give the wrong answer to the text check
  let stuck = new Set(); // models that never finish loading
  let overlapping = false;
  const wordsNotTools = new Set([models[1].id]); // Qwen answers the tool check in words
  let shortOfMemory = new Set([models[1].id]); // the first load of Qwen finds the memory not yet freed
  const starts = [];
  const runner = http.createServer(async (req, res) => {
    let data = "";
    for await (const chunk of req) data += chunk;
    const body = JSON.parse(data);
    const user = body.messages.at(-1)?.content;
    const asksTool = typeof user === "string" && user.startsWith("Call calendar_lookup");
    const tool = asksTool && !wordsNotTools.has(body.model) ? { name: "calendar_lookup", arguments: '{"date":"2026-12-09"}' } : undefined;
    // Qwen thinks out loud first, like a reasoning model; the answer is its last line.
    const content = wrongAnswer.has(body.model) ? "Hello there" : asksTool ? "I would look up the calendar." : body.model === models[1].id ? "<think>The person wants one word.</think>\nSure.\nREADY"
      : body.model === models[2].id ? "\\boxed{READY}" : "READY"; // Phi boxes its answer, maths style
    res.writeHead(200, { "content-type": "text/event-stream" });
    const choice = tool ? { delta: { tool_calls: [{ index: 0, id: "t1", function: tool }] }, finish_reason: "tool_calls" } : { delta: { content }, finish_reason: "stop" };
    res.end(`data: ${JSON.stringify({ choices: [choice] })}\n\ndata: [DONE]\n\n`);
  });
  let port;
  for (port = 8800; port <= 8820; port++) {
    const opened = await new Promise((resolve) => {
      runner.once("error", () => resolve(false));
      runner.listen(port, "127.0.0.1", () => resolve(true));
    });
    if (opened) break;
  }
  assert.ok(port <= 8820);
  t.after(() => { runner.closeAllConnections(); runner.close(); });
  const bridge = http.createServer(async (req, res) => {
    let data = "";
    for await (const chunk of req) data += chunk;
    const body = data ? JSON.parse(data) : {};
    calls.push({ url: req.url, body });
    let out = {};
    if (req.url === "/local-model/status") {
      out = {
        available: true, state: mainModel, model: mainModel === "ready" ? "everyday.gguf" : null, port: 8740, ramFree: 7 * 2 ** 30, ramTotal: 10 * 2 ** 30, models: [],
        decision: { state: decision, model: null, port: 8741 }, device: { batteryPct: 80, thermalStatus: 0 },
        expert: { state: resident ? stuck.has(resident) ? "loading" : "ready" : "off", model: resident, port },
      };
    }
    if (req.url === "/local-model/experts") out = { models };
    if (req.url === "/local-model/expert/start") {
      starts.push(body.id);
      if (shortOfMemory.delete(body.id)) {
        res.writeHead(500);
        res.end(JSON.stringify({ error: "There isn't enough available phone memory for this model: it needs about 3.9 GB and 3.1 GB is free. Close other apps and try again." }));
        return;
      }
      overlapping ||= Boolean(resident);
      resident = body.id;
    }
    if (req.url === "/local-model/expert/stop") resident = null;
    if (req.url === "/local-model/stop") body.slot === "decision" ? decision = "off" : mainModel = "off";
    if (req.url === "/local-model/start") mainModel = "ready";
    res.end(JSON.stringify(out));
  });
  await new Promise((resolve) => bridge.listen(0, "127.0.0.1", resolve));
  t.after(() => { bridge.closeAllConnections(); bridge.close(); });
  const e = await startEngine({ env: {
    MAUSDROID_BRIDGE_URL: `http://127.0.0.1:${bridge.address().port}`, MAUSDROID_BRIDGE_TOKEN: "x",
    MAUSDROID_WIZARD_SLOW_MS: "1500", MAUSDROID_WIZARD_LIMIT_MS: "5000", MAUSDROID_WIZARD_WATCH_MS: "100", MAUSDROID_WIZARD_MEMORY_WAIT_MS: "200",
  } });
  t.after(() => e.stop());
  const wizard = async () => (await e.call("/api/experts/wizard")).data;
  const alerts = async () => (await e.call("/api/alerts")).data.filter((a) => a.type === "model-test");

  assert.equal((await wizard()).state, "idle");
  // No folder yet: the wizard says what to do instead of starting.
  const early = await e.call("/api/experts/wizard/start", "POST", {});
  assert.equal(early.status, 409);
  assert.match(early.data.error, /AIModels folder/);
  assert.equal((await e.call("/api/local-model/folder", "PUT", { tree: "content://models" })).status, 200);
  // The everyday on-phone AI is running (started the usual way), so it can come back afterwards.
  assert.equal((await e.call("/api/local-model/start", "POST", { name: "everyday.gguf" })).status, 200);
  calls.length = 0;

  // Granite (the middle-sized file) answers wrongly the first time.
  wrongAnswer = new Set([models[0].id]);
  const started = await e.call("/api/experts/wizard/start", "POST", {});
  assert.equal(started.status, 200, JSON.stringify(started.data));
  assert.deepEqual(started.data.models.map((m) => m.file), ["qwen.gguf", "granite.gguf", "phi.gguf"], "smallest first");
  assert.ok(started.data.paused.includes("On-phone AI") && started.data.paused.includes("Decision model"));
  assert.ok(calls.some((c) => c.url === "/local-model/stop" && c.body.slot === "decision"), "the Decision model was unloaded");
  assert.ok(calls.some((c) => c.url === "/local-model/stop" && !c.body.slot), "the everyday on-phone AI was stopped");
  assert.equal(started.data.models[0].phases.length, 3);

  // While the wizard runs, nothing else can use the runner.
  const single = await e.call("/api/experts/test", "POST", { id: models[1].id });
  assert.equal(single.status, 400);
  assert.match(single.data.error, /wizard/);

  // Qwen passes and the wizard carries on to Granite, which fails: it stops there and alerts.
  await e.until(async () => (await wizard()).state === "problem", "the failed model pauses the wizard");
  let w = await wizard();
  assert.equal(w.models[0].state, "passed", "a reasoning model's last line counts as its answer");
  assert.equal(starts.filter((id) => id === models[1].id).length, 2, "short of memory: waited, then loaded again");
  assert.match(w.models[0].warning, /Tool use didn't pass \(It answered in words instead of calling the tool\)/);
  assert.equal(w.models[1].state, "failed");
  assert.match(w.models[1].error, /It answered "Hello there" instead of the one word READY/);
  assert.match(w.problem, /Granite.*failed/);
  assert.equal(w.models[2].state, "waiting");
  assert.ok(w.percent > 0 && w.percent < 100);
  assert.ok((await alerts()).some((a) => /Granite.*failed its test/.test(a.title) && a.link === "settings:ai" && a.priority === "high"));
  assert.ok(!calls.some((c) => c.url === "/local-model/start"), "the everyday AI stays paused while a problem waits for you");

  // Try again: it passes this time. Phi then never finishes loading: a slow alert, then it's stopped at the limit.
  wrongAnswer = new Set();
  stuck = new Set([models[2].id]);
  assert.equal((await e.call("/api/experts/wizard/retry", "POST", {})).status, 200);
  await e.until(async () => (await wizard()).slow !== null, "a slow step is flagged");
  w = await wizard();
  assert.equal(w.state, "running");
  assert.equal(w.models[1].state, "passed");
  assert.equal(w.phase.name, "Loading the model into memory");
  assert.match(w.slow, /Phi.*loading the model into memory/i);
  assert.ok(w.remainingMs !== null);
  assert.ok((await alerts()).some((a) => /^Phi.*test is slow$/.test(a.title)));
  await e.until(async () => (await wizard()).state === "problem", "a stuck step is stopped at the limit");
  w = await wizard();
  assert.match(w.models[2].error, /Stopped after .*loading the model into memory didn't finish/);

  // Skip it: the run finishes, the everyday AI comes back, and you're told.
  assert.equal((await e.call("/api/experts/wizard/skip", "POST", {})).status, 200);
  await e.until(async () => (await wizard()).state === "done", "the wizard finishes");
  w = await wizard();
  assert.deepEqual(w.models.map((m) => m.state), ["passed", "passed", "skipped"]);
  assert.equal(w.percent, 100);
  assert.ok(calls.some((c) => c.url === "/local-model/start" && c.body.name === "everyday.gguf"), "the everyday AI was started again");
  assert.ok((await alerts()).some((a) => a.title === "Model tests finished" && /2 of 3 passed, 1 skipped/.test(a.body)));
  assert.equal(overlapping, false, "never two specialists in memory");
  const tested = (await e.call("/api/experts")).data.models;
  assert.equal(tested.find((m) => m.id === models[1].id).text, true);
  assert.equal(tested.find((m) => m.id === models[0].id).text, true);

  // Stop part-way: the model under test goes back to waiting and the run ends.
  stuck = new Set([models[1].id]);
  assert.equal((await e.call("/api/experts/wizard/start", "POST", {})).status, 200);
  await e.until(async () => (await wizard()).phase !== null, "testing again");
  w = (await e.call("/api/experts/wizard/stop", "POST", {})).data;
  assert.equal(w.state, "stopped");
  assert.equal(w.models[0].state, "waiting");
  await new Promise((r) => setTimeout(r, 300));
  assert.equal((await wizard()).models[0].state, "waiting");
  assert.equal((await e.call("/api/experts/wizard/close", "POST", {})).data.state, "idle");

  // Only the chosen model is tested; Phi's boxed answer counts.
  stuck = new Set();
  const one = await e.call("/api/experts/wizard/start", "POST", { ids: [models[2].id] });
  assert.equal(one.status, 200);
  assert.deepEqual(one.data.models.map((m) => m.file), ["phi.gguf"]);
  await e.until(async () => (await wizard()).state === "done", "the one model is tested");
  assert.equal((await wizard()).models[0].state, "passed");
  assert.equal((await e.call("/api/experts/wizard/close", "POST", {})).status, 200);
  const gone = await e.call("/api/experts/wizard/start", "POST", { ids: ["f".repeat(64)] });
  assert.equal(gone.status, 409);
  assert.match(gone.data.error, /aren't in the AIModels folder/);
});

test("on app versions that close when a specialist stops, specialists don't load, test or run the wizard", async (t) => {
  const { runnerSafe } = await load("src/intelligence/lifecycle.ts");
  assert.equal(runnerSafe("0.19.5"), false);
  assert.equal(runnerSafe("0.19.6"), true);
  assert.equal(runnerSafe("0.20.0"), true);
  assert.equal(runnerSafe("1.0.0"), true);
  assert.equal(runnerSafe("dev"), true);
  const e = await startEngine({ env: { MAUSDROID_APK_VERSION: "0.19.5", MAUSDROID_BRIDGE_URL: "http://127.0.0.1:9", MAUSDROID_BRIDGE_TOKEN: "x" } });
  t.after(() => e.stop());
  const single = await e.call("/api/experts/test", "POST", { id: "a".repeat(64) });
  assert.equal(single.status, 400);
  assert.match(single.data.error, /Update the DanDroid app to 0\.19\.6/);
  const wizard = await e.call("/api/experts/wizard/start", "POST", {});
  assert.equal(wizard.status, 409);
  assert.match(wizard.data.error, /Update the DanDroid app to 0\.19\.6/);
});
