import assert from "node:assert/strict";
import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fakeModel, startEngine, useModel } from "./_engine.mjs";
import { load } from "./_load.mjs";

const { classifyExpert, identifyFamily, rankExperts } = await load("src/intelligence/router.ts");
const { checkWorkflowEffect, predictWorkflowStep } = await load("src/workflow/prediction.ts");
const fixtures = [
  ["qwen", "qwen35", "Qwen3.5 4B"],
  ["granite", "granitehybrid", "Granite 4.1 3B"],
  ["phi", "phi3", "Phi-4 Mini Reasoning"],
  ["gemma", "gemma4", "Gemma 4 E2B"],
  ["lfm", "lfm2", "LFM2 2.6B"],
].map(([family, architecture, name], i) => ({
  family, id: String(i + 1).repeat(64), name: `some-prefix-${i}.gguf`,
  size: 1.7 * 2 ** 30, metadata: { "general.architecture": architecture, "general.name": name, "general.file_type": 15 },
}));

test("router uses GGUF identity, capability, configured responsibility, benchmarks and resource limits", () => {
  for (const file of fixtures) assert.equal(identifyFamily(file.metadata, file.name), file.family);
  assert.equal(identifyFamily({ "general.architecture": "llama" }, "Granite-4.1-3B.gguf"), undefined);
  assert.equal(classifyExpert("Organise my calendar", false), "calendar");
  assert.equal(classifyExpert("Check this screenshot", true), "image");
  const devices = { needsTools: true, needsVision: false, availableBytes: 7 * 2 ** 30, maxBytes: 4 * 2 ** 30 };
  const models = fixtures.map((f) => ({ ...f, enabled: true, text: true, tools: f.family !== "gemma", vision: f.family === "gemma" }));
  const options = { ...devices, intent: "calendar", models };
  assert.equal(rankExperts(options)[0].family, "granite");
  assert.equal(rankExperts({ ...options, preferred: "phi" })[0].family, "phi");
  assert.deepEqual(rankExperts({ ...options, thermalStatus: 3 }), []);
  assert.deepEqual(rankExperts({ ...options, availableBytes: 3 * 2 ** 30 }), []);
  const better = models.map((m) => ({ ...m, scores: { calendar: m.family === "phi" ? 100 : 20 } }));
  assert.equal(rankExperts({ ...options, models: better })[0].family, "phi");
  assert.equal(rankExperts({ ...options, intent: "image", needsTools: false, needsVision: true })[0].family, "gemma");
});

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

test("normal chat runs a local team: lead, checker from another family, independent review, serial loading and a visible fallback", { timeout: 30000 }, async (t) => {
  const seen = [];
  const launched = [];
  let resident = null;
  let concurrent = false;
  let stops = 0;
  let denyInference = false;
  let disagree = false;
  const runner = http.createServer(async (req, res) => {
    let data = "";
    for await (const chunk of req) data += chunk;
    const body = JSON.parse(data);
    seen.push(body);
    assert.equal(resident, body.model);
    assert.equal(req.headers.authorization, `Bearer ${launched.at(-1).apiKey}`);
    const user = body.messages.at(-1)?.content;
    let content = "Primary proposal";
    let tool;
    if (denyInference) {
      res.writeHead(500);
      res.end("{}");
      return;
    }
    if (user === "Reply with exactly the word READY.") content = "READY";
    else if (user?.startsWith?.("Call calendar_lookup")) tool = { name: "calendar_lookup", arguments: '{"date":"2026-12-09"}' };
    else if (String(body.messages[0]?.content).includes("reply with exactly AGREE")) content = disagree ? "Corrected plan with short time ranges" : "AGREE";
    else if (typeof user === "string" && user.includes('"outstanding"')) content = "Independent assessment";
    res.writeHead(200, { "content-type": "text/event-stream" });
    const choice = tool
      ? { delta: { tool_calls: [{ index: 0, id: "tool-1", function: tool }] }, finish_reason: "tool_calls" }
      : { delta: { content }, finish_reason: "stop" };
    res.end(`data: ${JSON.stringify({ choices: [choice], usage: { completion_tokens: 4 } })}\n\ndata: [DONE]\n\n`);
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
  const off = { state: "off", model: null, port: 8740 };
  const device = { ...off, available: true, ramFree: 7 * 2 ** 30, ramTotal: 10 * 2 ** 30, decision: off, models: [], device: { batteryPct: 78, thermalStatus: 0 } };
  const bridge = http.createServer(async (req, res) => {
    let data = "";
    for await (const chunk of req) data += chunk;
    const body = data ? JSON.parse(data) : {};
    let out = {};
    if (req.url === "/local-model/status") out = { ...device, expert: { state: resident ? "ready" : "off", model: resident, port, rssBytes: 2000000000 } };
    if (req.url === "/local-model/experts") out = { models: fixtures };
    if (req.url === "/local-model/expert/start") {
      concurrent ||= Boolean(resident);
      resident = body.id;
      launched.push(body);
    }
    if (req.url === "/local-model/expert/stop") { resident = null; stops++; }
    res.end(JSON.stringify(out));
  });
  await new Promise((resolve) => bridge.listen(0, "127.0.0.1", resolve));
  t.after(() => { bridge.closeAllConnections(); bridge.close(); });
  const e = await startEngine({ env: { MAUSDROID_BRIDGE_URL: `http://127.0.0.1:${bridge.address().port}`, MAUSDROID_BRIDGE_TOKEN: "x" } });
  t.after(() => e.stop());
  const status = await e.call("/api/experts");
  // On by default: with no tested specialist yet, requests still go to the bot's usual AI (checked below).
  assert.equal(status.data.prefs.enabled, true);
  assert.equal(status.data.models.length, 5);
  for (const family of ["qwen", "phi", "granite"]) {
    const file = fixtures.find((x) => x.family === family);
    assert.equal((await e.call("/api/experts/test", "POST", { id: file.id })).status, 200);
    await e.until(async () => !(await e.call("/api/experts")).data.testing, "completed model probe");
    const tested = (await e.call("/api/experts")).data.models.find((x) => x.id === file.id);
    assert.equal(tested.text, true);
    assert.equal(tested.tools, true);
  }
  assert.ok(launched.every((x) => x.check && x.contextSize === 2048));
  const { bots, seq } = (await e.call("/api/state")).data;
  const bot = bots.find((b) => b.pinned);
  assert.ok(bot);
  assert.equal((await e.call("/api/playbook/import", "POST", { name: "Rules.md", b64: Buffer.from("A standing rule for every plan: use short time ranges.").toString("base64") })).status < 300, true);
  const usual = await fakeModel(() => ({ text: "Usual AI reply" }));
  t.after(() => usual.close());
  await useModel(e, usual.url);
  const send = async (text, expected) => {
    const known = new Set((await e.call(`/api/bots/${bot.id}/messages`)).data.map((m) => m.id));
    await e.call(`/api/bots/${bot.id}/messages`, "POST", { text });
    const reply = await e.until(async () => (await e.call(`/api/bots/${bot.id}/messages`)).data.find((m) => m.role === "assistant" && !known.has(m.id) && m.status !== "streaming" && m.text), text);
    assert.match(reply.text, expected);
    await e.until(async () => !(await e.call("/api/state")).data.bots.find((b) => b.id === bot.id)?.busy, "turn finished");
    return reply;
  };
  const steps = async () => (await e.call(`/api/live-activity?botId=${bot.id}`)).data.at(-1)?.steps.map((x) => x.summary).join(" | ") ?? "";

  // Level 3, collaborative: Qwen leads the plan, Phi (another family) checks it afterwards, one model loaded at a time.
  let before = seen.length;
  const agreed = await send("Plan a three-step project", /Primary proposal/);
  assert.doesNotMatch(agreed.text, /Independent assessment|AGREE/);
  const [lead, checker] = seen.slice(before);
  assert.notEqual(lead.model, checker.model);
  assert.match(lead.messages[0].content, /use short time ranges/);
  assert.match(checker.messages[0].content, /use short time ranges/);
  assert.match(JSON.stringify(checker.messages), /Primary proposal/, "the checker gets the lead's draft in a structured handover");
  assert.equal(concurrent, false);
  assert.equal(resident, null);
  let shown = await steps();
  assert.match(shown, /Multi-step planning: Qwen3\.5-4B leads, Phi-4 checks/);
  assert.match(shown, /Checking Qwen/);
  assert.match(shown, /they agree/);

  // The checker disagrees: its correction is used (no invented figures), and you're told.
  disagree = true;
  const revised = await send("Plan a two-step project", /Corrected plan with short time ranges/);
  assert.doesNotMatch(revised.text, /Primary proposal/);
  assert.match(await steps(), /using the corrected answer/);
  disagree = false;

  // Finance: plain code fetches the bills first and both specialists see them; the next question reuses them.
  before = seen.length;
  await send("Can I afford a new laptop this month?", /Primary proposal/);
  const [financeLead] = seen.slice(before);
  assert.match(JSON.stringify(financeLead.messages), /upcoming_bills/);
  assert.match(await steps(), /Financial analysis: Phi-4 leads, Qwen3\.5-4B checks/);
  assert.match(await steps(), /bills/i);
  before = seen.length;
  await send("Can I afford a holiday in January?", /Primary proposal/);
  const at = (m) => JSON.stringify(m).match(/retrievedAt[^0-9]+([0-9T:.-]+Z)/)?.[1];
  assert.ok(at(financeLead.messages));
  assert.equal(at(seen[before].messages), at(financeLead.messages), "fresh shared facts are reused, not fetched again");

  // Level 4, verification: the second specialist assesses independently and never sees the first proposal.
  before = seen.length;
  const checked = await send("Double-check whether the project plan is realistic", /Both assessments/);
  assert.match(checked.text, /Primary proposal/);
  assert.match(checked.text, /Independent assessment/);
  const [first, second] = seen.slice(before);
  assert.notEqual(first.model, second.model);
  assert.doesNotMatch(JSON.stringify(second.messages), /Primary proposal/);
  assert.equal(concurrent, false);
  assert.ok(stops >= 5);

  // Something to change goes to the bot's usual AI, which has the approvals, and the activity says why.
  before = seen.length;
  await send("Delete the dentist event from my calendar", /Usual AI reply/);
  assert.equal(seen.length, before, "no specialist was loaded for an action");
  assert.match(await steps(), /only advise on\. So .* is answering as usual/);

  // The runner fails before any reply: the usual AI answers instead, visibly.
  denyInference = true;
  await send("Plan a different project", /Usual AI reply/);
  assert.match(await steps(), /couldn't finish .* is answering as usual/);
  assert.equal(resident, null);
  const events = (await e.call(`/api/events/poll?since=${seq}`)).data.events;
  assert.ok(events.some((event) => event.type === "expert.activity" && String(event.text).includes("Reviewing the evidence independently")));
  assert.ok(events.some((event) => event.type === "expert.activity" && String(event.text).includes("Trying another")));

  // Local AI only: the fallback is the AI on this device (here the loopback "local" provider), never an online one.
  await e.call("/api/policy", "PUT", { localOnly: true });
  await send("Plan one more project", /Usual AI reply/);
  assert.match(await steps(), /So the AI on this device is answering as usual/);
  await e.call("/api/policy", "PUT", { localOnly: false });

  // External inference blocked: no fallback to any other AI; the specialist's error is shown.
  await e.call("/api/experts", "PUT", { external: "blocked" });
  const failed = await send("Plan another project", /runner couldn't finish inference/);
  assert.equal(failed.status, "error");
  assert.equal(resident, null);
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
  m.updateSettings((s) => { s.experts = { enabled: true }; });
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
  m.updateSettings((s) => { s.experts = { enabled: false }; });
  m.saveVersion(workflow);
  assert.deepEqual(m.reviewStatus(id), { completed: 0, suspended: false, reviewRun: undefined });
  assert.equal((await m.startRun(id)).status, "waiting");
});
