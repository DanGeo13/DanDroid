// Decision Stage D: after you type a chat message, ChatGPT can suggest saving it as a loose end
// or to memory. Plain code first (own messages, sensible length, nothing private, not already saved); nothing is saved
// unless you tap Save.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { load } from "./_load.mjs";

process.env.MAUSDROID_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "md-dec-conv-"));
const m = await load("test/_conversation-notes-entry.ts");

const bot = m.createBot({ name: "Tester" });
const say = (text, extra = {}) => m.addMessage(bot.id, { role: "user", text, source: "you", status: "done", ...extra });
const noted = (id) => m.messages(bot.id, undefined, 1000).find((x) => x.id === id).noted;
const asked = [];
const model = async (kind, s) => {
  asked.push({ kind, ...s });
  if (kind === "commitment") return { key: /I'll|I will/.test(s.message) ? "yes" : "no" };
  return { key: /allergic|prefer/.test(s.message) ? "keep" : "skip" };
};
m.setConversationDeciderForTests(model, 500);

test("off by default: nothing is checked or suggested", { timeout: 20000 }, async () => {
  const msg = say("I'll call the plumber on Friday morning");
  assert.equal(await m.checkMessage(bot.id, msg), null);
  assert.equal(asked.length, 0);
  assert.equal(noted(msg.id), undefined);
});

test("plain code first: private-looking, short, other sources and attachments are never passed", () => {
  for (const t of ["my password is hunter2 for the bank", "the code is 482 913 for sign in", "card 4111 1111 1111 1111 expires soon", "use token abcdefghijklmnopqrstuvwxyz123456 please", "see https://example.com/x?session=abc for it", "ok thanks"])
    assert.equal(m.eligible({ role: "user", source: "you", text: t }), false, t);
  assert.equal(m.eligible({ role: "user", source: "Morning Brief", text: "I'll call the plumber on Friday" }), false);
  assert.equal(m.eligible({ role: "assistant", text: "I'll call the plumber on Friday" }), false);
  assert.equal(m.eligible({ role: "user", source: "you", text: "I'll call the plumber on Friday", attachments: [{ id: "f" }] }), false);
  assert.equal(m.eligible({ role: "user", source: "you", text: "I'll call the plumber on Friday" }), true);
});

test("on: a promise becomes a loose-end suggestion; only the message is passed; Save stores it", { timeout: 20000 }, async () => {
  m.setFeature("decisions.conversations", true);
  m.saveDecisionPrefs({ mode: "advisory" });
  const msg = say("I'll call the plumber on Friday morning");
  assert.equal(await m.checkMessage(bot.id, msg), "loose-end");
  assert.deepEqual(asked, [{ kind: "commitment", message: "I'll call the plumber on Friday morning" }]);
  assert.deepEqual(noted(msg.id), { kind: "loose-end", status: "suggested" });
  assert.equal(m.readMemory("about-me"), "", "nothing saved before you tap Save");
  assert.deepEqual(m.answerNote(bot.id, msg.id, "save"), { kind: "loose-end", status: "saved" });
  assert.match(m.readMemory("about-me"), /I'll call the plumber on Friday morning/);
  const item = m.structured(null).find((i) => /plumber/.test(i.text));
  assert.equal(item.kind, "open-loop");
  // Saving twice doesn't duplicate; the same message again isn't checked.
  m.answerNote(bot.id, msg.id, "save");
  assert.equal(m.readMemory("about-me").split("plumber").length - 1, 1);
  // Undo takes it out again, wherever it is tapped; saying it again and saving works.
  assert.deepEqual(m.answerNote(bot.id, msg.id, "undo"), { kind: "loose-end", status: "dismissed" });
  assert.doesNotMatch(m.readMemory("about-me"), /plumber/);
  const again = say("I'll call the plumber on Friday morning");
  await m.checkMessage(bot.id, again);
  m.answerNote(bot.id, again.id, "save");
  assert.match(m.readMemory("about-me"), /plumber/);
  const n = asked.length;
  assert.equal(await m.checkMessage(bot.id, say("I'll call the plumber on Friday morning")), null);
  assert.equal(asked.length, n);
});

test("on: something lasting becomes a remember suggestion; Not now hides it; small talk gets nothing", { timeout: 20000 }, async () => {
  const msg = say("Just so you know, I'm allergic to penicillin");
  assert.equal(await m.checkMessage(bot.id, msg), "remember");
  assert.deepEqual(m.answerNote(bot.id, msg.id, "dismiss"), { kind: "remember", status: "dismissed" });
  assert.doesNotMatch(m.readMemory("about-me"), /penicillin/);
  assert.throws(() => m.answerNote(bot.id, msg.id, "delete-everything"), /./, "dismissed stays dismissed, no other actions");
  const chat = say("the weather is lovely today");
  assert.equal(await m.checkMessage(bot.id, chat), null);
  assert.equal(noted(chat.id), undefined);
  assert.throws(() => m.answerNote(bot.id, chat.id, "save"), /no suggestion/);
});

test("invalid answers, errors, slow or Disabled: no suggestion (as before)", { timeout: 20000 }, async () => {
  m.setConversationDeciderForTests(async () => ({ key: "yes", fallback: "invalid-output" }), 500);
  assert.equal(await m.checkMessage(bot.id, say("I'll book the car service next week")), null);
  m.setConversationDeciderForTests(async () => { throw new Error("crash"); }, 500);
  assert.equal(await m.checkMessage(bot.id, say("I'll book the dentist next week")), null);
  m.setConversationDeciderForTests(() => new Promise((r) => setTimeout(() => r({ key: "yes" }), 2000)), 300);
  const t0 = Date.now();
  const slow = say("I'll renew the rego next month");
  assert.equal(await m.checkMessage(bot.id, slow), null);
  assert.ok(Date.now() - t0 < 1500, "didn't wait for the slow answer");
  m.setConversationDeciderForTests(model, 500);
  m.saveDecisionPrefs({ mode: "disabled" });
  const n = asked.length;
  assert.equal(await m.checkMessage(bot.id, say("I'll pay the water bill tomorrow")), null);
  assert.equal(asked.length, n);
});
