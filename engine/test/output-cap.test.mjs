// OpenRouter reply-length caps: explicit per task, one lower-cap retry on 402, no partial answers or tool calls. Mocked only.
import { test } from "node:test";
import assert from "node:assert/strict";
import { load } from "./_load.mjs";

const oc = await load("src/output-cap.ts");
const { openaiTurn } = await load("src/providers/openai.ts");

const OR = "https://openrouter.ai/api/v1";
const LINK = "https://openrouter.ai/settings/credits";
const KEY = "sk-or-v1-SECRETKEY123456";
const err402 = (requested, afford) => ({ status: 402, body: JSON.stringify({ error: { message: `This request requires more credits, or fewer max_tokens. You requested up to ${requested} tokens, but can only afford ${afford}. To increase, visit ${LINK} and upgrade to a paid account`, code: 402 } }) });
const sse = (...events) => ({ status: 200, body: events.map((e) => `data: ${JSON.stringify(e)}\n\n`).join("") + "data: [DONE]\n\n" });
const okText = (t, finish = "stop") => sse({ choices: [{ delta: { content: t }, finish_reason: finish }] });

/** Replaces fetch with a script of replies; returns the bodies that were sent. */
async function withFetch(replies, fn) {
  const real = globalThis.fetch;
  const sent = [];
  globalThis.fetch = async (_url, init) => {
    sent.push(JSON.parse(init.body));
    const r = replies[Math.min(sent.length - 1, replies.length - 1)];
    return new Response(r.body, { status: r.status, headers: { "content-type": "text/event-stream" } });
  };
  try {
    return await fn(sent);
  } finally {
    globalThis.fetch = real;
  }
}
const tools = [{ name: "web_fetch", description: "d", inputSchema: { type: "object" } }];
const mk = (kind, hasTools, extra = {}) => ({ model: "openrouter/auto", system: "s", messages: [{ role: "user", content: [{ type: "text", text: "hi" }] }], tools: hasTools ? tools : [], signal: new AbortController().signal, onText() {}, maxTokens: oc.outputCap(kind), ...extra });
const run = (req) => openaiTurn(req, OR, KEY);

test("caps come from the task type, in one table, and respect the model's own limit", () => {
  assert.deepEqual(oc.OUTPUT_CAPS, { chat: 1024, tool: 2048, report: 4096, script: 6000 });
  assert.equal(oc.taskKind({ hasTools: false }), "chat");
  assert.equal(oc.taskKind({ hasTools: true }), "tool");
  assert.equal(oc.taskKind({ hasTools: true, routineSystem: "morning-brief" }), "report");
  assert.equal(oc.taskKind({ hasTools: false, draft: true }), "report");
  assert.equal(oc.taskKind({ hasTools: false, script: true }), "script");
  assert.equal(oc.outputCap("script", 4000), 4000, "never above the model's limit");
  assert.equal(oc.outputCap("script", 100000), 6000);
});

test("Inbox and Holiday tracker: the first attempt sends an explicit max_tokens, not the 65,536 default", async () => {
  for (const kind of [oc.taskKind({ hasTools: true }) /* Inbox chat */, oc.taskKind({ hasTools: true, routineTitle: "Holiday tracker" })]) {
    await withFetch([okText("done")], async (sent) => {
      await run(mk(kind, true));
      assert.equal(sent.length, 1);
      assert.equal(sent[0].max_tokens, 2048);
      assert.notEqual(sent[0].max_tokens, 65536);
    });
  }
});

test("other providers are unchanged: no max_tokens is sent", async () => {
  await withFetch([okText("ok")], async (sent) => {
    await openaiTurn(mk("tool", true), "http://127.0.0.1:1/v1", undefined);
    assert.equal("max_tokens" in sent[0], false);
  });
});

test("402 'requested 65,536, affordable 6,260': one retry at the affordable value, then done", async () => {
  await withFetch([err402(65536, 6260), okText("fine")], async (sent) => {
    const t = await run(mk("script", true, { maxTokens: 65536 }));
    assert.deepEqual(sent.map((b) => b.max_tokens), [65536, 6260]);
    assert.equal(t.stopReason, "end");
    assert.deepEqual(sent[1].messages, sent[0].messages, "the same request, not a new turn");
  });
  await withFetch([err402(6000, 5000), okText("fine")], async (sent) => {
    await run(mk("script", false));
    assert.deepEqual(sent.map((b) => b.max_tokens), [6000, 5000]);
  });
});

test("a request already below the reported allowance is not retried unchanged", async () => {
  await withFetch([err402(2048, 6260), okText("never")], async (sent) => {
    await assert.rejects(run(mk("tool", true)), (e) => !e.message.includes(LINK));
    assert.equal(sent.length, 1);
  });
});

test("zero usable allowance: no retry, one sanitised error", async () => {
  for (const afford of [0, 100]) {
    await withFetch([err402(2048, afford), okText("never")], async (sent) => {
      await assert.rejects(run(mk("tool", true)), (e) => /credit/i.test(e.message) && !e.message.includes(LINK) && !e.message.includes(KEY));
      assert.equal(sent.length, 1);
    });
  }
});

test("confirmed exhaustion (spending cap / no number): no retry", async () => {
  const cases = [{ status: 402, body: JSON.stringify({ error: { message: `Key spending limit exceeded. Visit ${LINK}`, code: 402 } }) }, { status: 402, body: "Insufficient credits" }, { status: 402, body: JSON.stringify({ error: { message: `You requested up to 6000 tokens, but can only afford 5000. Your spending limit has been reached.` } }) }];
  for (const c of cases) {
    await withFetch([c, okText("never")], async (sent) => {
      await assert.rejects(run(mk("script", false)));
      assert.equal(sent.length, 1);
    });
  }
});

test("a failed retry does not loop: one sanitised error", async () => {
  await withFetch([err402(6000, 5000), err402(5000, 4000), okText("never")], async (sent) => {
    await assert.rejects(run(mk("script", false)), (e) => !e.message.includes(LINK) && !/sk-or/.test(e.message));
    assert.equal(sent.length, 2);
  });
});

test("only 402 retries; other errors are sanitised and not retried", async () => {
  await withFetch([{ status: 500, body: `oops ${LINK} Bearer ${KEY} ${KEY}` }, okText("never")], async (sent) => {
    await assert.rejects(run(mk("tool", true)), (e) => /HTTP 500/.test(e.message) && !e.message.includes(LINK) && !e.message.includes("SECRETKEY"));
    assert.equal(sent.length, 1);
  });
});

test("a cap that cuts off an answer is not complete", async () => {
  await withFetch([okText("The answer begins and", "length")], async () => {
    const t = await run(mk("chat", false));
    assert.equal(t.stopReason, "max_tokens");
  });
});

test("a cap that cuts off a tool call: the partial call is dropped, never executed", async () => {
  const cut = sse({ choices: [{ delta: { tool_calls: [{ index: 0, id: "c1", function: { name: "web_fetch", arguments: '{"url":"https://exa' } }] } }] }, { choices: [{ delta: {}, finish_reason: "length" }] });
  await withFetch([cut], async () => {
    const t = await run(mk("tool", true));
    assert.equal(t.stopReason, "max_tokens");
    assert.equal(t.blocks.some((b) => b.type === "tool_use"), false);
  });
  // A whole call that finished normally is untouched.
  const whole = sse({ choices: [{ delta: { tool_calls: [{ index: 0, id: "c2", function: { name: "web_fetch", arguments: '{"url":"x"}' } }] }, finish_reason: "tool_calls" }] });
  await withFetch([whole], async () => {
    const t = await run(mk("tool", true));
    assert.equal(t.stopReason, "tool_use");
    assert.equal(t.blocks.filter((b) => b.type === "tool_use").length, 1);
  });
});

test("the retry resends only the one rejected request: earlier tool results and pending approvals are in it unchanged", async () => {
  const messages = [
    { role: "user", content: [{ type: "text", text: "send the cheque email" }] },
    { role: "assistant", content: [{ type: "tool_use", id: "t1", name: "send_mail", input: { to: "a" } }] },
    { role: "user", content: [{ type: "tool_result", toolUseId: "t1", content: "Sent. id 42" }] },
  ];
  await withFetch([err402(2048, 1000), okText("ok")], async (sent) => {
    await run(mk("tool", true, { messages }));
    assert.equal(sent.length, 2);
    assert.deepEqual(sent[1].messages, sent[0].messages);
    assert.equal(sent[1].messages.filter((m) => m.role === "tool").length, 1);
    assert.equal(sent[1].max_tokens, 1000);
  });
});

test("the key-management link and credentials never appear in any error text", () => {
  const dirty = `bad ${LINK} http://x.y/z Bearer ${KEY} ${KEY}`;
  const clean = oc.sanitiseError(dirty);
  assert.ok(!clean.includes("http") && !clean.includes("SECRETKEY") && !/Bearer/.test(clean));
  assert.ok(!oc.friendlyCapError(402, dirty).includes(LINK));
  assert.ok(!oc.friendlyCapError(500, dirty).includes("SECRETKEY"));
});
