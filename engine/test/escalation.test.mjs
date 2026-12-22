import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import { load } from "./_load.mjs";

const dir = fs.mkdtempSync(os.tmpdir() + "/escalation-");
process.env.MAUSDROID_DATA_DIR = dir;
const { checkAnswer, escalation } = await load("src/routing/validate.ts");
const r = await load("test/_routing.mjs");
const answer = { text: "Done", toolResults: [], toolsOffered: true };
test("only short opening capability refusals trigger a retry when tools are offered", () => {
  for (const text of [
    "I can't see any meetings tomorrow, so you're free",
    "I can't find a cheaper option than $40",
    "I can't make that decision for you, but here are the pros and cons",
    "Here is the schedule. I can't access your calendar.",
    "I can't help. Check your calendar.",
    "I can't access your calendar. " + "More details. ".repeat(30),
  ]) assert.ok(checkAnswer({ ...answer, text }).ok, text);
  for (const text of [
    "I can't access your calendar.",
    "I'm unable to browse the internet, so I can't check that.",
    "I don’t have access to your email.",
    "I don't have the ability to directly send messages.",
  ]) {
    assert.equal(checkAnswer({ ...answer, text }).ok, false, text);
    assert.ok(checkAnswer({ ...answer, text, toolsOffered: false }).ok, text);
  }
});

test("plain checks and retry limits", () => {
  for (const patch of [
    { text: "  " }, { stopReason: "max_tokens" }, { stopReason: "length" },
    { toolResults: [{ isError: true }] }, { expectJson: true }, { checksFailed: true },
  ]) assert.ok(checkAnswer({ ...answer, ...patch }).why);
  assert.ok(checkAnswer({ ...answer, text: "[]", expectJson: true, toolResults: [{ isError: true }, {}] }).ok);
  assert.ok(checkAnswer({ ...answer, text: "The lookup failed", toolResults: [{ isError: true }] }).ok);
  const weak = { ...answer, text: "" };
  const p = { subId: "chatgpt" };
  assert.equal(escalation(r.pickModel(p, "Plan a whole-school strategy"), weak, false, false), undefined);
  assert.equal(escalation(r.pickModel(p, "hi"), weak, false, true), undefined);
  const api = { id: "test" };
  r.saveLadder(api.id, { light: "a", standard: "b", heavy: "c" });
  const next = escalation(r.pickModel(api, "hi"), weak, false, false);
  const second = r.pickModel(api, "hi", next);
  assert.equal(second.model, "b");
  assert.equal(escalation(second, weak, false, false), undefined);
});

test("only the refused model loses that effort", () => {
  r.saveSlots({ quick: { model: "a", effort: "high" }, everyday: { model: "b", effort: "high" } });
  r.markEffortUnsupported("a", "high");
  const p = { subId: "chatgpt" };
  assert.equal(r.pickModel(p, "hi").effort, "medium");
  assert.equal(r.pickModel(p, "Explain rain").effort, "high");
});

test("chat keeps both weak replies and the note, and never repeats an action", async () => {
  const subs = dir + "/subs";
  for (const d of ["bin", "lib", "home/chatgpt/.codex"]) fs.mkdirSync(subs + "/" + d, { recursive: true });
  for (const file of ["lib/ld-musl-aarch64.so.1", "lib/libstdc++.so.6", "home/chatgpt/.codex/auth.json"]) fs.writeFileSync(subs + "/" + file, "{}");
  r.ensureDefaultBots();
  const bot = r.mainBot();
  r.updateSettings(s => { s.providers.find(p => p.id === "chatgpt").enabled = true; });
  r.updateBot(bot.id, { providerId: "chatgpt", model: "auto" });
  const tools = await r.toolsFor(bot, false, true);
  for (const acts of [false, true]) {
    const name = tools.find(t => Boolean(t.risk || t.alwaysAsk) === acts).spec.name;
    fs.writeFileSync(subs + "/bin/codex", `#!/bin/sh
[ "$1" = app-server ] && exit 1
echo '{"type":"thread.started","thread_id":"t1"}'
echo '{"type":"item.started","item":{"type":"mcp_tool_call","tool":"${name}","id":"1"}}'
echo '{"type":"item.completed","item":{"type":"mcp_tool_call","tool":"${name}","id":"1"}}'
echo '{"type":"item.completed","item":{"type":"agent_message","text":"I cannot access your calendar."}}'
echo '{"type":"turn.completed"}'
`, { mode: 0o755 });
    const start = r.messages(bot.id).length;
    r.sendToBot(bot.id, "hi");
    for (let i = 0; i < 500 && r.isBusy(bot.id); i++) await new Promise(resolve => setTimeout(resolve, 10));
    assert.ok(!r.isBusy(bot.id));
    const chat = r.messages(bot.id).slice(start).filter(m => m.role !== "tool");
    const replies = chat.filter(m => m.role === "assistant");
    assert.deepEqual(replies.map(m => m.route?.tier), acts ? ["quick"] : ["quick", "everyday"], JSON.stringify(chat));
    assert.ok(replies.every(m => m.text === "I cannot access your calendar."));
    if (!acts) {
      assert.equal(chat.at(-2).role, "note");
      assert.match(chat.at(-2).text, /Checked again/);
      assert.equal(replies[1].route.escalatedFrom, "quick");
      assert.ok(r.smartModelSettings().recent[0].why);
    }
  }
});
