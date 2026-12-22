// Smaller requests: tool lists, routine instructions, chat history, and the size log.
import { test } from "node:test";
import assert from "node:assert/strict";
import { load } from "./_load.mjs";
import { fakeModel, startEngine, useModel } from "./_engine.mjs";

const rs = await load("src/request-size.ts");
const text = (role, t) => ({ role, content: [{ type: "text", text: t }] });
const call = (id, name) => ({ role: "assistant", content: [{ type: "tool_use", id, name, input: { secret_arg: "x" } }] });
const result = (id, t, isError) => ({ role: "user", content: [{ type: "tool_result", toolUseId: id, content: t, isError }] });
const filler = (n) => "word ".repeat(n);

test("a request over a model's limit is trimmed, not sent as it was", () => {
  const history = [];
  for (let i = 0; i < 12; i++) history.push(text("user", `old question ${i} ${filler(800)}`), text("assistant", `old answer ${i}`));
  history.push(text("user", "what is on today?"));
  const big = rs.prepareRequest({ system: "You are a bot.", history, tools: [], limitTokens: 100_000 });
  assert.equal(big.outcome, "sent");
  const small = rs.prepareRequest({ system: "You are a bot.", history, tools: [], limitTokens: 6_000 });
  assert.equal(small.outcome, "trimmed");
  assert.ok(small.tokens.total <= 6_000, `fits: ${small.tokens.total}`);
  assert.ok(small.tokens.total < big.tokens.total);
  assert.match(JSON.stringify(small.messages[0]), /Earlier in this chat/);
  // Something that can't be made to fit is reported, never dropped.
  const huge = rs.prepareRequest({ system: "s", history: [text("user", filler(40_000))], tools: [], limitTokens: 5_000 });
  assert.equal(huge.outcome, "too-large");
  assert.ok(JSON.stringify(huge.messages).includes(filler(100)));
});

test("the latest message, tool work of this turn and its results survive trimming", () => {
  const history = [];
  for (let i = 0; i < 40; i++) history.push(text("user", `old ${i} ${filler(900)}`), call(`o${i}`, "web_fetch"), result(`o${i}`, filler(900)), text("assistant", "ok"));
  history.push(text("user", "LATEST: send the cheque email"), call("c1", "composio__GMAIL_SEND_EMAIL"), result("c1", "Sent. message id 42"), call("c2", "calendar_create_event"), result("c2", "Created event 7"));
  const out = rs.trimHistory(history, 8_000);
  const json = JSON.stringify(out.messages);
  assert.ok(out.summarised > 0);
  assert.ok(json.includes("LATEST: send the cheque email"));
  assert.ok(json.includes("Sent. message id 42") && json.includes("Created event 7"));
  assert.deepEqual(out.messages.slice(-4), history.slice(-4), "this turn is unchanged");
  // No tool result is left without its call.
  const uses = new Set(), results = [];
  for (const m of out.messages) for (const b of m.content) { if (b.type === "tool_use") uses.add(b.id); if (b.type === "tool_result") results.push(b.toolUseId); }
  for (const r of results) assert.ok(uses.has(r), `result ${r} has its call`);
  // The summary names tools but holds no raw tool output.
  assert.ok(!JSON.stringify(out.messages[0]).includes("secret_arg"));
});

test("tools: only the routine's allowed tools are sent; descriptions are shortened", () => {
  const mk = (name, d = "Does a thing. More detail that the model rarely needs, " + filler(60)) => ({ spec: { name, description: d, inputSchema: { type: "object", properties: { q: { type: "string", description: filler(60) } } } } });
  const all = ["web_fetch", "web_search", "morning_brief_prepare", "morning_brief_publish", "bot_edit", "routine_create", "browser_open", "composio__GMAIL_FETCH_EMAILS"].map((n) => mk(n));
  const names = (l) => l.map((t) => t.spec.name);
  const brief = rs.filterTools(all, rs.routineAllowlist({ system: "morning-brief", title: "Morning Brief" }));
  assert.deepEqual(names(brief), ["web_fetch", "morning_brief_prepare", "morning_brief_publish", "composio__GMAIL_FETCH_EMAILS"]);
  assert.deepEqual(names(rs.filterTools(all, rs.routineAllowlist({ allowedTools: ["web_*"] }))), ["web_fetch", "web_search"]);
  assert.ok(rs.routineAllowlist({ title: "School monitor" }) && rs.routineAllowlist({ title: "Clinic referral watch" }));
  assert.equal(rs.routineAllowlist({ title: "Anything else" }), null);
  assert.equal(rs.filterTools(all, null).length, all.length, "no list: unchanged");
  assert.ok(!names(rs.filterTools(all, rs.routineAllowlist({ system: "morning-brief" }))).includes("bot_edit"));
  const slim = rs.slimSpec(all[0].spec);
  assert.equal(slim.description, "Does a thing.");
  assert.ok(slim.inputSchema.properties.q.description.length <= 90);
  assert.equal(slim.name, "web_fetch");
});

test("routine instructions: lists and examples trimmed, steps kept, short ones untouched", () => {
  const short = "1. Do this.\n2. Do that.";
  assert.equal(rs.shortenInstructions(short), short);
  const long = ["Check the school notices.", "1. Open the Compass feed.", "2. Tell me what matters.", "Examples:", "  Example notice one " + filler(200), "", ...Array.from({ length: 80 }, (_, i) => `- Student ${i} ${filler(10)}`), "", "Stop after the notices."].join("\n");
  const out = rs.shortenInstructions(long);
  assert.ok(out.length < long.length / 2);
  for (const keep of ["Check the school notices.", "1. Open the Compass feed.", "2. Tell me what matters.", "Stop after the notices."]) assert.ok(out.includes(keep), keep);
  assert.ok(!out.includes("Example notice one"));
  assert.match(out, /left out/);
});

test("token estimates are logged without message text or credentials", () => {
  const lines = [];
  const orig = console.log;
  console.log = (...a) => lines.push(a.join(" "));
  try {
    const secret = "sk-SECRET-KEY-123";
    const req = rs.prepareRequest({ system: `Persona. ${secret}`, history: [text("user", "my private message about Jo")], tools: [] });
    rs.logRequest({ bot: "Maus", provider: "local", model: "m1", routineId: "rt_1", tokens: req.tokens, outcome: req.outcome });
  } finally {
    console.log = orig;
  }
  const line = lines.join("\n");
  assert.match(line, /bot="Maus" provider=local model=m1 routine=rt_1 outcome=sent estimated_tokens: instructions=\d+ tools=\d+ history=\d+ tool_results=\d+ total=\d+/);
  assert.ok(!/private message|SECRET|Persona/.test(line));
  assert.equal(rs.recentRequests().at(-1).routineId, "rt_1");
});

test("end to end: a routine run only sends its allowed tools, and the log has numbers only", async () => {
  const m = await fakeModel(() => ({ text: "done" }));
  const e = await startEngine();
  try {
    await useModel(e, m.url);
    const bot = (await e.call("/api/state")).data.bots[0];
    const rt = await e.call("/api/routines", "POST", { botId: bot.id, title: "Tiny", prompt: "Say hi PRIVATE-PROMPT-WORDS", schedule: { kind: "daily", time: "07:00" }, allowedTools: ["web_fetch", "notify_user"] });
    assert.equal(rt.status, 200);
    await e.call(`/api/routines/${rt.data.id}/run`, "POST", {});
    const req = await e.until(async () => m.seen.find((b) => /PRIVATE-PROMPT-WORDS/.test(JSON.stringify(b.messages))), "routine request");
    assert.deepEqual((req.tools ?? []).map((t) => t.function?.name).sort(), ["notify_user", "web_fetch"]);
    await e.call(`/api/bots/${bot.id}/messages`, "POST", { text: "plain chat" });
    const chat = await e.until(async () => m.seen.find((b) => /plain chat/.test(JSON.stringify(b.messages))), "chat request");
    assert.ok((chat.tools ?? []).length > 2, "ordinary chats keep the bot's tools");
    const log = await e.until(async () => e.log().includes("routine=rt_") && e.log(), "request log");
    assert.match(log, /\[request\] bot="[^"]+" provider=standin model=fake routine=rt_\w+ outcome=sent estimated_tokens:/);
    assert.ok(!/PRIVATE-PROMPT-WORDS|plain chat/.test(log.split("\n").filter((l) => l.startsWith("[request]")).join("\n")));
  } finally {
    await e.stop();
    m.close();
  }
});
