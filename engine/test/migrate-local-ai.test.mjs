import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { load } from "./_load.mjs";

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
  assert.deepEqual(result.bots, bots.map((b, i) => i < 2 ? { ...b, providerId: "chatgpt", model: "auto" } : b));
  assert.deepEqual(result.routines, routines);
  assert.equal(s.defaultProvider, "chatgpt");
  assert.equal(s.localFirst, undefined);
  assert.equal(s.policy.localOnly, false);
  assert.equal(s.gateway, "off");
  const provider = id => s.providers.find(p => p.id === id);
  assert.deepEqual(provider("groq"), api);
  assert.equal(provider("local").enabled, false);
  assert.equal(provider("custom").enabled, false);
  assert.equal(provider("chatgpt").enabled, true);
  assert.equal(log.length, 10);
  assert.equal(log.filter(e => e.what === "Turned off custom").length, 1);
  assert.ok(log.every(e => e.who === "dandroid" && e.why === "The phone's own AI was removed in this update."));
  assert.equal(alerts.length, 1);
  assert.equal(alerts[0].priority, "low");
  for (const name of ["Helper", "Cook", "Morning"]) {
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
