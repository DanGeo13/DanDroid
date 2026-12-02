// Smart model choice: right-sized model per request, repeat routines step down, a failed repeat steps back up,
// Opus at medium effort is the Claude maximum, ChatGPT uses only the models Dan set.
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
const claude = { id: "claude", subId: "claude", kind: "subscription", defaultModel: "default" };
const chatgpt = { id: "chatgpt", subId: "chatgpt", kind: "subscription", defaultModel: "default" };
const api = { id: "openrouter", kind: "openai", defaultModel: "some/model" };

test("smart models: Claude ladder by request size; Opus (medium) is the maximum", () => {
  assert.deepEqual(r.pickModel(claude, "thanks!"), { model: "haiku", tier: "light", reason: "quick request", effort: undefined });
  assert.equal(r.pickModel(claude, "remind me to call mum at 5").model, "haiku");
  assert.equal(r.pickModel(claude, "Can you look through my emails from this week and tell me which parents I still need to reply to, and draft short replies?").model, "sonnet");
  const heavy = r.pickModel(claude, "Write a script that imports the Frollo CSV and fix the bug in the date parsing");
  assert.equal(heavy.model, "opus");
  assert.equal(heavy.effort, "medium");
  assert.equal(r.pickModel(claude, "x ".repeat(900)).model, "opus", "a long request");
  assert.equal(r.pickModel(claude, "Check the school website for new notices this week and list anything I need to act on").model, "sonnet", "mentioning a website isn't coding");
  assert.equal(r.pickModel(claude, "Build me a small app that tracks yard duty swaps").model, "opus");
  assert.equal(r.pickModel(claude, "Draft a detailed report on Term 4 attendance").model, "opus");
  for (const t of ["hi", "plan out next term's PD", "debug this"]) assert.ok(["haiku", "sonnet", "opus"].includes(r.pickModel(claude, t).model), "never anything above Opus");
  assert.equal(r.pickModel(claude, "ok", { attachments: 2 }).model, "sonnet", "attachments aren't a quick request");
});

test("smart models: routines that worked before use Haiku; a failed repeat steps up", () => {
  const rep = r.pickModel(claude, "Write the weekly report on the Staff Update", { routineId: "rt_repeat" });
  assert.equal(rep.model, "haiku");
  assert.match(rep.reason, /worked before/);
  const ask = "Check the school website for new notices this week and list anything I need to act on";
  const broke = r.pickModel(claude, ask, { routineId: "rt_broke" });
  assert.equal(broke.model, "opus", "standard steps up to heavy after a failure");
  assert.match(broke.reason, /didn't work/);
  assert.equal(r.pickModel(claude, ask, { routineId: "rt_new" }).model, "sonnet", "a new routine isn't stepped down");
  assert.equal(r.pickModel(claude, "Check the school site", { routineId: "rt_broke" }).model, "sonnet", "a quick job that failed steps up one level");
});

test("smart models: ChatGPT uses only Dan's models; other AIs keep their default", () => {
  assert.equal(r.pickModel(chatgpt, "hi"), null, "nothing set: keep ChatGPT's default");
  r.saveChatgptLadder({ light: "cheap-model", heavy: "gpt-6.1" });
  assert.equal(r.pickModel(chatgpt, "hi").model, "cheap-model");
  assert.equal(r.pickModel(chatgpt, "write code for a timetable app").model, "gpt-6.1");
  assert.equal(r.pickModel(chatgpt, "Can you look through my emails from this week and tell me which ones need replies?").model, "cheap-model", "no everyday model set: the nearest cheaper one");
  assert.throws(() => r.saveChatgptLadder({ light: "rm -rf /" }), /doesn't look like a model name/);
  assert.equal(r.pickModel(api, "hi"), null);
  assert.ok(r.smartModelSettings().recent.length > 0, "choices are logged (no message text)");
  assert.ok(!JSON.stringify(r.smartModelSettings().recent).includes("timetable"), "the log keeps no request text");
});

test("smart models: Claude Code gets --effort only when set, and it can be switched off", () => {
  const base = { engine: "claude", prompt: "p", mcpUrl: "u", mcpToken: "t", systemPrompt: "s" };
  const a = cli.cliArgs({ ...base, model: "opus", effort: "medium" });
  assert.deepEqual(a.slice(a.indexOf("--effort"), a.indexOf("--effort") + 2), ["--effort", "medium"]);
  assert.ok(!cli.cliArgs({ ...base, model: "haiku" }).includes("--effort"));
  r.markEffortUnsupported();
  assert.equal(r.pickModel(claude, "write code for an app").effort, undefined, "older Claude Code: no effort flag");
});

test("smart models: OpenRouter-style free models for quick and everyday requests, paid for the hardest", () => {
  const or = { id: "openrouter", kind: "openai", defaultModel: "openai/gpt-paid", models: ["meta-llama/llama-free:free", "openai/gpt-paid", "openai/gpt-mini"] };
  assert.deepEqual(r.freeModels(or), ["meta-llama/llama-free:free"], "only what the service listed as free");
  r.saveLadder("openrouter", { light: "openai/gpt-mini", heavy: "openai/gpt-paid", preferFree: true });
  const quick = r.pickModel(or, "hi");
  assert.equal(quick.model, "meta-llama/llama-free:free");
  assert.equal(quick.free, true);
  assert.equal(quick.fallback, "openai/gpt-mini", "a paid fallback if the free model is busy");
  assert.equal(r.pickModel(or, "Can you look through my emails from this week and tell me which ones need replies?").model, "meta-llama/llama-free:free", "everyday is free too");
  const hard = r.pickModel(or, "Build me a small app that tracks yard duty swaps");
  assert.equal(hard.model, "openai/gpt-paid");
  assert.equal(hard.free, undefined);
  r.saveLadder("openrouter", { light: "openai/gpt-mini", heavy: "openai/gpt-paid", preferFree: false });
  assert.equal(r.pickModel(or, "hi").model, "openai/gpt-mini", "free models only when switched on");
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
  await e.call("/api/settings/providers/local", "PUT", { enabled: true, baseUrl: m.url, defaultModel: "paid-model", models: ["tiny:free", "paid-model"] });
  await e.call("/api/settings/general", "PUT", { defaultProvider: "local" });
  assert.equal((await e.call("/api/models/smart", "PUT", { provider: "local", ladder: { standard: "paid-model", preferFree: true } })).status, 200);
  const bot = (await e.call("/api/state")).data.bots.find((b) => b.name === "Maus");
  await e.call(`/api/bots/${bot.id}`, "PATCH", { providerId: "local", model: "auto" });
  await e.call(`/api/bots/${bot.id}/messages`, "POST", { text: "hi" });
  const reply = await e.until(async () => (await e.call(`/api/bots/${bot.id}/messages`)).data.find((x) => x.role === "assistant" && x.status === "done" && x.text), "reply", 15000);
  assert.equal(reply.text, "Answered by the paid model");
  assert.deepEqual(seen.slice(0, 2), ["tiny:free", "paid-model"], "free first, then the paid fallback once");
});
