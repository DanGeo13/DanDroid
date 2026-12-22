// Smart model choice: right-sized thinking per request, repeat routines step down, a failed repeat steps back up;
// ChatGPT thinks low/medium/high on its default model (or the models Dan set). Claude Code was removed in 0.17.87.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { load } from "./_load.mjs";
import { fakeModel, startEngine } from "./_engine.mjs";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "router-"));
process.env.MAUSDROID_DATA_DIR = dir;
const run = (routineId, status, i) => ({ id: `run_${routineId}_${i}`, routineId, botId: "b", key: `k${i}`, trigger: "schedule", queuedAt: new Date(Date.now() - (10 - i) * 3600_000).toISOString(), status, attempt: 1 });
fs.writeFileSync(path.join(dir, "routine-runs.json"), JSON.stringify([
  run("rt_repeat", "succeeded", 1), run("rt_repeat", "succeeded", 2),
  run("rt_broke", "succeeded", 1), run("rt_broke", "succeeded", 2), run("rt_broke", "failed", 3),
]));
const r = await load("src/model-router.ts");
const cli = await load("src/providers/cli.ts");
const chatgpt = { id: "chatgpt", subId: "chatgpt", kind: "subscription", defaultModel: "default" };
const api = { id: "openrouter", kind: "openai", defaultModel: "some/model" };

const eff = (text, ctx) => r.pickModel(chatgpt, text, ctx).effort;

test("smart models: ChatGPT thinks low, medium or high by request size (its default model, no names guessed)", () => {
  assert.deepEqual(r.pickModel(chatgpt, "thanks!"), { model: "default", tier: "quick", score: 5, escalateTo: "everyday", reason: "quick request", effort: "low" });
  assert.equal(eff("remind me to call mum at 5"), "low");
  assert.equal(eff("Can you look through my emails from this week and tell me which parents I still need to reply to, and draft short replies?"), "medium");
  const heavy = r.pickModel(chatgpt, "Write a script that imports the Frollo CSV and fix the bug in the date parsing");
  assert.equal(heavy.effort, "high");
  assert.equal(heavy.model, "default", "no model set: ChatGPT's default");
  assert.equal(eff("x ".repeat(900)), "high", "a long request");
  assert.equal(eff("Check the school website for new notices this week and list anything I need to act on"), "medium", "mentioning a website isn't coding");
  assert.equal(eff("Build me a small app that tracks yard duty swaps"), "high");
  assert.equal(eff("Draft a detailed report on Term 4 attendance"), "high");
  assert.equal(eff("ok", { attachments: 2 }), "medium", "attachments aren't a quick request");
  assert.equal(r.pickModel({ id: "claude", subId: "claude", kind: "subscription", defaultModel: "default" }, "hi"), null, "Claude Code is gone: no Claude ladder");
});

test("smart models: routines that worked before think less; a failed repeat steps up", () => {
  const rep = r.pickModel(chatgpt, "Write the weekly report on the Staff Update", { routineId: "rt_repeat" });
  assert.equal(rep.effort, "low");
  assert.match(rep.reason, /worked before/);
  const ask = "Check the school website for new notices this week and list anything I need to act on";
  const broke = r.pickModel(chatgpt, ask, { routineId: "rt_broke" });
  assert.equal(broke.effort, "high", "standard steps up to heavy after a failure");
  assert.match(broke.reason, /didn't work/);
  assert.equal(eff(ask, { routineId: "rt_new" }), "medium", "a new routine isn't stepped down");
  assert.equal(eff("What time is it in Tokyo?", { routineId: "rt_broke" }), "medium", "a quick job that failed steps up one level");
});

test("smart models: ChatGPT uses Dan's models when set; other AIs keep their default", () => {
  r.saveChatgptLadder({ light: "cheap-model", heavy: "large-model" });
  assert.deepEqual([r.pickModel(chatgpt, "hi").model, eff("hi")], ["cheap-model", "low"]);
  assert.deepEqual([r.pickModel(chatgpt, "write code for a timetable app").model, eff("write code for a timetable app")], ["large-model", "high"]);
  assert.equal(r.pickModel(chatgpt, "Can you look through my emails from this week and tell me which ones need replies?").model, "cheap-model", "no everyday model set: the nearest cheaper one");
  assert.throws(() => r.saveChatgptLadder({ light: "rm -rf /" }), /doesn't look like a model name/);
  assert.equal(r.pickModel(api, "hi"), null);
  assert.ok(r.smartModelSettings().recent.length > 0, "choices are logged (no message text)");
  assert.ok(r.smartModelSettings().recent.some((x) => x.effort === "high"), "the effort is logged too");
  assert.ok(!JSON.stringify(r.smartModelSettings().recent).includes("timetable"), "the log keeps no request text");
  assert.equal(r.smartModelSettings().chatgptEffort.heavy.effort, "high");
  assert.equal(r.smartModelSettings().claude, undefined, "no Claude ladder shown");
  r.saveChatgptLadder({});
});

test("smart models: ChatGPT gets its thinking effort only when set, in ChatGPT mode, and it can be switched off", () => {
  const base = { engine: "codex", prompt: "p", mcpUrl: "u", mcpToken: "t", systemPrompt: "s" };
  const a = cli.cliArgs({ ...base, effort: "high" });
  assert.ok(cli.cliArgs({ ...base, effort: "custom" }).includes('model_reasoning_effort="custom"'));
  assert.ok(a.includes('model_reasoning_effort="high"'));
  assert.ok(!cli.cliArgs(base).some((x) => /reasoning_effort/.test(x)));
  assert.ok(!cli.cliArgs({ ...base, effort: "max; rm -rf" }).some((x) => /reasoning_effort/.test(x)), "only known effort words");
  for (const run of [base, { ...base, resume: "t1" }, { ...base, advisoryOnly: true }]) {
    const args = cli.cliArgs(run).join(" ");
    assert.match(args, /--disable shell_tool/, "no command-running");
    assert.match(args, /read-only/, "no file changes");
    assert.match(args, /--disable apps/, "connected apps only through DanDroid's approvals");
  }
  assert.equal(cli.cliPermission("mcp__mausdroid__calendar_day"), "allow");
  assert.equal(cli.cliPermission("Bash"), "ask");
  r.markEffortUnsupported(r.pickModel(chatgpt, "write code for an app").model, "high");
  assert.equal(eff("write code for an app"), "medium", "ChatGPT refused the setting: not sent again");
});

test("smart models: OpenRouter-style free models for quick and everyday requests, paid for the hardest", () => {
  const or = { id: "openrouter", kind: "openai", defaultModel: "example/paid", models: ["example/tiny-free:free", "example/paid", "example/tiny"] };
  assert.deepEqual(r.freeModels(or), ["example/tiny-free:free"], "only what the service listed as free");
  r.saveLadder("openrouter", { light: "example/tiny", heavy: "example/paid", preferFree: true });
  const quick = r.pickModel(or, "hi");
  assert.equal(quick.model, "example/tiny-free:free");
  assert.equal(quick.free, true);
  assert.equal(quick.fallback, "example/tiny", "a paid fallback if the free model is busy");
  assert.equal(r.pickModel(or, "Can you look through my emails from this week and tell me which ones need replies?").model, "example/tiny-free:free", "everyday is free too");
  const hard = r.pickModel(or, "Build me a small app that tracks yard duty swaps");
  assert.equal(hard.model, "example/paid");
  assert.equal(hard.free, undefined);
  r.saveLadder("openrouter", { light: "example/tiny", heavy: "example/paid", preferFree: false });
  assert.equal(r.pickModel(or, "hi").model, "example/tiny", "free models only when switched on");
  assert.throws(() => r.saveLadder("claude", {}), /Unknown AI/);
});

test("smart models: a busy free model hands the request to the paid model once", async (t) => {
  const seen = [];
  const m = await fakeModel(async (body) => {
    seen.push(body.model);
    if (/:free$/.test(body.model)) return { status: 429, error: "Rate limit exceeded: free-models-per-min" };
    return { text: "Answered by the paid model" };
  });
  const e = await startEngine();
  t.after(async () => {
    await e.stop();
    m.close?.();
    fs.rmSync(e.dir, { recursive: true, force: true });
  });
  await e.call("/api/settings/providers/standin", "PUT", { kind: "openai", enabled: true, baseUrl: m.url, defaultModel: "paid-model", models: ["tiny:free", "paid-model"] });
  await e.call("/api/settings/general", "PUT", { defaultProvider: "standin" });
  assert.equal((await e.call("/api/models/smart", "PUT", { provider: "standin", ladder: { standard: "paid-model", preferFree: true } })).status, 200);
  const bot = (await e.call("/api/state")).data.bots.find((b) => b.name === "Main");
  await e.call(`/api/bots/${bot.id}`, "PATCH", { providerId: "standin", model: "auto" });
  await e.call(`/api/bots/${bot.id}/messages`, "POST", { text: "hi" });
  const reply = await e.until(async () => (await e.call(`/api/bots/${bot.id}/messages`)).data.find((x) => x.role === "assistant" && x.status === "done" && x.text), "reply", 15000);
  assert.equal(reply.text, "Answered by the paid model");
  assert.deepEqual(seen.slice(0, 2), ["tiny:free", "paid-model"], "free first, then the paid fallback once");
});
