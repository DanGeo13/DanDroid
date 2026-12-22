// Live activity, who did the work, and "Local AI only" (activity.ts, policy.ts, ui/src/activity.tsx, ui/src/follow.ts).
//  - Steps come only from real work: one per model call and one per tool call, nothing on a timer.
//  - Local AI only: everyday requests never reach an online AI, and there's no quiet fallback to one.
//  - Chat scrolling: the activity is in view straight after sending; reading back is respected; "Back to live activity".
// The browser part runs only where Playwright is installed (it is skipped, not failed, elsewhere).
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { fakeModel, startEngine, useModel, wait } from "./_engine.mjs";
import { load } from "./_load.mjs";

let chromium = null;
try {
  chromium = createRequire(import.meta.url)("playwright").chromium;
} catch {}

const root = new URL("../../", import.meta.url).pathname;
const read = (p) => fs.readFileSync(path.join(root, p), "utf8");
const DONE = ["completed", "failed", "cancelled", "blocked"];

test("live activity: a step per real model call and tool call, ended with the reply it produced", { timeout: 60000 }, async () => {
  const model = await fakeModel((body, n) => (n === 1 ? { tool: "chat_search", args: { query: "dentist" } } : { text: "Found nothing about the dentist." }));
  const e = await startEngine();
  try {
    await useModel(e, model.url);
    const bot = (await e.call("/api/state")).data.bots[0];
    await e.call(`/api/bots/${bot.id}/messages`, "POST", { text: "When is the dentist?" });
    const task = await e.until(async () => {
      const t = (await e.call(`/api/live-activity?botId=${bot.id}`)).data.at(-1);
      return t && DONE.includes(t.status) ? t : null;
    }, "task finished", 20000);
    assert.equal(task.status, "completed");
    assert.equal(task.title, "When is the dentist?");
    const models = task.steps.filter((s) => s.stage === "understand" || s.stage === "respond");
    const tools = task.steps.filter((s) => s.capability === "database");
    assert.equal(models.length, model.seen.length, "exactly one step per model call");
    assert.equal(tools.length, 1, "exactly one step for the one tool call");
    assert.equal(task.steps.length, models.length + tools.length, "no step that didn't come from real work");
    assert.equal(tools[0].summary, "Looking back through your chats");
    assert.ok(models.every((s) => s.provider === "local-model"), "the stand-in model runs on this machine");
    assert.deepEqual(task.providers.sort(), ["local-model", "native"]);
    assert.ok(task.steps.every((s) => s.status === "completed" && s.endedAt));
    const last = (await e.call(`/api/bots/${bot.id}/messages`)).data.filter((m) => m.role === "assistant").at(-1);
    assert.equal(task.replyId, last.id, "the finished task points at its reply");
    assert.equal((await e.call(`/api/live-activity/task/${task.id}`)).data.id, task.id);
    // Nothing in a step carries the model's prompt or the tool's raw output.
    assert.doesNotMatch(JSON.stringify(task), /Found nothing about the dentist|You are /);
  } finally {
    await e.stop().catch(() => {});
    model.close();
  }
});

test("live activity: a task left running when DanDroid stopped isn't shown as running for ever", { timeout: 60000 }, async () => {
  const model = await fakeModel(() => ({ chunks: ["Thinking ", "slowly"], chunkDelay: 4000 }));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "md-act-"));
  let e = await startEngine({ dir });
  try {
    await useModel(e, model.url);
    const bot = (await e.call("/api/state")).data.bots[0];
    await e.call(`/api/bots/${bot.id}/messages`, "POST", { text: "Take your time" });
    await e.until(async () => (await e.call(`/api/live-activity?botId=${bot.id}`)).data.at(-1)?.status === "running", "task running");
    await wait(1200); // the store writes within a second
    await e.kill();
    e = await startEngine({ dir });
    const t = (await e.call(`/api/live-activity?botId=${bot.id}`)).data.at(-1);
    assert.equal(t.status, "cancelled");
    assert.ok(t.steps.every((s) => DONE.includes(s.status)));
  } finally {
    await e.stop().catch(() => {});
    model.close();
  }
});

test("Local AI only: an everyday request is answered by the AI on this device, never the online one", { timeout: 60000 }, async () => {
  const model = await fakeModel(() => ({ text: "Answered locally." }));
  const e = await startEngine();
  try {
    await useModel(e, model.url);
    // The bot's own AI is an online service (it can't be reached here, so any attempt would show as an error).
    await e.call("/api/settings/providers/openrouter", "PUT", { enabled: true, baseUrl: "http://remote-ai.invalid/v1", defaultModel: "x" });
    await e.call("/api/settings/general", "PUT", { defaultProvider: "openrouter" });
    const on = (await e.call("/api/policy", "PUT", { localOnly: true })).data;
    assert.equal(on.localOnly, true);
    const bot = (await e.call("/api/state")).data.bots[0];
    await e.call(`/api/bots/${bot.id}/messages`, "POST", { text: "What's for dinner?" });
    const task = await e.until(async () => {
      const t = (await e.call(`/api/live-activity?botId=${bot.id}`)).data.at(-1);
      return t && DONE.includes(t.status) ? t : null;
    }, "task finished", 20000);
    assert.equal(task.status, "completed");
    assert.deepEqual(task.providers, ["local-model"]);
    const reply = (await e.call(`/api/bots/${bot.id}/messages`)).data.filter((m) => m.role === "assistant").at(-1);
    assert.equal(reply.text, "Answered locally.");
    const usage = (await e.call("/api/policy")).data.usage;
    assert.equal(usage["remote-ai"] ?? 0, 0, "no online AI call was made");
  } finally {
    await e.stop().catch(() => {});
    model.close();
  }
});

test("Local AI only: with no AI on this device the request stops with a clear message instead of going online", { timeout: 60000 }, async () => {
  const e = await startEngine();
  try {
    await e.call("/api/settings/providers/openrouter", "PUT", { enabled: true, baseUrl: "http://remote-ai.invalid/v1", defaultModel: "x" });
    await e.call("/api/settings/general", "PUT", { defaultProvider: "openrouter" });
    await e.call("/api/policy", "PUT", { localOnly: true });
    const bot = (await e.call("/api/state")).data.bots[0];
    await e.call(`/api/bots/${bot.id}/messages`, "POST", { text: "Summarise my week" });
    const task = await e.until(async () => {
      const t = (await e.call(`/api/live-activity?botId=${bot.id}`)).data.at(-1);
      return t && DONE.includes(t.status) ? t : null;
    }, "task finished", 20000);
    assert.equal(task.status, "blocked");
    assert.ok(task.steps.some((s) => s.status === "input" && s.capability === "security"), "says it needs the person");
    const reply = (await e.call(`/api/bots/${bot.id}/messages`)).data.filter((m) => m.role === "assistant").at(-1);
    assert.match(reply.text, /Local AI only is on/);
    assert.doesNotMatch(reply.text, /remote-ai\.invalid|ENOTFOUND|fetch failed/, "it never tried the online AI");
    const usage = (await e.call("/api/policy")).data.usage;
    assert.equal(usage["remote-ai"] ?? 0, 0);
    assert.ok(usage.blocked >= 1, "the refusal is counted");
  } finally {
    await e.stop().catch(() => {});
  }
});

test("policy: online AI is refused for everyday work only, and own devices count as local", async () => {
  process.env.MAUSDROID_DATA_DIR ??= fs.mkdtempSync(path.join(os.tmpdir(), "md-pol-"));
  const p = await load("src/policy.ts");
  for (const u of ["http://127.0.0.1:8080/v1", "http://localhost:11434/v1", "http://100.101.2.3:11434/v1", "http://pc.tail1234.ts.net/v1", "http://192.168.1.20/v1"]) assert.ok(p.isOwnDevice(u), u);
  for (const u of ["https://api.openai.com/v1", "https://openrouter.ai/api/v1", "http://100.200.1.1/v1", undefined, "not a url"]) assert.ok(!p.isOwnDevice(u), String(u));
  const chatgpt = { id: "chatgpt", label: "ChatGPT", kind: "subscription", subId: "chatgpt", enabled: true };
  assert.equal(p.providerClass(chatgpt, "operational"), "remote-ai");
  assert.equal(p.providerClass(chatgpt, "development"), "codex-dev", "building DanDroid uses ChatGPT");
  assert.equal(p.domainForSource("improvement"), "development");
  for (const src of ["you", "routine", "call", undefined]) assert.equal(p.domainForSource(src), "operational");
});

test("policy enforcement: every online-AI call in the engine passes the Local AI only check first", () => {
  // Only these files may talk to an AI program or API directly. models.ts is the Settings connection check
  // (setup); intelligence/lifecycle.ts talks only to the phone's own model runner; agent.ts holds the guarded paths.
  // decision/decide.ts runs the same check before its read-only, one-letter call with no tools.
  const allowed = new Set(["agent.ts", "models.ts", "intelligence/lifecycle.ts", "decision/decide.ts"]);
  const src = path.join(root, "engine/src");
  const walk = (d) => fs.readdirSync(d, { withFileTypes: true }).flatMap((x) => (x.isDirectory() ? walk(path.join(d, x.name)) : x.name.endsWith(".ts") ? [path.join(d, x.name)] : []));
  for (const f of walk(src)) {
    const rel = path.relative(src, f);
    if (rel.startsWith("providers/")) continue;
    const text = fs.readFileSync(f, "utf8");
    if (/import \{[^}]*\b(runCli|anthropicTurn|openaiTurn)\b[^}]*\} from "[./]+providers\//.test(text)) assert.ok(allowed.has(rel), `${rel} calls an AI directly; route it through agent.ts so Local AI only applies`);
  }
  assert.doesNotMatch(read("engine/src/intelligence/lifecycle.ts"), /runCli\(|anthropicTurn\(/, "the specialists use only the local runner");
  assert.match(read("engine/src/intelligence/lifecycle.ts"), /http:\/\/127\.0\.0\.1:\$\{port\}\/v1/, "…on this phone");
  // In agent.ts, each function that calls an AI either checks first or is only reached through one that does.
  const agent = read("engine/src/agent.ts");
  const fns = agent.split(/\n(?=(?:export )?(?:async )?function )/);
  const inner = new Set(["modelTurnInner", "runCliTurnInner"]);
  for (const fn of fns) {
    const name = /function (\w+)/.exec(fn)?.[1];
    if (!/runCli\(|anthropicTurn\(|openaiTurn\(/.test(fn)) continue;
    if (inner.has(name)) continue;
    assert.match(fn, /checkInference\(/, `${name} calls an AI without the Local AI only check`);
  }
  for (const name of inner) {
    const callers = fns.filter((fn) => fn.includes(`${name}(`) && !new RegExp(`function ${name}\\b`).test(fn));
    assert.ok(callers.length >= 1);
    for (const fn of callers) assert.match(fn, /checkInference\(/, `${name} is reached without the check`);
  }
});

test("live activity UI: events build the stream in order, and every capability has a pictogram and a spoken name", async () => {
  const ui = await load("../ui/src/activity.tsx");
  const task = { id: "t1", botId: "b", title: "x", at: "", status: "running", providers: [] };
  let tasks = ui.applyActivity([], { task });
  tasks = ui.applyActivity(tasks, { task, step: { id: "s1", taskId: "t1", status: "running", summary: "Checking upcoming calendar events" } });
  tasks = ui.applyActivity(tasks, { task, step: { id: "s2", taskId: "t1", status: "running", summary: "Reading transportnsw.info" } });
  tasks = ui.applyActivity(tasks, { task, step: { id: "s1", taskId: "t1", status: "completed", summary: "Checking upcoming calendar events" } });
  tasks = ui.applyActivity(tasks, { task: { ...task, status: "completed", replyId: "m1" } });
  assert.equal(tasks.length, 1);
  assert.deepEqual(tasks[0].steps.map((s) => [s.id, s.status]), [["s1", "completed"], ["s2", "running"]]);
  assert.equal(tasks[0].status, "completed");
  assert.equal(tasks[0].replyId, "m1");
  const caps = [...read("engine/src/activity.ts").match(/export type Capability =([\s\S]*?);/)[1].matchAll(/"([a-z-]+)"/g)].map((m) => m[1]);
  assert.ok(caps.length >= 26);
  for (const c of caps) {
    assert.ok(ui.CAPABILITY[c], `no pictogram for ${c}`);
    assert.ok(ui.CAPABILITY[c][1].length > 2, `no spoken name for ${c}`);
  }
  // No timers in the stream: it only moves when the engine says something happened.
  assert.doesNotMatch(read("ui/src/activity.tsx"), /setInterval|setTimeout/);
  assert.doesNotMatch(read("engine/src/activity.ts"), /setInterval|setTimeout/);
});

test("tool descriptions use real sources and never expose inputs beyond a search or a website's name", async () => {
  process.env.MAUSDROID_DATA_DIR ??= fs.mkdtempSync(path.join(os.tmpdir(), "md-act2-"));
  const a = await load("src/activity.ts");
  assert.equal(a.describeTool("web_fetch", { url: "https://www.transportnsw.info/trip?x=secret" }).summary, "Reading transportnsw.info");
  assert.equal(a.describeTool("web_search", { query: "train delays Parramatta" }).summary, 'Searching the web for "train delays Parramatta"');
  assert.equal(a.describeTool("calendar_list", {}).capability, "calendar");
  assert.equal(a.describeTool("upcoming_bills", {}).capability, "finance");
  assert.equal(a.describeTool("composio__GMAIL_FETCH_EMAILS", { q: "x" }).source, "Gmail");
  assert.equal(a.describeTool("playbook_read", {}).summary, "Reading your saved preferences");
  const odd = a.describeTool("some_new_tool", { password: "hunter2" });
  assert.equal(odd.summary, "Using some new tool");
  assert.doesNotMatch(JSON.stringify(odd), /hunter2/);
});

test("chat scrolling: activity in view after sending, reading back respected, Back to live activity, keyboard", { skip: !chromium && "Playwright not installed", timeout: 120000 }, async () => {
  let slow = false;
  const long = Array.from({ length: 6 }, (_, i) => `Paragraph ${i + 1}: ${"words to make this reply tall ".repeat(6)}`).join("\n\n");
  const model = await fakeModel(async () => (slow ? { chunks: ["Here ", "is ", "the ", "answer."], chunkDelay: 1500, delay: 2500 } : { text: long }));
  const e = await startEngine();
  const browser = await chromium.launch();
  try {
    await useModel(e, model.url);
    await e.call("/api/settings/general", "PUT", { onboardingDone: true });
    const bot = (await e.call("/api/state")).data.bots[0];
    for (let i = 0; i < 6; i++) {
      await e.call(`/api/bots/${bot.id}/messages`, "POST", { text: `Question ${i + 1}` });
      await e.until(async () => (await e.call(`/api/bots/${bot.id}/messages`)).data.filter((m) => m.role === "assistant" && m.status === "done").length >= i + 1, "reply");
    }
    const page = await browser.newPage({ viewport: { width: 380, height: 700 } });
    const errors = [];
    page.on("pageerror", (err) => errors.push(err.message));
    await page.goto(`${e.base}/?t=t`);
    await page.locator(".row", { hasText: bot.name }).first().click();
    await page.waitForSelector(".composer textarea");
    await page.waitForTimeout(400);
    const gap = () => page.$eval(".messages", (el) => el.scrollHeight - el.scrollTop - el.clientHeight);
    assert.ok((await gap()) <= 2, "the chat opens at its latest message");

    // Send: the activity (dots, or the live steps) is on screen at once, above the composer, without scrolling.
    slow = true;
    await page.fill(".composer textarea", "One more question");
    await page.click(".composer .send[aria-label=Send]");
    await page.waitForSelector(".messages .typing, .messages .act.live", { timeout: 5000 });
    await page.waitForTimeout(300);
    const box = await page.evaluate(() => {
      const el = document.querySelector(".messages .act.live") ?? document.querySelector(".messages .typing");
      const list = document.querySelector(".messages").getBoundingClientRect();
      const r = el.getBoundingClientRect();
      const comp = document.querySelector(".composer").getBoundingClientRect();
      return { top: r.top, bottom: r.bottom, listTop: list.top, listBottom: list.bottom, composerTop: comp.top };
    });
    assert.ok(box.top >= box.listTop && box.bottom <= box.listBottom + 1, `activity is in view (${JSON.stringify(box)})`);
    assert.ok(box.bottom <= box.composerTop + 1, "not hidden behind the composer");

    // The live steps arrive from real events (the model call), not from a timer.
    await page.waitForSelector(".messages .act.live .act-step", { timeout: 5000 });
    assert.match(await page.textContent(".act.live"), /Understanding your request/);
    await page.waitForTimeout(200);
    assert.ok((await gap()) <= 2, "still following as the stream grows");

    // Reading back: scroll up, and new words don't drag the person down.
    await page.$eval(".messages", (el) => el.scrollBy(0, -600));
    await page.waitForTimeout(150);
    const held = await page.$eval(".messages", (el) => el.scrollTop);
    await page.waitForSelector(".to-live", { timeout: 3000 });
    assert.match(await page.textContent(".to-live"), /Back to (live activity|latest)/);
    await page.waitForTimeout(3500); // streamed words arrive meanwhile
    const after = await page.$eval(".messages", (el) => el.scrollTop);
    assert.ok(Math.abs(after - held) <= 2, `scroll position kept while reading (${held} → ${after})`);

    // Back to live activity returns to the end and follows again.
    await page.click(".to-live");
    await page.waitForTimeout(700);
    assert.ok((await gap()) <= 2, "back at the end");
    assert.equal(await page.$(".to-live"), null);

    // The keyboard opening (the page gets shorter) keeps the end in view.
    await page.setViewportSize({ width: 380, height: 420 });
    await page.waitForTimeout(300);
    assert.ok((await gap()) <= 2, "still at the end with the keyboard open");
    await page.setViewportSize({ width: 380, height: 700 });
    await page.waitForTimeout(300);
    assert.ok((await gap()) <= 2, "and when it closes");

    // When the reply has finished, "How this was done" sits under it with the real steps.
    await page.waitForSelector(".act.done-task .act-toggle", { timeout: 15000 });
    await page.click(".act.done-task .act-toggle");
    assert.match(await page.textContent(".act.done-task"), /Done with/);

    // A long reply after sending: the screen holds at the START of the reply, not its end (no scrolling up to read it).
    slow = false;
    const before = (await e.call(`/api/bots/${bot.id}/messages`)).data.filter((m) => m.role === "assistant" && m.status === "done").length;
    await page.fill(".composer textarea", "A long answer please");
    await page.click(".composer .send[aria-label=Send]");
    await e.until(async () => (await e.call(`/api/bots/${bot.id}/messages`)).data.filter((m) => m.role === "assistant" && m.status === "done").length > before, "long reply");
    await page.waitForTimeout(800);
    const start = await page.evaluate(() => {
      const list = document.querySelector(".messages").getBoundingClientRect();
      const replies = [...document.querySelectorAll(".msg-list > .msg:not(.mine)")];
      const r = replies[replies.length - 1].getBoundingClientRect();
      return { top: r.top, listTop: list.top, listBottom: list.bottom };
    });
    assert.ok(start.top >= start.listTop - 1 && start.top < start.listBottom, `the reply's first line is on screen (${JSON.stringify(start)})`);

    // At the end, new content is followed; one touch stops all automatic scrolling.
    await page.$eval(".messages", (el) => { el.scrollTop = el.scrollHeight; });
    await page.waitForTimeout(150);
    const grow = () => page.$eval(".msg-list", (el) => { const d = document.createElement("div"); d.style.height = "500px"; el.appendChild(d); });
    await grow();
    await page.waitForTimeout(300);
    assert.ok((await gap()) <= 2, "follows new content while at the end");
    await page.$eval(".messages", (el) => el.dispatchEvent(new Event("touchstart")));
    const touched = await page.$eval(".messages", (el) => el.scrollTop);
    await grow();
    await page.waitForTimeout(300);
    assert.equal(await page.$eval(".messages", (el) => el.scrollTop), touched, "a touch stops the scrolling");
    await page.waitForSelector(".to-live", { timeout: 3000 });
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
    await e.stop().catch(() => {});
    model.close();
  }
});
