import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { load } from "./_load.mjs";
import { build } from "esbuild";

async function fixture(t, data) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "phone-ai-"));
  const old = process.env.MAUSDROID_DATA_DIR;
  process.env.MAUSDROID_DATA_DIR = dir;
  t.after(() => {
    if (old === undefined) delete process.env.MAUSDROID_DATA_DIR;
    else process.env.MAUSDROID_DATA_DIR = old;
    fs.rmSync(dir, { recursive: true, force: true });
  });
  for (const [key, value] of Object.entries(data)) {
    fs.writeFileSync(path.join(dir, key + ".json"), JSON.stringify(value));
  }
  const { migrateLocalAi } = await load("src/migrate-local-ai.ts");
  return async () => {
    await migrateLocalAi();
    await delay(250); // The store batches writes for 150 ms.
    return Object.fromEntries(fs.readdirSync(dir).filter(f => f.endsWith(".json")).map(f =>
      [f.slice(0, -5), JSON.parse(fs.readFileSync(path.join(dir, f), "utf8"))]));
  };
}

test("moves phone bots and their routines once, keeping other providers intact", async t => {
  const api = { id: "groq", enabled: true };
  const bots = [
    { id: "a", name: "Helper", providerId: "local" },
    { id: "inherited", name: "Inherited" },
    { id: "b", name: "Cook", providerId: "custom" },
    { id: "c", name: "Writer", providerId: "groq", model: "saved" },
    { id: "d", providerId: "unknown" },
  ];
  const routines = [{ botId: "a", title: "Morning" }, { botId: "c", title: "Evening" }];
  const run = await fixture(t, { bots, routines, settings: {
    providers: [api, { id: "local", enabled: true }, { id: "custom", baseUrl: "http://127.0.0.1:8760/v1/" }],
    defaultProvider: "local", localFirst: { on: true, calls: true }, gateway: "local", policy: { localOnly: true },
  } });
  const result = await run();
  const { settings: s, alerts, "process-log": log } = result;
  assert.deepEqual(result.bots, bots.map((b, i) => i < 3 ? { ...b, providerId: "chatgpt", model: "auto" } : b));
  assert.deepEqual(result.routines, routines);
  assert.equal(s.defaultProvider, "chatgpt");
  assert.equal(s.localFirst, undefined);
  assert.equal(s.policy, undefined);
  assert.equal(s.gateway, "off");
  const provider = id => s.providers.find(p => p.id === id);
  assert.deepEqual(provider("groq"), api);
  assert.equal(provider("local"), undefined);
  assert.equal(provider("custom").enabled, false);
  assert.equal(provider("chatgpt").enabled, true);
  assert.equal(log.length, 9);
  assert.equal(log.filter(e => e.what === "Turned off custom").length, 1);
  assert.ok(log.every(e => e.who === "dandroid" && e.why === "The phone's own AI was removed in this update."));
  assert.equal(alerts.length, 1);
  assert.equal(alerts[0].priority, "low");
  for (const name of ["Helper", "Cook", "Morning", "Turned off phone model first", "Turned off local AI only"]) {
    assert.ok(alerts[0].body.includes(name));
    assert.equal(log.filter(e => e.what.includes(name)).length, 1);
  }
  assert.match(alerts[0].body, /Sign in to ChatGPT/);
  assert.doesNotMatch(alerts[0].body, /Writer|Evening/);
  assert.deepEqual(await run(), result);
});

test("clean folder gets a marker without an alert and keeps the all gateway", async t => {
  const run = await fixture(t, { settings: { providers: [], gateway: "all" } });
  const result = await run();
  assert.ok(Date.parse(result.migrations.localAiRemoved));
  assert.equal(result.settings.gateway, "all");
  assert.equal(result.alerts, undefined);
  assert.equal(result["process-log"], undefined);
});

test("old settings and old screens cannot block a normal API turn", async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "old-routing-"));
  fs.writeFileSync(path.join(dir, "settings.json"), JSON.stringify({
    providers: [{ id: "local", enabled: true }, { id: "standin", kind: "openai", label: "API", enabled: true,
      baseUrl: "https://example.invalid/v1", defaultModel: "fake", models: [], needsKey: false }],
    defaultProvider: "standin", localFirst: { on: true, calls: true }, policy: { localOnly: true }, gateway: "local",
    timeZone: "Australia/Sydney", website: {}, tailscale: {}, composio: {},
  }));
  t.mock.method(globalThis, "fetch", async url => {
    assert.equal(url, "https://example.invalid/v1/chat/completions");
    return new Response('data: {"choices":[{"delta":{"content":"Online reply"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n',
      { headers: { "content-type": "text/event-stream" } });
  });
  const outfile = path.join(dir, "routes.cjs");
  await build({ platform: "node", target: "node18", bundle: true, outfile,
    define: { "process.env.MAUSDROID_DATA_DIR": JSON.stringify(dir), "process.env.MAUSDROID_TOKEN": JSON.stringify("t") },
    stdin: { resolveDir: process.cwd(), contents: `export { migrateLocalAi } from "./src/migrate-local-ai.ts"; export { createBot } from "./src/bots.ts"; export { handle } from "./src/server.ts"; export { flushAll } from "./src/store.ts";` },
  });
  const { default: { createBot, handle, flushAll, migrateLocalAi } } = await import(outfile);
  t.after(() => { flushAll(); fs.rmSync(dir, { recursive: true, force: true }); });
  const call = async (path, method = "GET", body) => {
    const r = await handle({ path, method, body, via: "local", headers: { authorization: "Bearer t" }, query: new URLSearchParams(), prefix: "" });
    assert.equal(r.status, 200, path);
    return JSON.parse(r.body);
  };
  await migrateLocalAi();
  const saved = await call("/api/settings");
  assert.equal(saved.gateway, "off");
  assert.equal(saved.localFirst, undefined);
  assert.equal(saved.policy, undefined);
  assert.ok(!saved.providers.some(p => p.id === "local"));
  for (const method of ["GET", "PUT"]) {
    const policy = await call("/api/policy", method, { localOnly: true });
    assert.equal(policy.localOnly, false);
    assert.equal(policy.localAvailable, false);
    const routing = await call("/api/local-first", method, { on: true, calls: true });
    assert.deepEqual([routing.on, routing.calls, routing.phoneModel], [false, false, false]);
  }
  const bot = createBot({ name: "Helper" });
  const chat = `/api/bots/${bot.id}/messages`;
  await call(chat, "POST", { text: "Tell me a story" });
  for (let i = 0; i < 100; i++) {
    const reply = (await call(chat)).find(m => m.role === "assistant" && ["done", "error"].includes(m.status));
    if (reply) {
      assert.doesNotMatch(reply.text, /Local AI only/);
      assert.equal(reply.text, "Online reply");
      return;
    }
    await delay(20);
  }
  assert.fail("No reply");
});
