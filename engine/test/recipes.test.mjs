import test from "node:test";
import assert from "node:assert/strict";
import { build } from "esbuild";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import https from "node:https";
import { Readable } from "node:stream";
import { EventEmitter } from "node:events";
import { createRequire } from "node:module";

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "recipes-"));
process.env.MAUSDROID_DATA_DIR = tmp();
// Bundle the modules together so the store and event hub are shared.
const outfile = path.join(tmp(), "recipes.cjs");
await build({
  stdin: {
    resolveDir: path.resolve("src"),
    contents: [
      "recipes/store",
      "recipes/match",
      "recipes/slots",
      "recipes/run",
      "recipes/fresh",
      "events",
      "store",
      "quick/safe",
      "bots",
      "agent",
      "settings",
      "time",
      "task-code/state",
      "routine-scripts",
    ]
      .map((name) => `export * from "./${name}.ts";`)
      .join("\n"),
  },
  outfile,
  bundle: true,
  platform: "node",
  logLevel: "error",
});
const api = createRequire(import.meta.url)(outfile);
const recipe = (id, changes = {}) => ({
  id,
  botId: "bot",
  title: id,
  createdAt: new Date().toISOString(),
  match: { examples: ["show lunch menu"], keywords: ["menu"], minScore: 0.7 },
  slots: [],
  tools: [],
  hosts: [],
  source: 'return "Soup";',
  stats: { runs: 0, ok: 0, failsInARow: 0, aiCallsSaved: 0 },
  ...changes,
});
const withSlot = (kind, example) =>
  recipe(kind, {
    slots: [{ name: "value", kind, required: true }],
    match: { examples: [example], keywords: ["menu"], minScore: 0.7 },
  });
const base = recipe("lunch");
const find = (s, r = base) => api.findRecipe(s, [r]);
for (const suffix of [
  "for Sarah",
  "vegetarian",
  "last year",
  "not",
  "never",
  "without meat",
  "for me",
  "tomorrow",
  "today",
  "in Sydney",
  "near Perth",
  "2",
  "10.5",
  "next week",
  "again",
  "only",
  "on Friday",
  "for 2",
  "and dinner",
  "except fish",
  "at home",
  "instead",
  "cheap",
  "if available",
  "every morning",
  "each day",
  "now",
  "gluten free",
  "in French",
  "tomorrow or Friday",
  "please ".repeat(40),
])
  test("reject extra " + suffix.trim().slice(0, 30), () => assert.equal(find("show lunch menu " + suffix), null));
for (const prefix of [
  "don't",
  "do not",
  "send",
  "email",
  "book",
  "pay",
  "remind",
  "every",
  "tell me if",
  "set up",
  "compare",
  "review",
  "summarise",
  "explain",
  "draft",
  "delete",
  "suggest",
  "best",
])
  test("reject " + prefix, () => assert.equal(find(prefix + " show lunch menu"), null));

test("keywords, qualifiers, symmetric score, ambiguity and attachments", () => {
  assert.ok(find("Please show the lunch menu?"));
  assert.equal(find("show lunch menus", recipe("k", { match: { ...base.match, examples: ["show lunch menus"] } })), null);
  assert.equal(find("menu"), null);
  assert.equal(find("menu", recipe("short", { match: { ...base.match, examples: ["can you please menu"], minScore: 0 } })), null);
  assert.equal(api.findRecipe("show lunch menu", [base, recipe("other")]), null);
  assert.equal(api.findRecipe("show lunch menu", [base], [{}]), null);
  assert.equal(find("show lunch menu", { ...base, disabled: true }), null);
  assert.ok(find("menu today", { ...base, match: { ...base.match, examples: ["menu today"] } }));
});

test("slot values, date words and ambiguous input", () => {
  const d = withSlot("date", "menu today");
  const p = withSlot("place", "menu in Sydney");
  const n = withSlot("number", "menu for 2");
  assert.equal(find("menu tomorrow", d).slots.value.label, "Tomorrow");
  assert.equal(find("menu next week", d).slots.value.days, 7);
  assert.equal(api.parseDate("menu next Monday", { ymd: "2026-12-22", wd: 2 }).value.from, "2026-12-28");
  assert.equal(api.parseDate("menu 15 December").words, "15 December");
  assert.equal(find("menu in Bondi Beach", p).slots.value, "bondi beach");
  assert.equal(find("menu for 3.5", n).slots.value, 3.5);
  for (const [s, r] of [
    ["menu", d],
    ["menu today tomorrow", d],
    ["menu 31 November", d],
    ["menu in Sydney in Perth", p],
    ["menu in Sydney and Perth", p],
    ["menu in Sydney vegetarian", p],
    ["menu in Sydney send", p],
    ["menu for 2 3", n],
    ["menu", withSlot("person", "menu")],
    ["menu", withSlot("text", "menu")],
  ])
    assert.equal(find(s, r), null, s);
});

const ctx = { signal: new AbortController().signal, canUse: () => true };
test("sandbox scope, slots, secrets, permissions, failures and stop", async () => {
  const r = api.add(
    recipe("sandbox", {
      source: 'const x: number = (await slots()).count; return [x,typeof fetchText,typeof readFile,typeof messages].join(",");',
    }),
  );
  assert.equal(await api.runRecipe(r, { count: 4 }, ctx), "4,undefined,undefined,undefined");
  const change = (patch) => api.update(r.id, patch);
  assert.match(await api.runRecipe(change({ source: 'return "Your code is 123456";' }), {}, ctx), /hidden/);
  assert.equal(await api.runRecipe(change({ tools: ["file_read"] }), {}, { ...ctx, canUse: () => false }), null);
  assert.equal(await api.runRecipe(change({ tools: ["unknown"] }), {}, ctx), null);
  assert.equal(await api.runRecipe(change({ tools: ["file_read", "web_fetch"] }), {}, ctx), null);
  await assert.rejects(api.runRecipe(change({ tools: [] }), {}, { ...ctx, signal: AbortSignal.abort() }));
  assert.equal(api.get(r.id).stats.failsInARow, 0);
  for (const source of ['return "";', 'throw Error("oops")', "while(true){}"])
    assert.equal(await api.runRecipe(change({ source }), {}, { ...ctx, limitMs: 50 }), null);
  assert.equal(api.get(r.id).stats.failsInARow, 3);
  assert.match(api.get(r.id).needsRewrite, /ran longer/);
  assert.equal(find("show lunch menu", api.get(r.id)), null);
  assert.ok(!api.get(r.id).disabled);
});

test("an outage is not the saved answer's fault: one more try, then the AI, and no strike", async (t) => {
  let tries = 0, up = false;
  t.mock.method(https, "request", (_url, _opts, cb) => {
    const req = new EventEmitter();
    req.end = () => cb(Object.assign(Readable.from([Buffer.from(up ? "Soup" : "busy")]), { statusCode: ++tries && up ? 200 : 503, headers: {} }));
    return req;
  });
  const r = api.add(recipe("outage", { tools: ["web_fetch"], hosts: ["menu.test"], source: 'return await fetchText("https://menu.test/");' }));
  assert.equal(await api.runRecipe(r, {}, { ...ctx, waitMs: 1 }), null);
  assert.equal(tries, 2);
  assert.deepEqual([api.get(r.id).stats.failsInARow, api.get(r.id).needsRewrite], [0, undefined]);
  up = true;
  assert.equal(await api.runRecipe(api.get(r.id), {}, { ...ctx, waitMs: 1 }), "Soup");
});

test("HTTPS allow-list applies before every redirect", async (t) => {
  const h = api.makeHelpers(base, undefined, ["allowed.test"]);
  const request = t.mock.method(https, "request", (url, opts, cb) => {
    const req = new EventEmitter();
    req.end = () => cb(Object.assign(Readable.from([]), { statusCode: 302, headers: { location: "https://other.test/path" } }));
    return req;
  });
  await assert.rejects(h.fetchText("http://allowed.test"), /Host/);
  await assert.rejects(h.fetchJson("https://other.test"), /Host/);
  await assert.rejects(h.fetchText("https://allowed.test"), /Host/);
  assert.equal(request.mock.callCount(), 1);
});

test("cache expires, respects day, slots, changes and deletion", () => {
  const r = api.add(recipe("cache", { freshness: { minutes: 999, untilEvent: "reply-desk" } }));
  const at = new Date(2026, 2, 1, 9, 5).getTime();
  const read = (ms = 0) => api.fresh(r, {}, at + ms).text;
  api.fresh(r, {}, at).save("Soup");
  assert.match(read(), /Checked at 9:05 am/);
  assert.equal(read(360 * 60000), undefined);
  assert.equal(api.fresh(r, { n: 1 }, at).text, undefined);
  api.emit("reply-desk");
  assert.equal(read(), undefined);
  api.fresh(r, {}, at + 14 * 3600000).save("Soup");
  assert.equal(read(15 * 3600000), undefined);
  assert.equal(api.fresh({ ...r, tools: ["calendar_day"] }, {}), undefined);
  api.fresh(r, {}, at).save("Soup");
  api.update(r.id, { title: "changed" });
  assert.equal(read(), undefined);
  api.fresh(r, {}, at).save("Soup");
  api.scriptState.get()["recipe:cache"] = 1;
  api.deleteBot(r.botId);
  assert.equal(read(), undefined);
  assert.equal(api.scriptState.get()["recipe:cache"], undefined);
  assert.equal(api.list(r.botId).length, 0);
  for (let i = 0; i < 100; i++) api.add(recipe(String(i)));
  assert.throws(() => api.add(base), /100/);
});

test("chat uses saved code, repeat and failures ask AI once, disabled tools bypass code", async (t) => {
  api.deleteBot("bot");
  const bot = api.createBot({ name: "Tester", providerId: "standin" });
  api.updateBot(bot.id, { disabledTools: ["web_fetch"] });
  api.updateSettings((s) =>
    s.providers.push({ id: "standin", kind: "openai", enabled: true, baseUrl: "http://localhost/v1", defaultModel: "fake" }),
  );
  let calls = 0;
  t.mock.method(globalThis, "fetch", async (url) => {
    if (!String(url).endsWith("/chat/completions")) throw Error("Unexpected request");
    calls++;
    return new Response('data: {"choices":[{"delta":{"content":"AI fallback"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n');
  });
  for (const r of [
    base,
    recipe("broken", { match: { ...base.match, examples: ["show dinner menu"] }, source: 'throw Error("bad");' }),
    recipe("revoked", { match: { ...base.match, examples: ["show breakfast menu"] }, tools: ["web_fetch"] }),
    recipe("malformed", { match: { keywords: ["supper"], examples: null, minScore: 1 } }),
  ])
    api.add({ ...r, botId: bot.id });
  const ask = async (text) => {
    const before = api.messages(bot.id).length;
    api.sendToBot(bot.id, text);
    for (let i = 0; api.isBusy(bot.id) && i < 500; i++) await new Promise((r) => setTimeout(r, 10));
    const rows = api
      .messages(bot.id)
      .slice(before)
      .filter((m) => m.role === "assistant");
    assert.equal(rows.length, 1);
    return rows[0];
  };
  const answer = await ask("show lunch menu");
  assert.equal(answer.text, "Soup");
  assert.equal(answer.recipe.id, base.id);
  assert.equal(calls, 0);
  for (const meal of ["lunch", "dinner", "breakfast", "supper"]) {
    const before = calls;
    assert.equal((await ask("show " + meal + " menu")).text, "AI fallback");
    assert.equal(calls, before + 1);
  }
  assert.equal(api.get("broken").stats.failsInARow, 1);
  assert.equal(api.get("revoked").stats.runs, 0);
});

test("stopping a pending helper skips failure and AI", async (t) => {
  const bot = api.createBot({ name: "Stop", tools: { web: true }, providerId: "standin" });
  let calls = 0;
  t.mock.method(globalThis, "fetch", async () => {
    calls++;
    throw Error("unexpected");
  });
  const r = api.add(
    recipe("waiting", {
      botId: bot.id,
      tools: ["web_fetch"],
      hosts: ["allowed.test"],
      source:
        'await saveState("pending"); await suggestTask("Stopped", "test"); await notify("Stopped", "test"); return await fetchText("https://allowed.test");',
    }),
  );
  let started = false;
  t.mock.method(https, "request", () => {
    const req = new EventEmitter();
    req.end = () => {
      started = true;
      setImmediate(() => {
        api.stopCurrentTurn(bot.id);
        req.emit("error", Error("stopped"));
      });
    };
    return req;
  });
  api.sendToBot(bot.id, "show lunch menu");
  for (let i = 0; api.isBusy(bot.id) && i < 100; i++) await new Promise((r) => setTimeout(r, 10));
  assert.ok(started);
  assert.equal(api.scriptState.get()["recipe:waiting"], undefined);
  assert.ok(!api.eventsSince(0).some((e) => e.alert?.title === "Stopped"));
  assert.ok(
    !api
      .collection("todos", [])
      .get()
      .some((t) => t.title === "Stopped"),
  );
  assert.equal(api.isBusy(bot.id), false);
  assert.equal(api.get(r.id).stats.failsInARow, 0);
  assert.equal(calls, 0);
  assert.equal(api.messages(bot.id).filter((m) => m.role === "assistant").length, 0);
});

test("a successful run clears failures, cache hits still check access", async () => {
  const r = api.add(
    recipe("stateful", {
      source: 'await saveState("saved"); return typeof readFile;',
      tools: ["file_read"],
      freshness: { minutes: 5 },
      stats: { ...base.stats, failsInARow: 2 },
      needsRewrite: "empty answer",
    }),
  );
  assert.equal(await api.runRecipe(r, {}, ctx), "function");
  const saved = api.get(r.id);
  assert.equal(saved.stats.failsInARow, 0);
  assert.equal(saved.needsRewrite, undefined);
  assert.equal(await api.runRecipe(saved, {}, { ...ctx, canUse: () => false }), null);
  assert.match(await api.runRecipe(saved, {}, ctx), /Checked at/);
  assert.equal(api.scriptState.get()["recipe:stateful"], "saved");
  api.deleteBot(r.botId);
  assert.equal(api.scriptState.get()["recipe:stateful"], undefined);
});

test("100 eligible recipes, including an ambiguous pair", (t) => {
  const recipes = Array.from({ length: 100 }, (_, i) =>
    recipe(String(i), {
      match: { ...base.match, examples: ["show menu item " + i] },
    }),
  );
  const start = performance.now();
  for (let i = 0; i < 100; i++) assert.equal(api.findRecipe("show menu item " + i, recipes).recipe.id, String(i));
  t.diagnostic("Average ms per lookup: " + ((performance.now() - start) / 100).toFixed(2));
  recipes[1].match.examples = ["please show menu item 0"];
  assert.equal(api.findRecipe("show menu item 0", recipes)?.recipe.id, "0");
  recipes[1].match.examples = ["show menu item 0"];
  assert.equal(api.findRecipe("show menu item 0", recipes), null);
});

test("preserve roster lines, mask single lines and split secrets, leave quick answers unchanged", async () => {
  const answer = async (id, text) => api.runRecipe(api.add(recipe(id, { source: "return (await slots()).text" })), { text }, ctx);
  const roster = await answer("lines", "  Monday\n  Team A\nYour code is 123456\nTuesday  ");
  assert.match(roster, /^Monday\n  Team A\n\[hidden: .*\]\nTuesday$/);
  assert.doesNotMatch(roster, /123456/);
  assert.match(await answer("split", "Verification code\n123456"), /^\[hidden:/);
  assert.equal((await answer("limit", "x".repeat(2100))).length, 2000);
  assert.equal(api.safe("Monday\nTuesday", 100), "Monday Tuesday");
});

test("held changes are discarded on errors and timeout, validated at call time and committed in order", async (t) => {
  const observed = [];
  t.after(
    api.subscribe(({ type }) => {
      if (type === "alert" || type === "todos") observed.push([type, api.scriptState.get()["recipe:ordered"]]);
    }),
  );
  t.mock.method(https, "request", () => Object.assign(new EventEmitter(), { end() {} }));
  const setup =
    'await saveState("one"); await suggestTask("Check roster", "Monday"); await saveState("two"); await notify("Roster ready", "Monday");';
  for (const [id, ending] of [
    ["throw", 'throw Error("missing roster")'],
    ["timeout", 'return await fetchText("https://allowed.test");'],
    ["invalid", 'await suggestTask("", "invalid")'],
    ["notify-limit", 'for(let i=0;i<3;i++) await notify("extra","extra"); return "done"'],
    ["task-limit", 'for(let i=0;i<3;i++) await suggestTask("extra","extra"); return "done"'],
  ]) {
    const r = api.add(recipe(id, { source: setup + ending, tools: ["web_fetch"], hosts: ["allowed.test"] }));
    assert.equal(await api.runRecipe(r, {}, { ...ctx, limitMs: 100 }), null);
    assert.equal(api.scriptState.get()["recipe:" + id], undefined);
  }
  assert.deepEqual(observed, []);
  const r = api.add(recipe("ordered", { source: setup + "return await loadState();" }));
  assert.equal(await api.runRecipe(r, {}, ctx), "two");
  assert.deepEqual(observed, [
    ["todos", "one"],
    ["alert", "two"],
  ]);
  assert.equal(api.scriptState.get()["recipe:ordered"], "two");
});

test("checked time and cache day follow localParts even when settings differ", (t) => {
  const tz = process.env.TZ;
  const zone = api.settings().timeZone;
  t.after(() => {
    if (tz === undefined) delete process.env.TZ;
    else process.env.TZ = tz;
    api.updateSettings((s) => {
      s.timeZone = zone;
    });
  });
  process.env.TZ = "Australia/Sydney";
  api.updateSettings((s) => {
    s.timeZone = "UTC";
  });
  const r = recipe("timezone", { freshness: { minutes: 60 } });
  const at = Date.parse("2026-12-01T12:35:00Z");
  const afterMidnight = at + 30 * 60000;
  const local = api.localParts(new Date(at));
  assert.equal(local.hm, "23:35");
  assert.notEqual(local.ymd, api.localParts(new Date(afterMidnight)).ymd);
  api.fresh(r, {}, at).save("Checked");
  assert.match(api.fresh(r, {}, at).text, /Checked at 11:35 pm\./);
  assert.equal(api.fresh(r, {}, afterMidnight).text, undefined);
});

test("rewrite and log keep the actual error, capped and redacted", async () => {
  for (const [id, message] of [
    ["specific", "Missing column: Tuesday"],
    ["long", "x".repeat(220)],
    ["sensitive", "Your code is 123456"],
  ]) {
    const r = api.add(recipe(id, { source: "throw Error((await slots()).message)" }));
    assert.equal(await api.runRecipe(r, { message }, ctx), null);
    const reason = api.get(id).needsRewrite;
    const log = api.collection("process-log", []).get().at(-1);
    if (id === "sensitive") {
      assert.match(reason, /hidden/);
      assert.doesNotMatch(JSON.stringify([log, reason]), /123456/);
    } else {
      assert.equal(reason, message.slice(0, 160));
      assert.equal(log.detail, reason);
    }
  }
});
