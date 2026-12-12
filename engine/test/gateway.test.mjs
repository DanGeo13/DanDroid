// The one-tool gateway (gateway.ts): discovery, validation, chaining, parallel steps, retries, cancellation,
// saved workflows, recovery after a restart, approvals and duplicate prevention. Fake tools only.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { load } from "./_load.mjs";

process.env.MAUSDROID_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "md-gw-"));
const gw = await load("src/gateway.ts");

const obj = (props, required = []) => ({ type: "object", properties: props, required });
const s = (d) => ({ type: "string", description: d });
const spec = (name, description, inputSchema = obj({})) => ({ spec: { name, description, inputSchema } });

/** A toolbox like the real one: email, calendar, tasks, web, plus filler so search has to choose. */
function toolbox() {
  return [
    { ...spec("gmail_search", "Search the person's email (Gmail) with a query; returns matching messages with id, from, subject, snippet.", obj({ query: s("Gmail search"), max: { type: "number" } }, ["query"])), group: "apps" },
    { ...spec("gmail_read", "Read one email message in full by its id.", obj({ id: s("Message id") }, ["id"])), group: "apps" },
    { ...spec("calendar_list", "List calendar events between two dates.", obj({ from: s("Start date"), to: s("End date") }, ["from"])), group: "calendar" },
    { ...spec("calendar_create", "Create a calendar event or reminder.", obj({ title: s("Title"), date: s("Date"), allDay: { type: "boolean" } }, ["title", "date"])), group: "calendar", risk: () => "Add to your calendar" },
    { ...spec("task_add", "Add a task to the person's Tasks list.", obj({ title: s("Task"), important: { type: "boolean" } }, ["title"])), group: "core" },
    { ...spec("web_fetch", "Fetch a web page and return its text.", obj({ url: s("URL") }, ["url"])), group: "web" },
    { ...spec("weather_now", "Weather and warnings for a place.", obj({ place: s("Place") })), group: "core" },
    ...Array.from({ length: 90 }, (_, i) => spec(`filler_tool_${i}`, `Does internal thing number ${i} for the improver and diagnostics.`, obj({ a: s("x"), b: s("y") }))),
  ];
}

function harness(behaviour = {}) {
  const calls = [];
  const tools = toolbox();
  const run = async (t, input) => {
    calls.push({ name: t.spec.name, input, at: Date.now() });
    const f = behaviour[t.spec.name];
    if (f) return f(input, calls);
    return { text: `${t.spec.name} ok` };
  };
  return { calls, ctx: { botId: "bot1", tools, run, timeoutMs: 2000 } };
}

test("the AI sees one small tool instead of the whole toolbox", () => {
  const all = toolbox().map((t) => t.spec);
  const before = gw.tokensOf(all);
  const after = gw.tokensOf(gw.GATEWAY_SPEC);
  assert.ok(after < 450, `gateway definition ${after} tokens`);
  assert.ok(after < before / 10, `${before} → ${after} tokens`);
});

test("discover: plain words find the right tools, compactly, with required args marked", () => {
  const { ctx } = harness();
  const top = (q) => gw.discover(ctx.tools, q).map((e) => e.name);
  assert.equal(top("search my email for bills")[0], "gmail_search");
  assert.ok(top("add a reminder to my calendar").slice(0, 2).includes("calendar_create"));
  assert.equal(top("todo")[0], "task_add", "synonyms: todo → task");
  assert.equal(top("weather_now")[0], "weather_now", "an exact name comes first");
  const line = gw.describeEntry(gw.discover(ctx.tools, "calendar create")[0]);
  assert.match(line, /^calendar_create\(title\*, date\*, allDay\) — Create a calendar event or reminder\. \[may ask the person first\]$/);
  assert.equal(gw.discover(ctx.tools, "zzqx").length, 0);
});

test("execute: arguments are checked first; unambiguous mistakes are fixed; unknown tools get suggestions", async () => {
  const { ctx, calls } = harness();
  let r = await gw.handle(ctx, { action: "execute", tool: "gmail_search", args: {} });
  assert.ok(r.isError);
  assert.match(r.text, /query is required.*Expected: query\*, max/);
  assert.equal(calls.length, 0, "nothing ran");
  r = await gw.handle(ctx, { action: "execute", tool: "gmail_search", args: { query: "bill", max: "5" } });
  assert.ok(!r.isError);
  assert.equal(calls[0].input.max, 5, '"5" became 5');
  r = await gw.handle(ctx, { action: "execute", tool: "gmail_find", args: {} });
  assert.match(r.text, /no tool called gmail_find.*Did you mean: gmail/);
});

test("permissions: every call goes through the normal runner, and a refusal stops the step", async () => {
  const { ctx, calls } = harness({ calendar_create: () => ({ text: "The person declined this action.", isError: true }) });
  const r = await gw.handle(ctx, { action: "workflow", steps: [{ id: "a", tool: "calendar_create", args: { title: "Rates", date: "2026-12-20" } }, { id: "b", tool: "task_add", args: { title: "after {{a}}" }, after: ["a"] }] });
  assert.match(r.text, /a calendar_create: failed — The person declined/);
  assert.match(r.text, /b task_add: skipped/);
  assert.deepEqual(calls.map((c) => c.name), ["calendar_create"], "no other path around the runner");
});

test("workflow: dependencies, parallel independent steps, results passed along, conditions", async () => {
  const { ctx, calls } = harness({
    gmail_search: async () => (await new Promise((r) => setTimeout(r, 150)), { text: JSON.stringify({ messages: [{ id: "m1", subject: "Water bill due 20 Dec", etag: "zzz" }] }) }),
    calendar_list: async () => (await new Promise((r) => setTimeout(r, 150)), { text: "[]" }),
    gmail_read: (i) => ({ text: `Body of ${i.id}: due 2026-12-20, $84.10` }),
  });
  const t0 = Date.now();
  const r = await gw.handle(ctx, {
    action: "workflow",
    steps: [
      { id: "mail", tool: "gmail_search", args: { query: "bill" } },
      { id: "cal", tool: "calendar_list", args: { from: "2026-12-12" } },
      { id: "read", tool: "gmail_read", args: { id: "{{mail.messages.0.id}}" } },
      { id: "add", tool: "calendar_create", args: { title: "Pay: {{mail.messages.0.subject}}", date: "2026-12-20" }, after: ["read"], if: { step: "cal", empty: true } },
      { id: "never", tool: "task_add", args: { title: "x" }, if: { step: "cal", has: "Water bill" } },
    ],
  });
  const ms = Date.now() - t0;
  assert.ok(!r.isError, r.text);
  assert.ok(ms < 290, `independent steps ran together (${ms} ms, each takes 150)`);
  assert.equal(calls.find((c) => c.name === "gmail_read").input.id, "m1");
  assert.equal(calls.find((c) => c.name === "calendar_create").input.title, "Pay: Water bill due 20 Dec");
  assert.match(r.text, /never task_add: skipped — skipped: its condition wasn't met/);
  assert.ok(!r.text.includes("etag"), "noise fields dropped from results");
});

test("workflow: bad plans are refused plainly; transient failures retry twice; a hard failure doesn't", async () => {
  const { ctx, calls } = harness({
    web_fetch: (_i, all) => (all.filter((c) => c.name === "web_fetch").length < 3 ? { text: "HTTP 503 temporarily unavailable", isError: true } : { text: "page" }),
    weather_now: () => ({ text: "No such place", isError: true }),
  });
  assert.match((await gw.handle(ctx, { action: "workflow", steps: [{ id: "a", tool: "x", after: ["b"] }, { id: "b", tool: "y", after: ["a"] }] })).text, /loop/);
  assert.match((await gw.handle(ctx, { action: "workflow", steps: [{ id: "a", tool: "x", args: { q: "{{zz}}" } }] })).text, /uses zz, which isn't a step/);
  const r = await gw.handle(ctx, { action: "workflow", steps: [{ id: "w", tool: "web_fetch", args: { url: "https://x" } }, { id: "p", tool: "weather_now", args: { place: "Nowhere" } }] });
  assert.match(r.text, /w web_fetch: done \(3 tries\)/);
  assert.match(r.text, /p weather_now: failed — No such place/);
  assert.equal(calls.filter((c) => c.name === "weather_now").length, 1);
});

test("saved workflows: the same objective replays without planning; numbers are parameters; changed tools invalidate it", async () => {
  const { ctx, calls } = harness();
  const objective = "remind me about the water bill on 2026-12-20";
  let r = await gw.handle(ctx, { action: "workflow", objective, steps: [{ id: "c", tool: "calendar_create", args: { title: "Water bill", date: "2026-12-20" } }] });
  assert.match(r.text, /done/);
  // Same kind of task, different date: the saved workflow is reused with the new date.
  r = await gw.handle(ctx, { action: "workflow", objective: "remind me about the water bill on 2027-01-15" });
  assert.match(r.text, /reused a saved workflow/);
  assert.equal(calls.at(-1).input.date, "2027-01-15");
  assert.equal(gw.listTemplates()[0].uses, 1);
  // The calendar tool's schema changed: no blind replay.
  const changed = { ...ctx, tools: ctx.tools.map((t) => (t.spec.name === "calendar_create" ? { ...t, spec: { ...t.spec, inputSchema: obj({ title: s("t"), when: s("w") }, ["title", "when"]) } } : t)) };
  r = await gw.handle(changed, { action: "workflow", objective: "remind me about the water bill on 2027-02-01" });
  assert.match(r.text, /changed tools since it was saved/);
  assert.equal(calls.length, 2, "nothing ran");
  // Never seen: suggestions, not guesses.
  r = await gw.handle(ctx, { action: "workflow", objective: "summarise this week's school newsletters" });
  assert.match(r.text, /No saved workflow for this yet/);
});

test("duplicate changes within 10 minutes aren't repeated; reads always run", async () => {
  const { ctx, calls } = harness();
  await gw.handle(ctx, { action: "execute", tool: "task_add", args: { title: "Call the plumber" } });
  const again = await gw.handle(ctx, { action: "execute", tool: "task_add", args: { title: "Call the plumber" } });
  assert.match(again.text, /Already done .* not repeated/);
  await gw.handle(ctx, { action: "execute", tool: "gmail_search", args: { query: "a" } });
  await gw.handle(ctx, { action: "execute", tool: "gmail_search", args: { query: "a" } });
  assert.deepEqual(calls.map((c) => c.name), ["task_add", "gmail_search", "gmail_search"]);
});

test("long results stay on the phone by reference; the AI gets a short version", async () => {
  const { ctx } = harness({ web_fetch: () => ({ text: "word ".repeat(2000) }) });
  const r = await gw.handle(ctx, { action: "execute", tool: "web_fetch", args: { url: "https://x" } });
  const ref = /status id=(r_\w+)/.exec(r.text)[1];
  assert.ok(r.text.length < 1700);
  const full = await gw.handle(ctx, { action: "status", id: ref });
  assert.ok(full.text.length > 6000 - 10);
});

test("cancel stops new steps; steps already running finish", async () => {
  let release;
  const gate = new Promise((r) => (release = r));
  const { ctx, calls } = harness({ gmail_search: async () => (await gate, { text: "[]" }) });
  const running = gw.handle(ctx, { action: "workflow", steps: [{ id: "a", tool: "gmail_search", args: { query: "x" } }, { id: "b", tool: "task_add", args: { title: "y" }, after: ["a"] }] });
  await new Promise((r) => setTimeout(r, 50));
  const st = await gw.handle(ctx, { action: "status" });
  const id = /Workflow (wf_\w+) running/.exec(st.text)[1];
  assert.match((await gw.handle(ctx, { action: "status", id, cancel: true })).text, /Stopping/);
  release();
  const r = await running;
  assert.match(r.text, /cancelled/);
  assert.ok(!calls.some((c) => c.name === "task_add"));

});

test("after a restart, finished steps are kept and a step that was mid-way is never re-run", async () => {
  // DanDroid stopped while step b (a calendar change) was running: a fresh engine starts on that saved state.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "md-gw2-"));
  const steps = [{ id: "a", tool: "gmail_search", args: { query: "x" } }, { id: "b", tool: "calendar_create", args: { title: "t", date: "2026-12-20" }, after: ["a"] }, { id: "c", tool: "task_add", args: { title: "z" }, after: ["a"] }];
  fs.writeFileSync(path.join(dir, "gateway-workflows.json"), JSON.stringify([{ id: "wf_saved", botId: "bot1", steps, state: { a: { status: "done", text: "[]", tries: 1, device: "p" }, b: { status: "running", tries: 1, device: "p" }, c: { status: "waiting", tries: 0, device: "p" } }, status: "running", startedAt: new Date().toISOString() }]));
  process.env.MAUSDROID_DATA_DIR = dir;
  const fresh = await load("src/gateway.ts");
  fresh.markInterrupted();
  assert.equal(fresh.getWorkflow("wf_saved").status, "interrupted");
  const { ctx, calls } = harness();
  const r = await fresh.handle(ctx, { action: "workflow", id: "wf_saved" });
  assert.deepEqual(calls.map((c) => c.name), ["task_add"], "only the step that never started ran");
  assert.match(r.text, /b calendar_create: skipped/);
  assert.match(r.text, /weren't repeated/);
  assert.equal(fresh.getWorkflow("wf_saved").state.a.status, "done");
});
