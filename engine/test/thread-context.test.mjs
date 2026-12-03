// Conversation context kept across AI switches: DanDroid's own thread record, working memory, and what each AI is sent.
// Mocked AIs only: no live email or messages.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { load } from "./_load.mjs";
import { fakeModel, startEngine } from "./_engine.mjs";

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "md-thread-"));
process.env.MAUSDROID_DATA_DIR = dataDir;
const tc = await load("src/thread-context.ts");
const rs = await load("src/request-size.ts");

const THREAD = "1a2203f8222fb8d5";
const gmailList = JSON.stringify({ messages: [{ threadId: THREAD, subject: "Referral follow-up", from: { name: "Castle Hill Medical Centre", email: "reception@castlehill.example" }, messageTimestamp: "30 Nov 2026", messageText: "Hello, we are following up on your referral. " + "Full private medical detail. ".repeat(40) }] });
const DRAFT = "Hi, yes please keep the referral.\nThanks, Sam";

test("tool results are saved as short summaries and the thread is remembered as a working item", () => {
  tc.recordUser("b1", "Check the clinic email about the referral");
  tc.recordTool("b1", "composio__GMAIL_FETCH_EMAILS", {}, gmailList, { provider: "a", model: "m1" });
  const m = tc.workingMemory("b1");
  assert.equal(m.items.length, 1);
  assert.match(m.items[0].label, /Referral follow-up/);
  assert.match(m.items[0].label, /Castle Hill Medical Centre/);
  assert.match(m.items[0].label, new RegExp(THREAD));
  assert.match(m.items[0].label, /30 Nov 2026/);
  assert.ok(m.items[0].label.length < 400, "only a short excerpt");
  assert.ok(!JSON.stringify(tc.turns("b1")).includes("Full private medical detail. Full private medical detail. Full private medical detail. Full private medical detail."), "no full body in the saved turns");
  const t = tc.turns("b1").at(-1);
  assert.deepEqual([t.role, t.provider, t.model, typeof t.at], ["tool", "a", "m1", "string"]);
});

test("a follow-up keeps the task and the saved item; a draft is kept exactly and shows in the context with its recipient", () => {
  tc.recordTool("b1", "reply_desk_draft", { id: "rd_1", text: DRAFT, to: "reception@castlehill.example" }, "Draft saved");
  tc.recordUser("b1", "Refer to the previous message");
  const m = tc.workingMemory("b1");
  assert.equal(m.task, "Check the clinic email about the referral", "a short follow-up doesn't replace the task");
  assert.equal(m.drafts[0].text, DRAFT);
  const block = tc.contextBlock("b1", { turns: "all", omitLatestUsers: 1, pending: [{ title: "Send email", detail: '{"to":"reception@castlehill.example","body":"' + DRAFT.replace("\n", "\\n") + '"}' }] });
  assert.ok(block.includes(DRAFT), "exact draft text");
  assert.match(block, /to reception@castlehill\.example/);
  assert.match(block, /NOT sent/);
  assert.match(block, new RegExp(`thread ${THREAD}`));
  assert.match(block, /Pending approval/);
  assert.match(block, /Castle Hill Medical Centre/);
  assert.ok(!block.includes("Refer to the previous message"), "the new message travels on its own");
  assert.equal(tc.workingMemory("b1").drafts[0].text, DRAFT, "building context changes nothing");
});

test("a finished, handled or cancelled task is removed from the working memory", () => {
  tc.recordUser("b2", "Reply to the clinic");
  tc.recordTool("b2", "composio__GMAIL_FETCH_EMAILS", {}, gmailList);
  tc.recordTool("b2", "reply_desk_draft", { id: "rd_9", text: "Yes please", to: "x@y.example" }, "ok");
  assert.deepEqual([tc.workingMemory("b2").items.length, tc.workingMemory("b2").drafts.length], [1, 1]);
  // handled in Reply Desk: that message's draft goes, the task ends when nothing is left
  tc.recordTool("b2", "reply_desk_mark", { id: "rd_9", status: "handled" }, "Marked");
  assert.equal(tc.workingMemory("b2").drafts.length, 0);
  assert.equal(tc.workingMemory("b2").items.length, 1, "the other item stays");
  // sent: everything is cleared
  tc.recordTool("b2", "reply_desk_draft", { id: "rd_9", text: "Yes please", to: "x@y.example" }, "ok");
  tc.recordTool("b2", "composio__GMAIL_SEND_EMAIL", { to: "x@y.example", body: "Yes please" }, "sent");
  assert.equal(tc.workingMemory("b2").task, undefined, "the task is over");
  assert.equal(tc.workingMemory("b2").items.length + tc.workingMemory("b2").drafts.length, 0);
  // a failed or declined send changes nothing
  tc.recordTool("b2", "composio__GMAIL_FETCH_EMAILS", {}, gmailList);
  tc.recordTool("b2", "reply_desk_draft", { id: "rd_9", text: "Yes please" }, "ok");
  tc.recordTool("b2", "composio__GMAIL_SEND_EMAIL", { body: "Yes please" }, "You said no.", { denied: true });
  assert.equal(tc.workingMemory("b2").drafts.length, 1, "a declined send leaves the draft");
  // cancelled by the person
  tc.recordUser("b2", "Cancel that");
  assert.deepEqual(tc.workingMemory("b2"), { items: [], drafts: [] });
  assert.equal(tc.memoryText("b2"), "");
});

test("over the size limit: oldest turns are condensed, the latest three stay in full, memory and the latest message are kept", () => {
  tc.recordUser("b3", "Check the clinic email about the referral");
  tc.recordTool("b3", "composio__GMAIL_FETCH_EMAILS", {}, gmailList);
  for (let i = 0; i < 30; i++) {
    tc.recordUser("b3", `question number ${i} ${"padding ".repeat(30).trim()}`);
    tc.recordAssistant("b3", `answer number ${i} ${"words ".repeat(60).trim()}`, { provider: i % 2 ? "a" : "b", model: "m" });
  }
  tc.recordUser("b3", "LATEST MESSAGE: what was the thread again?");
  const block = tc.contextBlock("b3", { turns: "all", maxChars: 3000 });
  assert.match(block, /Working memory/);
  assert.match(block, new RegExp(THREAD));
  assert.match(block, /LATEST MESSAGE: what was the thread again\?/);
  for (const i of [28, 29]) assert.ok(block.includes(`question number ${i} ${"padding ".repeat(30).trim()}`), `turn ${i} in full`);
  assert.ok(block.includes(`answer number 29 ${"words ".repeat(60).trim()}`));
  assert.ok(!block.includes(`question number 5 ${"padding ".repeat(30).trim()}`), "an old turn is not in full");
  assert.match(block, /Earlier in this chat \(shortened\)/);
  assert.match(block, /older turns? left out/);
  assert.ok(block.length < 3000 + 6000, "bounded");
  // The chat history sent to an API AI: the newest three turns are kept in full, the oldest are summarised.
  const big = (t) => ({ role: "user", content: [{ type: "text", text: t.repeat(2000) }] });
  const reply = (t) => ({ role: "assistant", content: [{ type: "text", text: t }] });
  const h = [];
  for (let i = 0; i < 12; i++) h.push(big(`q${i} `), reply(`a${i}`));
  const r = rs.trimHistory(h, 4000, 3);
  assert.ok(r.summarised > 0);
  const text = JSON.stringify(r.messages);
  for (const i of [9, 10, 11]) assert.ok(text.includes(`q${i} q${i}`), `latest turn q${i} kept`);
  assert.ok(text.includes("Earlier in this chat"));
  assert.equal(rs.trimHistory(h, 4000).messages.filter((m) => JSON.stringify(m).includes("q10 ".repeat(50))).length, 0, "the default still keeps only the newest turn in full");
});

test("no key, credential or full message body reaches the working memory, the saved turns or the log", () => {
  const logs = [];
  const real = console.log;
  console.log = (...a) => logs.push(a.join(" "));
  try {
    tc.recordUser("b4", "Use my key sk-or-v1-SECRETKEY1234567890 and password: hunter2hunter2 for the account");
    tc.recordTool("b4", "composio__GMAIL_FETCH_EMAILS", { token: "ya29.ACCESSTOKENVALUE" }, JSON.stringify({ threadId: THREAD, subject: "Hi", from: "a@b.example", messageText: "Authorization: Bearer abc123SECRETbearer " + "BODYBODY ".repeat(80), accountId: "0123456789abcdef0123456789abcdef" }));
    tc.recordTool("b4", "web_fetch", {}, "api_key=AKIAFAKEKEYVALUE99 https://x.example/cb?code=SECRETCODE card 4111 1111 1111 1111");
  } finally {
    console.log = real;
  }
  const everything = JSON.stringify([tc.workingMemory("b4"), tc.turns("b4"), tc.memoryText("b4"), tc.contextBlock("b4", { turns: "all" })]) + logs.join("\n");
  for (const bad of ["SECRETKEY1234567890", "hunter2hunter2", "ACCESSTOKENVALUE", "abc123SECRETbearer", "0123456789abcdef0123456789abcdef", "AKIAFAKEKEYVALUE99", "SECRETCODE", "4111 1111 1111 1111"]) assert.ok(!everything.includes(bad), `${bad} must not be saved`);
  assert.ok(!everything.includes("BODYBODY ".repeat(20)), "no full body");
  assert.match(tc.workingMemory("b4").items[0].label, new RegExp(THREAD), "the thread id is kept");
});

// ---------- the real engine, with stand-in AIs ----------
async function rig(handlers) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "md-ctx-"));
  let e = await startEngine({ dir });
  const models = [];
  const ids = [];
  for (const [i, h] of handlers.entries()) {
    const m = await fakeModel(h);
    models.push(m);
    const id = (await e.call("/api/endpoints", "POST", { label: `Fake${"AB"[i]}`, baseUrl: m.url.replace(/\/v1$/, ""), needsKey: false })).data.id;
    await e.call(`/api/settings/providers/${id}`, "PUT", { enabled: true, defaultModel: "fake" });
    ids.push(id);
  }
  await e.call("/api/settings/general", "PUT", { providerOrder: ids });
  const bot = (await e.call("/api/state")).data.bots[0];
  await e.call(`/api/bots/${bot.id}`, "PATCH", { providerId: ids[0], model: "fake" });
  return { dir, models, ids, bot, e, get call() { return this.e.call; }, seed, done };
}
/** Saves a thread record for the bot, like earlier chat would have, while the engine is stopped. */
async function seed(r, thread) {
  await r.e.stop();
  fs.mkdirSync(path.join(r.dir, "chats"), { recursive: true });
  fs.writeFileSync(path.join(r.dir, "chats", `thread-${r.bot.id}.json`), JSON.stringify(thread));
  r.e = await startEngine({ dir: r.dir });
}
async function done() { for (const m of this.models) m.close(); await this.e.stop(); }
const saved = (r) => JSON.parse(fs.readFileSync(path.join(r.dir, "chats", `thread-${r.bot.id}.json`), "utf8"));
const chat = async (r) => (await r.e.call(`/api/bots/${r.bot.id}/messages`)).data;
const sys = (body) => body.messages.filter((m) => m.role === "system").map((m) => (typeof m.content === "string" ? m.content : JSON.stringify(m.content))).join("\n");

const seeded = () => ({
  turns: [
    { at: "2026-11-30T22:00:00.000Z", role: "user", text: "Check the clinic email about the referral" },
    { at: "2026-11-30T22:00:05.000Z", role: "tool", tool: "composio__GMAIL_FETCH_EMAILS", text: `composio__GMAIL_FETCH_EMAILS: 1 item: subject "Referral follow-up", from Castle Hill Medical Centre, thread ${THREAD}`, provider: "claude", model: "opus" },
    { at: "2026-11-30T22:00:09.000Z", role: "assistant", text: "Castle Hill Medical Centre replied on 30 Nov asking whether the referral is still wanted.", provider: "claude", model: "opus" },
    { at: "2026-11-30T22:01:00.000Z", role: "user", text: "Draft a yes" },
    { at: "2026-11-30T22:01:04.000Z", role: "assistant", text: "Draft ready for your approval.", provider: "claude", model: "opus" },
  ],
  memory: {
    task: "Reply to the clinic about the referral",
    items: [{ key: THREAD, label: `subject "Referral follow-up", from Castle Hill Medical Centre, date 30 Nov, thread ${THREAD}, excerpt "whether referral still wanted"` }],
    drafts: [{ key: "rd_1", to: "reception@castlehill.example", text: DRAFT, at: "2026-11-30T22:01:03.000Z" }],
  },
});

test("switch from one AI to another mid-task: the new AI gets the full working memory and the latest turns; the draft is unchanged and not sent", async () => {
  const r = await rig([() => ({ status: 500, error: "down" }), (b) => ({ text: sys(b).includes(THREAD) ? `Carrying on with thread ${THREAD}` : "Which email?" })]);
  try {
    await r.seed(r, seeded());
    const before = JSON.stringify(saved(r).memory);
    await r.call(`/api/bots/${r.bot.id}/messages`, "POST", { text: "Go ahead. My key is sk-or-v1-SECRETKEY1234567890" });
    await r.e.until(async () => (await chat(r)).some((m) => m.text === `Carrying on with thread ${THREAD}`), "B answers", 20000);
    const a = sys(r.models[0].seen[0]);
    const b = sys(r.models[1].seen[0]);
    assert.equal(a.includes(THREAD) && a.includes(DRAFT), true, "the first AI had it too");
    for (const must of [THREAD, "Castle Hill Medical Centre", "Reply to the clinic about the referral", DRAFT, "reception@castlehill.example", "NOT sent", "Draft ready for your approval.", "Draft a yes"]) assert.ok(b.includes(must), `B was sent: ${must}`);
    const lastUser = r.models[1].seen[0].messages.filter((m) => m.role === "user").at(-1);
    assert.match(JSON.stringify(lastUser.content), /Go ahead/, "the latest message is sent");
    const msgs = await chat(r);
    assert.ok(msgs.some((m) => /^Switched to FakeB for this reply because FakeA /.test(m.text)), "the switch note stays");
    assert.equal(msgs.filter((m) => m.role === "tool").length, 0, "nothing was run or sent");
    await r.e.stop();
    const after = saved(r);
    assert.equal(JSON.stringify(after.memory), before, "draft and memory untouched by the switch");
    assert.equal(after.memory.drafts[0].text, DRAFT);
    const last = after.turns.filter((t) => t.role === "assistant").at(-1);
    assert.deepEqual([last.text, last.provider === r.ids[1], last.model], [`Carrying on with thread ${THREAD}`, true, "fake"], "the reply is saved with its AI and model");
    assert.ok(!JSON.stringify(after).includes("SECRETKEY1234567890"), "the key is never saved");
    assert.ok(!r.e.log().includes("SECRETKEY1234567890") && !r.e.log().includes(DRAFT.slice(0, 20)), "nothing sensitive in the log");
    r.e = await startEngine({ dir: r.dir });
  } finally {
    await r.done();
  }
});

test("'Refer to the previous message' is answered from the saved thread item, not a fresh question", async () => {
  const r = await rig([(b) => ({ text: sys(b).includes(THREAD) ? `That is the ${THREAD} email from Castle Hill Medical Centre.` : "Which message do you mean?" })]);
  try {
    await r.seed(r, seeded());
    await r.call(`/api/bots/${r.bot.id}/messages`, "POST", { text: "Refer to the previous message" });
    const msgs = await r.e.until(async () => { const m = await chat(r); return m.some((x) => x.role === "assistant" && x.status === "done" && x.text) && m; }, "answer");
    assert.ok(msgs.some((m) => m.text === `That is the ${THREAD} email from Castle Hill Medical Centre.`));
    assert.ok(!msgs.some((m) => m.text === "Which message do you mean?"));
    await r.e.stop();
    assert.equal(saved(r).memory.task, "Reply to the clinic about the referral", "the follow-up didn't replace the task");
    r.e = await startEngine({ dir: r.dir });
  } finally {
    await r.done();
  }
});

test("cancelling in the chat clears the saved memory so the next AI isn't told about it", async () => {
  const r = await rig([(b) => ({ text: "ok" })]);
  try {
    await r.seed(r, seeded());
    await r.call(`/api/bots/${r.bot.id}/messages`, "POST", { text: "Cancel that" });
    await r.e.until(async () => (await chat(r)).some((x) => x.role === "assistant" && x.text === "ok"), "answer");
    assert.ok(!sys(r.models[0].seen[0]).includes(DRAFT));
    assert.ok(!sys(r.models[0].seen[0]).includes("Working memory"));
  } finally {
    await r.done();
  }
});
