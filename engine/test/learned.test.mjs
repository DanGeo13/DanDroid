import test from "node:test";
import assert from "node:assert/strict";
import { build } from "esbuild";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { createRequire } from "node:module";
import { load } from "./_load.mjs";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "learned-"));
process.env.MAUSDROID_DATA_DIR = dir;
const outfile = path.join(dir, "test.cjs");
await build({
  stdin: { resolveDir: path.resolve("src"), contents:
    ["server", "config", "bots", "agent", "routines", "recipes/store", "recipes/run", "usage-ledger", "events", "settings", "features"]
      .map(name => `export * from "./${name}.ts";`).join("\n") },
  outfile, bundle: true, platform: "node", logLevel: "error",
});
const m = createRequire(import.meta.url)(outfile);
const bot = m.createBot({ name: "Helper", approvalMode: "ask-risky" });
const answer = {
  id: "lunch", botId: bot.id, title: "Lunch", createdAt: new Date().toISOString(),
  match: { examples: ["show lunch menu"], keywords: ["menu"], minScore: 0.7 },
  slots: [], tools: [], hosts: [], source: 'return "Soup";',
  stats: { runs: 0, ok: 0, failsInARow: 0, aiCallsSaved: 0 },
};
const call = (method = "GET", suffix = "", body) => m.handle({
  method, path: "/api/learned" + suffix, body, via: "local", headers: { authorization: "Bearer " + m.config.localToken },
});
const list = async () => JSON.parse((await call()).body);

test("owner can inspect, turn off, restart and delete without exposing private fields", async () => {
  assert.equal((await m.handle({ method: "GET", path: "/api/learned", via: "local", headers: {} })).status, 401);
  m.add({ ...answer, stats: { ...answer.stats, failsInARow: 3 }, needsRewrite: "private detail",
    tools: ["web_fetch"], hosts: ["site.example"] });
  const [row] = await list();
  assert.equal(row.bot, "Helper");
  assert.equal(row.example, "show lunch menu");
  assert.equal(row.state, "resting");
  assert.deepEqual(row.reads, ["a web page (site.example)"]);
  assert.equal(row.code, answer.source);
  assert.doesNotMatch(JSON.stringify(row), /private detail/);
  let changes = 0;
  const off = m.subscribe(e => { if (e.type === "learned.changed") changes++; });
  for (const on of [true, false, true]) {
    assert.equal((await call("POST", "/lunch", { on })).status, 200);
    const [updated] = await list();
    assert.equal(updated.state, on ? "on" : "off");
    if (on) assert.equal(updated.failsInARow, 0);
    if (changes === 1) m.update("lunch", { stats: { ...answer.stats, failsInARow: 2 }, title: "password: private detail" });
    assert.doesNotMatch(JSON.stringify(await list()), /private detail/);
  }
  assert.equal((await call("DELETE", "/lunch")).status, 200);
  off();
  assert.equal(changes, 5);
  assert.deepEqual(await list(), []);
  for (const method of ["POST", "DELETE"]) assert.equal((await call(method, "/lunch", { on: true })).status, 404);
});

test("only completed replies count, including a chat routine just once", async () => {
  m.add(answer);
  await m.execute(answer, {}, new AbortController().signal);
  assert.equal(m.ledgerSummary().callsSaved.total, 0);
  const ask = async text => {
    m.sendToBot(bot.id, text);
    for (let i = 0; m.isBusy(bot.id) && i < 500; i++) await new Promise(resolve => setTimeout(resolve, 10));
    assert.ok(!m.isBusy(bot.id), text);
  };
  await ask("what time is it");
  await ask("show lunch menu");
  const routine = m.createRoutine({ botId: bot.id, title: "Lunch check", prompt: "Check lunch", schedule: { kind: "daily", time: "03:00" } });
  m.changeScript(routine.id, r => { r.script = answer.source; r.mode = "script"; });
  await ask("run my lunch check");

  assert.deepEqual(m.ledgerSummary().callsSaved, { total: 3, quick: 1, saved: 1, routine: 1, reused: 0 });
  assert.equal(m.ledgerRows().length, 0);
  const broken = m.update("lunch", { source: 'throw Error("failed");' });
  assert.equal(await m.runRecipe(broken, {}, { canUse: () => true, signal: new AbortController().signal }), null);
  assert.equal(m.ledgerSummary().callsSaved.total, 3);
});

test("repeating an identical request reuses one finished reply", async t => {
  // The local time is part of the request. Keep both sends in the same minute.
  const clock = Date;
  const now = clock.now();
  globalThis.Date = class extends clock {
    constructor(...args) { super(...(args.length ? args : [now])); }
  };
  t.after(() => { globalThis.Date = clock; });
  const helper = m.createBot({ name: "Writer", providerId: "standin" });
  m.updateSettings(s => s.providers.push({ id: "standin", kind: "openai", enabled: true,
    baseUrl: "http://localhost/v1", defaultModel: "test" }));
  m.setFeature("mastra.responseCache", true);
  let sent = 0;
  t.mock.method(globalThis, "fetch", async () => {
    sent++;
    return new Response('data: {"choices":[{"delta":{"content":"A short story."},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n');
  });
  for (let i = 0; i < 2; i++) {
    m.clearChat(helper.id);
    m.sendToBot(helper.id, "Write me a short story about the sea");
    for (let n = 0; m.isBusy(helper.id) && n < 500; n++) await new Promise(resolve => setTimeout(resolve, 10));
    assert.equal(m.lastMessage(helper.id).text, "A short story.");
  }
  assert.equal(sent, 1);
  assert.equal(m.ledgerSummary().callsSaved.reused, 1);
});

test("local midnight, periods and 60 day retention", () => {
  const date = new Date(2080, 3, 1);
  m.countSaved("quick", +date - 1);
  assert.equal(m.ledgerSummary(1, +date).callsSaved.total, 0);
  for (let i = 0; i < 65; i++) {
    date.setDate(date.getDate() + 1);
    m.countSaved("saved", +date);
  }
  for (const days of [1, 7, 30, 90]) assert.equal(m.ledgerSummary(days, +date).callsSaved.total, Math.min(days, 60));
});

test("Settings and search list the saved answers page", async () => {
  const nav = await load("test/_nav-entry.ts");
  const tab = "Things I've learned";
  assert.ok(nav.SETTINGS_PAGES.some(p => p.tab === tab && p.keywords.includes("saved answers")));
  assert.ok(fs.readFileSync("../ui/src/settings.tsx", "utf8").match(/export const SETTINGS_TABS = (\[[^\]]+\])/)[1].includes(tab));
});
