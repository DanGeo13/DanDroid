// Automatic AI fallback: order, failure handling, safety rules and what gets recorded. Mocked providers only.
import { test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { load } from "./_load.mjs";
import { fakeModel, startEngine } from "./_engine.mjs";

const fb = await load("src/fallback.ts");
const { openaiTurn } = await load("src/providers/openai.ts");
const oc = await load("src/output-cap.ts");

const P = (id, o = {}) => ({ id, label: id.toUpperCase(), enabled: true, needsKey: false, ...o });

test("order: the bot's AI, then the saved order, then ChatGPT by default; only ready AIs, nothing switched on", () => {
  const all = [P("chatgpt"), P("openrouter", { needsKey: true }), P("groq", { needsKey: true }), P("disabled", { enabled: false }), P("mine")];
  const has = (id) => id === "groq";
  assert.deepEqual(fb.fallbackOrder(all[2], all, undefined, has).map((p) => p.id), ["groq", "chatgpt", "mine"], "no key = skipped, switched-off = skipped");
  assert.deepEqual(fb.fallbackOrder(all[0], all, ["mine", "groq"], has).map((p) => p.id), ["chatgpt", "mine", "groq"], "an AI left out of the saved order is not tried");
  assert.equal(all.find((p) => p.id === "disabled").enabled, false, "never turns anything on");
  assert.equal(fb.DEFAULT_PROVIDER_ORDER[0], "chatgpt");
  assert.ok(!fb.DEFAULT_PROVIDER_ORDER.includes("claude"), "Claude Code removed");
});

test("failures are classified; the line is short and has no keys, links, emails or long IDs", () => {
  const k = (e) => fb.classifyFailure(e);
  assert.equal(k(Object.assign(new Error("x"), { status: 402 })).kind, "payment");
  assert.equal(k(new Error("Model endpoint: HTTP 413 too big")).kind, "too-large");
  assert.deepEqual([k(new Error("HTTP 429 slow down")).kind, k(new Error("HTTP 429")).transient], ["rate", true]);
  assert.deepEqual([k(new Error("Claude API: HTTP 503")).kind, k(new Error("fetch failed ECONNRESET")).kind], ["outage", "outage"]);
  assert.equal(k(new Error("HTTP 404 model not found")).kind, "not-found");
  assert.equal(k(new Error("HTTP 400 bad")).kind, "bad-request");
  const c = k(new Error("Claude reported an error"));
  assert.deepEqual([c.kind, c.status, c.transient, c.line], ["error", undefined, false, "Claude reported an error"]);
  const dirty = k(new Error("HTTP 401 Bearer sk-or-v1-SECRETKEY123456 see https://x.example/a me@mail.com acct 0123456789abcdef0123456789abcdef " + "z".repeat(500)));
  assert.ok(dirty.line.length <= 160);
  for (const bad of ["SECRETKEY", "https://", "me@mail", "0123456789abcdef"]) assert.ok(!dirty.line.includes(bad), bad);
  assert.equal(fb.switchNote("Claude", "ChatGPT", c), "Switched to ChatGPT for this reply because Claude returned an error.");
  assert.match(fb.allFailedMessage(["Claude", "ChatGPT", "Groq"]), /tried Claude, ChatGPT and Groq.*Settings → AI/);
  assert.ok(!/reset|try again at/i.test(fb.allFailedMessage(["A", "B"])), "no invented reset time");
});

test("runChain: next AI after a failure, one short retry only for busy/dropped, stops when told not to switch", async () => {
  const signal = new AbortController().signal;
  const log = [];
  const chain = [P("a"), P("b"), P("c")];
  const run = (behave, extra = {}) => fb.runChain({ chain, signal, retryDelayMs: 1, attempt: async (p) => { log.push(p.id); await behave(p.id); }, ...extra });
  let r = await run((id) => { if (id !== "c") throw Object.assign(new Error("HTTP 402 out of credits"), { status: 402 }); });
  assert.deepEqual([r.ok, r.used.id, log.splice(0)], [true, "c", ["a", "b", "c"]], "402 is not retried");
  assert.deepEqual(r.failed.map((f) => [f.provider, f.status]), [["a", 402], ["b", 402]]);
  r = await run((id) => { if (id === "a") throw new Error("HTTP 500 down"); });
  assert.deepEqual([r.used.id, log.splice(0)], ["b", ["a", "a", "b"]], "5xx: one short retry then next");
  r = await run((id) => { if (id === "a") throw new Error("HTTP 500 down"); }, { canRetry: () => false });
  assert.deepEqual(log.splice(0), ["a", "b"], "no retry once something was shown");
  r = await run(() => { throw new Error("HTTP 400 nope"); });
  assert.deepEqual([r.ok, r.used.id, r.failed.length, log.splice(0).length], [false, "c", 3, 3], "everyone failed: each tried once, no loop");
  r = await run(() => { throw new Error("Claude reported an error"); }, { canSwitch: () => false });
  assert.deepEqual([r.ok, log.splice(0)], [false, ["a"]], "an approval is waiting: stay");
});

test("OpenRouter: the 402 keeps its status; a spending cap or no allowance is tried once, an affordable one twice", async () => {
  const real = globalThis.fetch;
  const body402 = (afford) => JSON.stringify({ error: { message: `You requested up to 65536 tokens, but can only afford ${afford}.` } });
  const req = (maxTokens) => ({ model: "m", system: "s", messages: [{ role: "user", content: [{ type: "text", text: "hi" }] }], tools: [], signal: new AbortController().signal, onText() {}, maxTokens });
  const run = async (responses, maxTokens) => {
    const sent = [];
    globalThis.fetch = async (_u, init) => { sent.push(JSON.parse(init.body)); return new Response(responses[Math.min(sent.length - 1, responses.length - 1)], { status: 402 }); };
    try { await openaiTurn(req(maxTokens), "https://openrouter.ai/api/v1", "sk-or-v1-KEYKEYKEY"); assert.fail("should throw"); }
    catch (e) { return { sent, e }; }
    finally { globalThis.fetch = real; }
  };
  let r = await run([body402(6260)], 65536);
  assert.deepEqual(r.sent.map((s) => s.max_tokens), [65536, 6260], "capped retry once, then gives up");
  assert.equal(fb.classifyFailure(r.e).kind, "payment");
  r = await run([JSON.stringify({ error: { message: "Key limit exceeded (spending cap)" } })], 4096);
  assert.equal(r.sent.length, 1, "spending cap: no retry");
  r = await run([body402(0)], 4096);
  assert.equal(r.sent.length, 1, "zero allowance: no retry");
  r = await run([body402(5000)], 2048);
  assert.equal(r.sent.length, 1, "already under the allowance: not retried unchanged");
  assert.ok(!r.e.message.includes("KEYKEY"));
});

// ---------- the real engine, with stand-in AIs ----------
async function rig(handlers, opts = {}) {
  const models = [];
  const e = await startEngine({ dir: opts.dir });
  const ids = [];
  for (const [i, h] of handlers.entries()) {
    const m = opts.servers?.[i] ?? (await fakeModel(h));
    models.push(m);
    const id = (await e.call("/api/endpoints", "POST", { label: `Fake${"ABC"[i]}`, baseUrl: m.url.replace(/\/v1$/, ""), needsKey: false })).data.id;
    await e.call(`/api/settings/providers/${id}`, "PUT", { enabled: true, defaultModel: "fake" });
    ids.push(id);
  }
  await e.call("/api/settings/general", "PUT", { providerOrder: ids });
  const bots = (await e.call("/api/state")).data.bots;
  const use = async (n) => { await e.call(`/api/bots/${bots[n].id}`, "PATCH", { providerId: ids[0], model: "fake" }); return bots[n]; };
  const chat = async (b) => (await e.call(`/api/bots/${b.id}/messages`)).data;
  const done = () => { for (const m of models) m.close(); return e.stop(); };
  return { e, models, ids, bots, use, chat, done };
}
const ask = async (r, b, text = "hi") => { await r.e.call(`/api/bots/${b.id}/messages`, "POST", { text }); };
const texts = (msgs) => msgs.filter((m) => m.role !== "user").map((m) => m.text);

test("402, 413, 404, 429, 5xx and 400 each move on correctly; the chat says so; the last AI used is recorded", async () => {
  let mode = 402;
  const r = await rig([(_b, n) => ({ status: mode, error: "provider says no" }), () => ({ text: "B answered" })]);
  try {
    const cases = [[402, 1, "ran out of credit"], [404, 1, "doesn't have that model"], [400, 1, "couldn't accept"], [429, 2, "busy"], [503, 2, "isn't responding"]];
    for (const [i, [status, tries, why]] of cases.entries()) {
      mode = status;
      const b = await r.use(0);
      r.models[0].seen.length = 0;
      await ask(r, b);
      const msgs = await r.e.until(async () => { const m = await r.chat(b); return m.filter((x) => x.text === "B answered").length === i + 1 && m; }, `fallback for ${status}`, 15000);
      assert.equal(r.models[0].seen.length, tries, `${status}: ${tries} request(s) to the first AI`);
      assert.ok(texts(msgs).filter((t) => t.startsWith("Switched to FakeB for this reply because FakeA ") && t.includes(why)).length >= 1, `${status}: note says why`);
      assert.equal(msgs.filter((m) => m.status === "error").length, 0, "no error shown when a backup answers");
      assert.equal(msgs.filter((m) => m.role === "assistant" && m.text === "").length, 0, "no empty bubble left");
    }
    const last = (await r.e.call("/api/settings")).data.lastProvider;
    const rec = last[r.bots[0].id];
    assert.deepEqual([rec.provider, rec.fallback, rec.failed[0].provider, rec.failed[0].status], [r.ids[1], true, r.ids[0], 503]);
    assert.deepEqual((await r.e.call("/api/settings")).data.providerOrder, r.ids);

    // 413: the older chat is shortened once and sent again, then the next AI.
    mode = 413;
    const b = await r.use(0);
    r.models[0].seen.length = 0;
    await ask(r, b);
    await r.e.until(async () => (await r.chat(b)).filter((x) => x.text === "B answered").length === 6, "413 fallback");
    assert.equal(r.models[0].seen.length, 2, "413: one shortened retry, then next AI");
  } finally {
    await r.done();
  }
});

test("a 413 is fixed by shortening the older chat, without leaving the AI", async () => {
  let big = true;
  const r = await rig([(body) => (big && JSON.stringify(body).length > 80_000 ? { status: 413, error: "too large" } : { text: "A fine" }), () => ({ text: "B answered" })]);
  try {
    const b = await r.use(0);
    for (let i = 0; i < 4; i++) {
      big = false;
      await ask(r, b, `question ${i} ${"lots of words ".repeat(2000)}`);
      await r.e.until(async () => (await r.chat(b)).filter((x) => x.text === "A fine").length === i + 1, `reply ${i}`);
    }
    big = true;
    await ask(r, b, "now?");
    await r.e.until(async () => (await r.chat(b)).filter((x) => x.text === "A fine").length === 5, "answered after shortening");
    assert.equal(r.models[1].seen.length, 0, "never needed the backup");
    assert.ok(!texts(await r.chat(b)).some((t) => t.startsWith("Switched")));
  } finally {
    await r.done();
  }
});

test("a finished tool action is not repeated after a switch; the person's answer to a question is kept", async () => {
  let aCalls = 0;
  const A = (_b, n) => { aCalls++; return aCalls === 1 ? { tool: "notify_user", args: { title: "Paid", body: "done", priority: "low" } } : aCalls === 2 ? { tool: "ask_user", args: { question: "Which one?", options: ["red", "blue"] } } : { status: 500, error: "down" }; };
  const r = await rig([A, (body) => ({ text: "B finished" })]);
  try {
    const b = await r.use(0);
    await ask(r, b, "go");
    const card = await r.e.until(async () => (await r.e.call("/api/cards")).data[0], "question card");
    await new Promise((x) => setTimeout(x, 2500));
    const same = (await r.e.call("/api/cards")).data;
    assert.deepEqual(same.map((c) => c.id), [card.id], "the same waiting card, untouched, with the same request");
    assert.equal(r.models[1].seen.length, 0, "no switch while it waits");
    await r.e.call(`/api/cards/${card.id}`, "POST", { allow: true, answer: "blue" });
    await r.e.until(async () => (await r.chat(b)).some((x) => x.text === "B finished"), "backup finishes", 15000);
    const ran = (await r.chat(b)).filter((m) => m.role === "tool" && m.tool?.name === "notify_user");
    assert.equal(ran.length, 1, "the notification went out once");
    const seen = JSON.stringify(r.models[1].seen[0].messages);
    assert.match(seen, /notify_user/, "the backup is shown the earlier result instead of redoing it");
    assert.match(seen, /blue/, "and the person's answer");
    assert.equal(aCalls >= 3, true);
  } finally {
    await r.done();
  }
});

/** A server that sends exact events, for cut-off replies. */
async function rawModel(events) {
  const seen = [];
  const server = http.createServer((req, res) => {
    let b = "";
    req.on("data", (d) => (b += d));
    req.on("end", () => { seen.push(JSON.parse(b)); res.writeHead(200, { "content-type": "text/event-stream" }); res.end(events.map((e) => `data: ${JSON.stringify(e)}\n\n`).join("") + "data: [DONE]\n\n"); });
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  return { url: `http://127.0.0.1:${server.address().port}/v1`, seen, close: () => server.close() };
}

test("a cut-off answer is not complete and a cut-off tool call does not run", async () => {
  const cutTool = await rawModel([{ choices: [{ delta: { tool_calls: [{ index: 0, id: "c1", function: { name: "notify_user", arguments: '{"title":"Oops","body":"hal' } }] }, finish_reason: "length" }] }]);
  const r = await rig([null], { servers: [cutTool] });
  try {
    const b = await r.use(0);
    await ask(r, b, "go");
    const msgs = await r.e.until(async () => { const m = await r.chat(b); return m.some((x) => /cut off/.test(x.text)) && m; }, "cut-off message");
    assert.ok(!msgs.some((m) => m.role === "tool"), "the half-written action never ran");
    assert.ok(!(await r.chat(b)).some((m) => m.role === "tool"), "no tool card either");
  } finally {
    await r.done();
  }
});

test("every AI fails: one plain message naming them, no keys or links anywhere, nothing switched on; routine records the failures", async () => {
  const leak = "Bearer sk-or-v1-SECRETKEY123456 at https://openrouter.ai/settings/credits for me@example.com";
  const r = await rig([() => ({ status: 400, error: leak }), () => ({ status: 404, error: leak })]);
  try {
    const before = (await r.e.call("/api/settings")).data.providers.map((p) => [p.id, p.enabled]);
    const b = await r.use(0);
    const rt = (await r.e.call("/api/routines", "POST", { botId: b.id, title: "Daily", prompt: "do it", schedule: { kind: "daily", time: "07:30", timeZone: "Australia/Sydney" } })).data;
    const run = (await r.e.call(`/api/routines/${rt.id}/run`, "POST", {})).data;
    const done = await r.e.until(async () => { const l = (await r.e.call(`/api/routines/${rt.id}/runs`)).data; return l.find((x) => x.id === run.id && x.status === "failed" && x.provider); }, "failed run with provider info", 15000);
    const msgs = await r.chat(b);
    const errors = msgs.filter((m) => m.status === "error");
    assert.equal(errors.length, 1, "exactly one final message");
    assert.match(errors[0].text, /tried FakeA and FakeB[\s\S]*Settings → AI/);
    assert.deepEqual(done.provider.failed.map((f) => [f.provider, f.status]), [[r.ids[0], 400], [r.ids[1], 404]], "each failed status is recorded");
    assert.deepEqual([done.provider.fallback, done.provider.provider], [true, r.ids[1]]);
    const everything = JSON.stringify([msgs, done, (await r.e.call("/api/settings")).data.lastProvider]);
    for (const bad of ["SECRETKEY", "https://openrouter", "me@example.com", "sk-or"]) assert.ok(!everything.includes(bad), `no ${bad} in what is stored or shown`);
    assert.deepEqual((await r.e.call("/api/settings")).data.providers.map((p) => [p.id, p.enabled]), before, "nothing was switched on");
  } finally {
    await r.done();
  }
});

test("ChatGPT 'reported an error' moves to the next AI; the status-less error and its sanitised message are recorded; the saved AI stays", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "md-fb-"));
  const bin = path.join(dir, "subs", "bin");
  fs.mkdirSync(bin, { recursive: true });
  fs.mkdirSync(path.join(dir, "subs", "lib"), { recursive: true });
  fs.writeFileSync(path.join(dir, "subs", "lib", "ld-musl-aarch64.so.1"), "");
  fs.mkdirSync(path.join(dir, "subs", "home", "chatgpt", ".codex"), { recursive: true });
  fs.writeFileSync(path.join(dir, "subs", "home", "chatgpt", ".codex", "auth.json"), "{}");
  fs.writeFileSync(path.join(bin, "codex"), `#!/bin/sh\necho '{"type":"turn.failed","error":{"message":"ChatGPT reported an error"}}'\n`, { mode: 0o755 });
  const r = await rig([() => ({ text: "B answered" })], { dir });
  try {
    await r.e.call("/api/settings/providers/chatgpt", "PUT", { enabled: true });
    const b = r.bots[0];
    await r.e.call(`/api/bots/${b.id}`, "PATCH", { providerId: "chatgpt", model: "default" });
    await ask(r, b);
    const msgs = await r.e.until(async () => { const m = await r.chat(b); return m.some((x) => x.text === "B answered") && m; }, "backup answers", 15000);
    assert.ok(texts(msgs).includes("Switched to FakeA for this reply because ChatGPT returned an error."));
    const rec = (await r.e.call("/api/settings")).data.lastProvider[b.id];
    assert.deepEqual([rec.provider, rec.fallback, rec.failed[0].provider, rec.failed[0].status, rec.failed[0].error], [r.ids[0], true, "chatgpt", undefined, "ChatGPT reported an error"]);
    const saved = (await r.e.call("/api/state")).data.bots.find((x) => x.id === b.id);
    assert.deepEqual([saved.providerId, saved.model], ["chatgpt", "default"], "the bot's saved AI and model are unchanged");
  } finally {
    await r.done();
  }
});

// ---------- part B: the backup order in Settings ----------
test("backup order: read and saved through the API; unknown ids refused; keys and switches untouched", async () => {
  const r = await rig([() => ({ text: "A" }), () => ({ text: "B" })]);
  try {
    const [a, b] = r.ids;
    const before = (await r.e.call("/api/settings")).data.providers.map((p) => [p.id, p.enabled, p.hasKey, p.defaultModel]);
    assert.deepEqual((await r.e.call("/api/settings")).data.providerOrder, r.ids);
    assert.equal((await r.e.call("/api/settings/general", "PUT", { providerOrder: [b, a] })).data.providerOrder.join(), [b, a].join());
    assert.equal((await r.e.call("/api/settings")).data.providerOrder.join(), [b, a].join(), "saved");
    for (const bad of [["nope"], [a, "nope"], "claude", [1], null]) {
      const res = await r.e.call("/api/settings/general", "PUT", { providerOrder: bad });
      assert.equal(res.status, 400, JSON.stringify(bad));
    }
    assert.equal((await r.e.call("/api/settings")).data.providerOrder.join(), [b, a].join(), "refused saves change nothing");
    assert.equal((await r.e.call("/api/settings/general", "PUT", { providerOrder: [a, a] })).data.providerOrder.join(), a, "repeats are dropped");
    assert.deepEqual((await r.e.call("/api/settings/general", "PUT", { providerOrder: [] })).data.providerOrder, [], "an empty list is allowed");
    const after = (await r.e.call("/api/settings")).data.providers.map((p) => [p.id, p.enabled, p.hasKey, p.defaultModel]);
    assert.deepEqual(after, before);
  } finally { await r.done(); }
});

test("a provider removed from the order is skipped by the fallback", () => {
  const all = [P("claude"), P("chatgpt"), P("groq"), P("mine")];
  const ids = (primary, order) => fb.fallbackOrder(primary, all, order, () => true).map((p) => p.id);
  assert.deepEqual(ids(all[0], ["chatgpt", "groq"]), ["claude", "chatgpt", "groq"], "mine was not in the order");
  assert.deepEqual(ids(all[0], ["groq"]), ["claude", "groq"], "chatgpt removed");
  assert.deepEqual(ids(all[0], []), ["claude"], "no backups at all");
});

test("a removed provider is not called when the first AI fails", async () => {
  const r = await rig([() => ({ status: 402, error: "no credit" }), () => ({ text: "B answered" }), () => ({ text: "C answered" })]);
  try {
    await r.e.call("/api/settings/general", "PUT", { providerOrder: [r.ids[0], r.ids[2]] });
    const b = await r.use(0);
    await ask(r, b);
    await r.e.until(async () => (await r.chat(b)).some((m) => m.text === "C answered"), "third AI answers", 15000);
    assert.equal(r.models[1].seen.length, 0, "the removed AI was never asked");
  } finally { await r.done(); }
});

test("Settings source: 'If an AI fails' with move up, move down, remove, add back and the last answer per bot", async () => {
  const src = fs.readFileSync(new URL("../../ui/src/settings.tsx", import.meta.url), "utf8");
  const sec = src.slice(src.indexOf("function FallbackOrder"), src.indexOf("/** Smart model choice"));
  for (const t of ["If an AI fails", "Move up", "Move down", "Remove", "Add back", "backup used", "The bot's own AI"]) assert.ok(sec.includes(t), t);
  assert.match(sec, /providerOrder/);
  assert.match(sec, /lastProvider/);
  assert.match(src, /<FallbackOrder /);
  assert.ok(!/enabled:|key:|defaultModel|providerId/.test(sec.replace(/p\.enabled|\.hasKey/g, "")), "only the order is written");
});

test("when every AI fails, the message says why each one failed and how to use only the phone's AI", () => {
  const msg = fb.allFailedMessage([{ label: "Claude", error: "HTTP 402 payment required" }, { label: "On this phone", error: "no AI model is downloaded on this phone yet" }, { label: "Groq", error: "connect ECONNREFUSED 1.2.3.4:443" }]);
  assert.match(msg, /- Claude: ran out of credit/);
  assert.match(msg, /- On this phone: no AI model is downloaded on this phone yet/);
  assert.match(msg, /- Groq: (couldn't be reached|isn't responding)/);
  assert.doesNotMatch(msg, /say "use local models only"/);
});
