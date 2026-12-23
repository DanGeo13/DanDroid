// Free AI first (free-ai.ts): what goes to Groq and OpenRouter, how small it is, and when ChatGPT does it instead.
// Stand-in Groq, OpenRouter and ChatGPT; the real engine in between.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { startEngine, wait } from "./_engine.mjs";
import { load } from "./_load.mjs";

const m = await load("test/_free-ai-entry.ts");
const suits = (text, o = {}) => m.suitsFree({ text, surface: "chat", attachments: 0, ...o });

test("everyday requests suit a free model; private, hard or acting ones stay with ChatGPT", () => {
  const free = {
    "Write a limerick about magpies": [], "Explain how tides work": [], "What does serendipity mean?": [], "Give me five ideas for a rainy weekend": [],
    "What should I cook for dinner tonight?": [], "Translate good morning into Italian": [],
    "Who won the cricket last night?": ["web_search", "web_fetch"], "What time does Bunnings close today?": ["web_search", "web_fetch"], "How long do eggs keep in the fridge?": ["web_search", "web_fetch"],
    "Do I need an umbrella on Friday?": ["weather_forecast", "weather_warnings"], "Am I free on Thursday afternoon?": ["calendar_day", "calendar_list", "weather_forecast"], "What are my tasks for today": ["task_list"],
  };
  for (const [q, tools] of Object.entries(free)) assert.deepEqual(suits(q)?.tools, tools, q);
  for (const q of [
    "Summarise my unread emails", "What did Sam say in his message?", "Reply to the principal", "Send Sam the address", "Remind me at 5 to call Mum", "Add milk to my shopping list",
    "Compare three ways to plan a term of Year 5 maths and recommend one", "Fix the error in this formula", "Write a Python script that sorts files", "Research the best heat pump and recommend one",
    "Buy me a coffee machine", "Read the attached PDF", "Remember that Alex is vegetarian", "What is my wifi password", "Turn off quiet hours", "How is my superannuation doing?",
    "Take your time and explain how tides work", "Ask ChatGPT to explain tides", "When is the next train to Central?", "Book a table for two", "hmm", "",
  ]) assert.equal(suits(q), null, q);
  assert.equal(suits("Write a limerick", { attachments: 1 }), null);
  assert.equal(suits("What time does Bunnings close today?", { routineId: "rt_1" }), null);
});

test("OpenRouter only gets requests that say nothing personal", () => {
  for (const q of ["Write a limerick about magpies", "Explain how tides work"]) assert.equal(suits(q).standsAlone, true, q);
  for (const q of ["Write a birthday message for Sam", "Write a report comment for a student who is shy", "Explain anxiety medication", "Am I free on Thursday?", "Who won the cricket last night?", "Draft a note to alex@example.com", "Suggest a name for my dog"]) assert.notEqual(suits(q)?.standsAlone, true, q);
});

test("a follow-up stays with the AI that gave the answer; asking again gets ChatGPT", () => {
  const prev = { free: true, ago: 60_000, asked: "Write a limerick about magpies" };
  assert.equal(suits("make it shorter", { previous: prev })?.followUp, true);
  assert.equal(suits("make it shorter", { previous: { ...prev, free: false } }), null);
  assert.equal(suits("make it shorter"), null);
  assert.equal(suits("write a limerick about magpies", { previous: prev }), null, "the same again: the first wasn't good enough");
  assert.ok(suits("write a limerick about magpies", { previous: { ...prev, ago: 3600_000 } }));
});

test("small talk on a call gets a quick free answer, unless it's in the middle of something with ChatGPT", () => {
  const call = (t, previous) => suits(t, { surface: "voice-call", previous });
  assert.deepEqual(call("Good morning to you")?.tools, []);
  assert.equal(suits("Good morning to you"), null, "typed: as before");
  assert.equal(call("Yes please", { free: false, ago: 20_000, asked: "Can you find a plumber?" }), null);
  assert.equal(call("Yes please", { free: true, ago: 20_000, asked: "Tell me a joke" })?.followUp, true, "it's told what was said before");
  for (const q of ["Send Sam the address", "Summarise my unread emails", "Book a table for two"]) assert.equal(call(q), null, q);
});

test("a question on a call is answered by the free AI, not ChatGPT", { timeout: 60000 }, async () => {
  const t = await setup(() => ({ text: "Tides are the sea following the moon." }));
  try {
    const c = (await t.e.call("/api/calls/start", "POST", { botId: t.bot.id })).data;
    await t.e.call(`/api/calls/${c.id}/run`, "POST", {});
    await t.e.call(`/api/calls/${c.id}/typed`, "POST", { text: "Explain how tides work" });
    await t.e.until(async () => t.groq.seen.length, "asked Groq");
    const reply = await t.e.until(async () => ((x) => x.messages ?? x)((await t.e.call(`/api/bots/${t.bot.id}/messages`)).data).filter((x) => x.role === "assistant" && x.text).at(-1), "answered");
    assert.match(reply.text, /following the moon/);
    assert.equal(reply.route.free, "Groq");
  } finally {
    await t.end();
  }
});

test("the lists: only free chat models, bigger first; times and answers are read properly", () => {
  const groq = m.readCatalogue("groq", [{ id: "small-20b", active: true, context_window: 131072 }, { id: "maker/big-120b", active: true, context_window: 131072 }, { id: "whisper-large-v3", active: true, context_window: 448 }, { id: "gone-70b", active: false, context_window: 8192 }, { id: "tiny-8b", context_window: 131072 }, { id: "maker/safeguard-20b", context_window: 131072 }, { id: "~maker/big-latest-120b", context_window: 131072 }]);
  assert.deepEqual(groq.map((x) => x.id), ["maker/big-120b", "small-20b"]);
  const zero = { prompt: "0", completion: "0" };
  const router = m.readCatalogue("openrouter", [{ id: "a/x-70b:free", pricing: zero, context_length: 64000, supported_parameters: ["tools"] }, { id: "a/x-70b", pricing: { prompt: "0.1", completion: "0.2" }, context_length: 64000 }, { id: "b/sneaky-90b:free", pricing: { prompt: "0", completion: "0.1" }, context_length: 64000 }, { id: "c/y-27b:free", pricing: zero, context_length: 32000 }]);
  assert.deepEqual(router.map((x) => [x.id, x.tools]), [["a/x-70b:free", true], ["c/y-27b:free", false]]);
  assert.deepEqual(m.readCatalogue("groq", undefined), []);
  assert.deepEqual(["7.66s", "2m59.56s", "1h", "250ms", "12", "", null].map(m.duration), [7660, 179560, 3600000, 250, 12000, undefined, undefined]);
  assert.equal(m.goodAnswer("<think>hmm</think>It closes at 9 pm."), "It closes at 9 pm.");
  for (const bad of ["", "<think>never finished", "NEEDS_CHATGPT", "I'm unable to browse the internet.", "I can't access real-time data.", '{"name":"web_search","arguments":{}}']) assert.equal(m.goodAnswer(bad), null, bad);
  assert.equal(m.goodAnswer("Half an ans", "max_tokens"), null);
});

/** A stand-in Groq or OpenRouter: a model list, limit headers, and replies the test controls. */
async function service(models, handler, perDay = 50) {
  const seen = [];
  const server = http.createServer((req, res) => {
    let b = "";
    req.on("data", (d) => (b += d));
    req.on("end", async () => {
      if (req.url.endsWith("/key")) return res.end(JSON.stringify({ data: { free_model_daily_requests: { used: 0, limit: perDay, remaining: perDay } } }));
      if (req.url.endsWith("/models")) return res.end(JSON.stringify({ data: models }));
      const body = JSON.parse(b);
      seen.push(body);
      const out = await handler(body, seen.length);
      if (out.delay) await wait(out.delay);
      const headers = out.headers ?? {};
      if (out.status) return res.writeHead(out.status, headers), res.end(JSON.stringify({ error: { message: out.error ?? "no" } }));
      res.writeHead(200, { "content-type": "text/event-stream", ...headers });
      const delta = out.tool ? { tool_calls: [{ index: 0, id: `c${seen.length}`, function: { name: out.tool, arguments: JSON.stringify(out.args ?? {}) } }] } : { content: out.text };
      res.end(`data: ${JSON.stringify({ choices: [{ delta, finish_reason: out.tool ? "tool_calls" : "stop" }] })}\n\ndata: [DONE]\n\n`);
    });
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  return { url: `http://127.0.0.1:${server.address().port}/v1`, seen, close: () => (server.closeAllConnections?.(), server.close()) };
}
const GROQ = [{ id: "maker/big-120b", active: true, context_window: 131072 }, { id: "maker/mid-20b", active: true, context_window: 131072 }];
const ROUTER = [{ id: "lab/open-70b:free", pricing: { prompt: "0", completion: "0" }, context_length: 65536, supported_parameters: ["tools"] }];
const textOf = (c) => (typeof c === "string" ? c : (c ?? []).map((x) => x.text ?? "").join("\n"));

const ANSWERS = `echo '{"type":"thread.started","thread_id":"t1"}'\necho '{"type":"item.completed","item":{"type":"agent_message","text":"From ChatGPT."}}'\necho '{"type":"turn.completed"}'\n`;
const USED_UP = `echo '{"type":"thread.started","thread_id":"t1"}'\necho '{"type":"turn.failed","error":{"message":"You have hit your usage limit. Try again in 2 hours 5 minutes."}}'\nexit 1\n`;

async function setup(groqSays, routerSays, chatgptSays = ANSWERS, o = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "md-free-"));
  for (const d of ["bin", "lib", "home/chatgpt/.codex"]) fs.mkdirSync(path.join(dir, "subs", d), { recursive: true });
  for (const f of ["lib/ld-musl-aarch64.so.1", "lib/libstdc++.so.6", "home/chatgpt/.codex/auth.json"]) fs.writeFileSync(path.join(dir, "subs", f), "{}");
  fs.writeFileSync(path.join(dir, "subs", "bin", "codex"), `#!/bin/sh\n[ "$1" = app-server ] && exit 1\necho x >> "${dir}/asked-chatgpt"\n${chatgptSays}`, { mode: 0o755 });
  const groq = await service(GROQ, groqSays), router = await service(ROUTER, routerSays ?? (() => ({ text: "From OpenRouter." })), o.perDay);
  const e = await startEngine({ dir });
  const put = async (p, body) => { const r = await e.call(p, "PUT", body); assert.ok(r.status < 300, `${p}: ${JSON.stringify(r.data)}`); };
  await put("/api/settings/providers/chatgpt", { enabled: true });
  await put("/api/settings/general", { defaultProvider: "chatgpt" });
  await put("/api/settings/providers/groq", { enabled: true, baseUrl: groq.url, key: "test-groq" });
  await put("/api/settings/providers/openrouter", { enabled: true, baseUrl: router.url, key: "test-router" });
  const bot = (await e.call("/api/state")).data.bots[0];
  await e.call(`/api/bots/${bot.id}`, "PATCH", { providerId: "chatgpt", model: "auto" });
  const view = async () => (await e.call("/api/free-ai")).data;
  if (!o.atOnce) await e.until(async () => (await view()).providers.every((p) => p.ready), "both lists read");
  const chat = async () => (await e.call(`/api/bots/${bot.id}/messages`)).data;
  const ask = async (text) => {
    const { id } = (await e.call(`/api/bots/${bot.id}/messages`, "POST", { text })).data;
    return e.until(async () => {
      const all = await chat(), busy = (await e.call("/api/state")).data.bots.find((b) => b.id === bot.id).busy;
      const after = all.slice(all.findIndex((x) => x.id === id) + 1);
      return !busy && after.filter((x) => x.role === "assistant" && x.text).at(-1);
    }, text, 25000);
  };
  const chatgpt = () => { try { return fs.readFileSync(path.join(dir, "asked-chatgpt"), "utf8").trim().split("\n").length; } catch { return 0; } };
  return { e, groq, router, bot, view, chat, ask, chatgpt, put, end: async () => (await e.stop().catch(() => {}), groq.close(), router.close()) };
}

test("Groq answers an everyday request in a small packet; hard and private ones go to ChatGPT", { timeout: 60000 }, async () => {
  const t = await setup((body) => {
    if (body.messages.at(-1).role === "tool") return { text: "Nothing is on today." };
    if (body.tools?.some((x) => x.function.name === "task_list")) return { tool: "task_list", args: {} };
    return { text: "Tides follow the moon." };
  });
  try {
    const a = await t.ask("Explain how tides work");
    assert.equal(a.text, "Tides follow the moon.");
    assert.equal(a.route.free, "Groq"); assert.equal(a.route.model, "maker/big-120b", "the biggest one listed");
    const sent = t.groq.seen[0];
    assert.equal(sent.tools, undefined, "no tools for something it can just answer");
    assert.ok(JSON.stringify(sent).length < 6000, `small: ${JSON.stringify(sent).length} characters`);
    assert.ok(sent.max_tokens <= 1500);
    assert.equal(t.chatgpt(), 0, "ChatGPT wasn't used");

    const b = await t.ask("What are my tasks for today");
    assert.equal(b.text, "Nothing is on today.");
    assert.deepEqual(t.groq.seen[1].tools.map((x) => x.function.name), ["task_list"], "only the tool it needs");
    assert.ok(JSON.stringify(t.groq.seen[1]).length < 8000);

    // A follow-up to a free answer goes with what it's about.
    await t.ask("Explain how tides work at the beach"); await t.ask("make it shorter");
    assert.match(t.groq.seen.at(-1).messages.map((x) => textOf(x.content)).join("\n"), /at the beach[\s\S]*follow the moon[\s\S]*make it shorter/);

    const used = t.groq.seen.length;
    assert.equal((await t.ask("Summarise my unread emails")).text, "From ChatGPT.");
    assert.equal((await t.ask("Compare three electric bikes and recommend one")).text, "From ChatGPT.");
    assert.equal(t.groq.seen.length, used, "never sent to a free model");
    assert.equal((await t.view()).answered, 4);

    await t.put("/api/free-ai", { on: false });
    assert.equal((await t.ask("Explain how rainbows work")).text, "From ChatGPT.");
    assert.equal(t.groq.seen.length, used, "switched off");
    assert.ok(JSON.stringify((await t.e.call("/api/self-settings")).data).includes("free_ai_first"), "can be changed by asking");
  } finally { await t.end(); }
});

test("limits: the next model, then OpenRouter without anything personal, then ChatGPT; full ones aren't asked again", { timeout: 60000 }, async () => {
  let groqFull = false;
  const t = await setup((body) => {
    if (groqFull || body.model === "maker/big-120b") return { status: 429, error: "Rate limit reached, tokens per minute (TPM)", headers: { "retry-after": "50" } };
    // Says it has almost nothing left for this minute.
    return { text: "From the second model.", headers: { "x-ratelimit-limit-tokens": "8000", "x-ratelimit-remaining-tokens": "300", "x-ratelimit-reset-tokens": "55s" } };
  });
  try {
    assert.equal((await t.ask("Explain how tides work")).text, "From the second model.");
    assert.deepEqual(t.groq.seen.map((x) => x.model), ["maker/big-120b", "maker/mid-20b"]);
    // Both have no room now: neither is asked, OpenRouter is.
    const r = await t.ask("Explain how rainbows form");
    assert.equal(r.text, "From OpenRouter."); assert.equal(r.route.free, "OpenRouter");
    assert.equal(t.groq.seen.length, 2, "a full model isn't asked");
    const sent = t.router.seen[0];
    assert.deepEqual(sent.provider, { data_collection: "deny" }); assert.deepEqual(sent.reasoning, { effort: "low" });
    assert.ok(!/tides|What you know|Your own notes/.test(JSON.stringify(sent)), "nothing from the chat or memory");
    // Something with a name in it doesn't go there.
    assert.equal((await t.ask("Write a short poem for Sam")).text, "From ChatGPT.");
    assert.equal(t.router.seen.length, 1);
    groqFull = true;
    const v = await t.view();
    assert.equal(v.providers[1].today, 1);
    assert.ok(!(await t.chat()).some((x) => /429|Rate limit|Switched/.test(x.text)), "no error or note in the chat");
  } finally { await t.end(); }
});

test("a weak, slow or unsure answer is never shown: ChatGPT does it", { timeout: 90000 }, async () => {
  let mode = "unsure";
  const t = await setup(() => mode === "unsure" ? { text: "NEEDS_CHATGPT" } : mode === "weak" ? { text: "I'm unable to browse the internet." } : { text: "Too late.", delay: 20000 }, () => ({ status: 404, error: "No endpoints found matching your data policy" }));
  try {
    for (mode of ["unsure", "weak"]) assert.equal((await t.ask(`Explain how ${mode === "weak" ? "rain" : "snow"} forms`)).text, "From ChatGPT.", mode);
    mode = "slow";
    const from = Date.now();
    assert.equal((await t.ask("Explain how hail forms")).text, "From ChatGPT.");
    assert.ok(Date.now() - from < 19000, "didn't wait for the slow one");
    assert.ok(!(await t.chat()).some((x) => /NEEDS_CHATGPT|unable to browse|Too late/.test(x.text)));
    assert.equal(t.chatgpt(), 3, "once each");
  } finally { await t.end(); }
});

const reply = (text) => ({ turn: { blocks: [{ type: "text", text }], stopReason: "end" }, model: "a", service: "Groq" });

test("small steps: each is checked against what was really found; a wrong one is redone, a doubtful one says so", async () => {
  const asked = [];
  let tries = 0;
  const h = {
    toolsFor: (t) => (/price/.test(t) ? ["web_fetch"] : []), tell: () => {},
    use: async (c) => ({ type: "tool_result", toolUseId: c.id, content: "Kettle $40 at https://shop.example/kettle" }),
    ask: async (o) => {
      asked.push(o);
      const last = o.messages.at(-1).content[0];
      if (/^Split/.test(o.system)) return reply('Here: [{"do":"Find the price","check":"A price from the shop"},{"do":"Add GST","check":"10% added"},{"do":"Say if it is worth it","check":"Uses the total"}]');
      if (/^You check/.test(o.system)) return { ...reply(/\$44/.test(last.text) || /\$40/.test(last.text) && !/Add GST/.test(last.text) ? "OK" : /Add GST/.test(last.text) ? "WRONG: 10% of 40 is 4, so 44" : "UNSURE: worth is an opinion"), model: "b" };
      if (last.type === "tool_result") return reply("It costs $40.");
      if (/only this step now: Find/.test(last.text)) return { ...reply(""), turn: { blocks: [{ type: "tool_use", id: "1", name: "web_fetch", input: { url: "https://shop.example/kettle" } }], stopReason: "tool_use" } };
      if (/only this step now: Add/.test(last.text)) return reply(tries++ ? "$44 with GST." : "$50 with GST.");
      return reply("Yes, buy it.");
    },
  };
  const r = await m.smallSteps(h, "Is this kettle worth it?", { simple: false, context: "You are Main." });
  assert.deepEqual(r.done.map((d) => [d.answer, d.state]), [["It costs $40.", "checked"], ["$44 with GST.", "checked"], ["Yes, buy it.", "unsure"]]);
  assert.deepEqual(r.done[0].sources, ["https://shop.example/kettle"]);
  assert.match(asked.find((o) => /only this step now: Add/.test(o.messages[0].content[0].text)).messages[0].content[0].text, /It costs \$40/, "later steps build on earlier ones");
  for (const o of asked) assert.ok(JSON.stringify(o).length < 9000);
  const text = m.report(r, "ChatGPT's allowance has run out until 3:40 pm");
  assert.match(text, /^ChatGPT's allowance has run out until 3:40 pm, so free AI did this in small steps\./);
  assert.match(text, /\*\*1\. Find the price\*\*\nIt costs \$40\.\n\n✓ Checked by a second AI\nFrom: https:\/\/shop\.example\/kettle/);
  assert.match(text, /⚠️ Not confirmed: worth is an opinion/);

  // Out of room half-way: what's done is kept, the rest is listed.
  const half = await m.smallSteps({ ...h, ask: async (o) => (/only this step now: Add/.test(o.messages[0].content[0].text) ? null : h.ask(o)) }, "Is it worth it?", { simple: false, context: "" });
  assert.match(m.report(half, "ChatGPT isn't answering"), /Not done yet\*\*\n- Add GST\n- Say if it is worth it/);
  // Nobody else to check it: it doesn't claim to be checked.
  const alone = await m.smallSteps({ ...h, ask: async (o) => (/^You check/.test(o.system) ? null : reply("Paris.")) }, "Capital of France?", { simple: true, context: "" });
  assert.equal(alone.done[0].state, "not-checked");
  assert.match(m.report(alone, "x"), /Not checked: no second AI was free/);
  // A failed page, or a link it made up, is never "checked".
  assert.deepEqual(m.strayLinks("See https://made.up/page", "found https://real.example"), ["https://made.up/page"]);
  const madeUp = await m.smallSteps({ ...h, ask: async (o) => (/^You check/.test(o.system) ? { ...reply("OK"), model: "b" } : reply("See https://made.up/page")) }, "x", { simple: true, context: "" });
  assert.equal(madeUp.done[0].state, "unsure");
  assert.equal(m.readSteps("no list"), null); assert.equal(m.readSteps("[1,2]"), null);
});

test("ChatGPT's allowance runs out: free AI takes over in checked steps, and ChatGPT isn't asked again until it's back", { timeout: 60000 }, async () => {
  const t = await setup((body) => {
    const sys = textOf(body.messages[0].content), last = textOf(body.messages.at(-1).content);
    if (/^Split/.test(sys)) return { text: '[{"do":"List the three kinds of bike","check":"Three kinds"},{"do":"Recommend one","check":"One, with a reason"}]' };
    if (/^You check/.test(sys)) return { text: "OK" };
    return { text: /only this step now: List/.test(last) ? "City, cargo and folding." : "The city one, because it suits most trips." };
  }, undefined, USED_UP);
  try {
    const a = await t.ask("Compare three electric bikes and recommend one");
    assert.match(a.text, /^ChatGPT's allowance has run out until .*, so free AI did this in small steps\./);
    assert.match(a.text, /1\. List the three kinds of bike[\s\S]*City, cargo and folding\.[\s\S]*✓ Checked by a second AI[\s\S]*2\. Recommend one/);
    assert.equal(a.route.free, "Groq");
    const checks = t.groq.seen.filter((b) => /You check/.test(textOf(b.messages[0].content)));
    assert.equal(checks.length, 2);
    assert.ok(t.groq.seen.every((b) => JSON.stringify(b).length < 14000), `small packets: ${t.groq.seen.map((b) => JSON.stringify(b).length)}`);
    const doing = t.groq.seen.filter((b) => /only this step now/.test(textOf(b.messages.at(-1).content)));
    assert.ok([...checks.map((c, i) => [c.model, doing[i].model])].every(([x, y]) => x !== y), "a different AI checks");
    assert.ok(!(await t.chat()).some((x) => /Switched to|usage limit/.test(x.text)), "no confusing notes");
    const asked = t.chatgpt();
    await t.ask("Compare two kinds of heat pump and recommend one");
    assert.equal(t.chatgpt(), asked, "ChatGPT isn't asked while it's known to be out");
  } finally { await t.end(); }
});

test("while ChatGPT is out, a free AI can't change anything without your OK", { timeout: 60000 }, async () => {
  const t = await setup((body) => {
    const sys = textOf(body.messages[0].content);
    if (/^Split/.test(sys)) return { text: "no list" };
    if (/^You check/.test(sys)) return { text: "OK" };
    if (body.messages.at(-1).role === "tool") return { text: "Added." };
    const add = body.tools?.find((x) => x.function.name === "task_add");
    return add ? { tool: "task_add", args: { title: "Buy milk", text: "Buy milk", task: "Buy milk" } } : { text: "NEEDS_CHATGPT" };
  }, undefined, USED_UP);
  try {
    await t.e.call(`/api/bots/${t.bot.id}/messages`, "POST", { text: "My tasks need one more: buying milk, and it is important" });
    const card = await t.e.until(async () => (await t.e.call("/api/cards")).data[0], "asks first", 20000);
    assert.equal(card.kind, "approval");
    assert.ok(!JSON.stringify((await t.e.call("/api/todos")).data ?? "").includes("Buy milk"), "nothing done yet");
    await t.e.call(`/api/cards/${card.id}`, "POST", { allow: false });
  } finally { await t.end(); }
});

test("Groq's 10 a minute for each model is counted here; a day's OpenRouter limit comes from the account", { timeout: 60000 }, async () => {
  const t = await setup(() => ({ text: "From Groq." }), undefined, ANSWERS, { perDay: 1 });
  try {
    const topics = ["tides", "rain", "snow", "hail", "wind", "fog", "dew", "frost", "clouds", "sleet", "mist", "waves", "dunes", "caves", "rivers", "lakes", "reefs", "geysers"];
    for (const x of topics) assert.equal((await t.ask(`Explain how ${x} form`)).text, "From Groq.", x);
    const by = (id) => t.groq.seen.filter((b) => b.model === id).length;
    assert.deepEqual([by("maker/big-120b"), by("maker/mid-20b")], [9, 9], "never the tenth in a minute");
    assert.equal((await t.ask("Explain how glaciers form")).text, "From OpenRouter.");
    assert.equal((await t.ask("Explain how deserts form")).text, "From ChatGPT.", "its one for the day is used");
    assert.equal(t.router.seen.length, 1);
    assert.equal((await t.view()).providers[1].perDay, 1);
  } finally { await t.end(); }
});

test("the first request after adding a key works; a model this account can't use, or a setting it doesn't take, is no trouble", { timeout: 60000 }, async () => {
  const t = await setup((body) => body.model === "maker/big-120b" ? { status: 403, error: "This model is only for enterprise accounts" }
    : body.reasoning_effort ? { status: 400, error: "reasoning_effort is not supported with this model" } : { text: "From the smaller one." }, undefined, ANSWERS, { atOnce: true });
  try {
    assert.equal((await t.ask("Explain how tides work")).text, "From the smaller one.");
    assert.equal(t.groq.seen.length, 3);
    assert.equal((await t.ask("Explain how rain forms")).text, "From the smaller one.");
    assert.equal(t.groq.seen.length, 4, "both remembered");
    assert.equal((await t.view()).providers[0].ready, true);
  } finally { await t.end(); }
});
