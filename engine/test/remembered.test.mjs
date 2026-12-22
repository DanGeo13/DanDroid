// "I'll remember: …" with Undo: every saved detail shows in the chat, says where it came from, can be undone or
// forgotten by asking, and never comes back by itself. Passwords and codes are never kept.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { load } from "./_load.mjs";
import { fakeModel, startEngine, useModel } from "./_engine.mjs";

process.env.MAUSDROID_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "md-rem-"));
const m = await load("test/_remembered-entry.ts");
const bot = m.createBot({ name: "Tester" });
const say = (text) => m.addMessage(bot.id, { role: "user", text, source: "you", status: "done" });
const save = (text, extra = {}) => m.remember({ text, where: "me", botId: bot.id, ...extra });
const notes = () => m.messages(bot.id, undefined, 1000).filter((x) => x.remembered);

test("a saved detail shows in the chat with where it came from; Undo takes out only that line", async () => {
  m.writeMemory("about-me", "Typed by hand, no last line break\n\n# A heading\n- 2026-01-01: Kim is vegetarian too\n- old line");
  say("Can you plan dinner? Kim is vegetarian, by the way");
  const before = m.readMemory("about-me");
  assert.equal(save("Kim is vegetarian").status, "saved");
  assert.equal(notes().at(-1).text, "I'll remember: Kim is vegetarian");
  const [r] = m.listRemembered();
  assert.equal(r.text, "Kim is vegetarian");
  assert.match(r.from, /^Saved on \d+ \w+ by Tester, after you said “Can you plan dinner\? Kim is vegetarian, by the way”$/);
  assert.equal(save("Kim is  vegetarian").status, "already", "not saved twice");
  assert.equal(notes().length, 1);

  assert.deepEqual(m.undoRemembered(r.id), { ok: true, wasThere: true });
  assert.equal(m.readMemory("about-me"), `${before}\n`, "every other line is untouched");
  assert.equal(notes().at(-1).text, "Undone. I won't remember that.");
  assert.deepEqual(m.listRemembered(), []);
  await new Promise((r) => setTimeout(r, 400)); // saved to disk
  assert.ok(!fs.readFileSync(path.join(process.env.MAUSDROID_DATA_DIR, "remembered.json"), "utf8").includes("vegetarian"), "no copy is left in the record");
  assert.deepEqual(m.undoRemembered(r.id), { ok: true, wasThere: false }, "twice is harmless");
  assert.throws(() => m.undoRemembered("nope"), /no longer in the list/);
});

test("undone stays undone until he says it again", () => {
  assert.equal(save("Kim is vegetarian").status, "refused");
  assert.equal(save("Kim is vegetarian", { via: "Morning Brief" }).status, "refused");
  say("Actually do remember that Kim is vegetarian");
  assert.equal(save("Kim is vegetarian").status, "saved");
});

test("passwords, codes, keys and card numbers are never kept, in notes, facts or from paired apps", async () => {
  const n = notes().length;
  for (const t of ["The wifi password is hunter2", "Bank PIN: 4821", "His card is 4111 1111 1111 1111", "The verification code is 482913", "key sk-abcdefghijklmnopqrstuvwx"]) {
    assert.equal(save(t).status, "refused", t);
    assert.equal(save(t, { where: "fact", category: "home" }).status, "refused", t);
  }
  const r = await m.handleMemoryMcp({ id: 1, method: "tools/call", params: { name: "memory_save", arguments: { note: "alarm password is swordfish" } } });
  assert.match(r.body.error.message, /never keeps/);
  assert.doesNotMatch(m.readMemory("about-me"), /hunter2|4821|4111|swordfish/);
  assert.equal(notes().length, n);
  assert.equal(save("Prefers the Parramatta store, postcode 2150").status, "saved", "ordinary numbers are fine");
});

test("facts work the same way and reach each bot's instructions", () => {
  say("Leo has swimming on Tuesdays");
  assert.equal(save("Leo has swimming on Tuesdays", { where: "fact", category: "family" }).status, "saved");
  assert.match(m.memoryContext(bot.id), /# Details the person mentioned\n- \d{4}-\d\d-\d\d: Leo has swimming on Tuesdays \(family\)/);
  m.undoRemembered(m.listRemembered()[0].id);
  assert.equal(m.listFacts().length, 0);
  assert.doesNotMatch(m.memoryContext(bot.id), /swimming/);
  for (let i = 0; i < 60; i++) m.addFact("test", `Number ${i} ${"x".repeat(90)}`);
  assert.ok(m.factsContext().length < 1600, "stays small");
  assert.match(m.factsContext(), /Number 59/);
  for (const f of m.listFacts().slice()) m.forgetDetail(bot.id, f.text);
  assert.equal(m.listFacts().length, 0);
});

test("forget by asking: the last one, by its words, and never a guess", () => {
  say("Sam likes the window seat");
  save("Sam likes the window seat");
  assert.deepEqual(m.forgetDetail(bot.id, "that"), { forgot: "Sam likes the window seat" });
  save("Biscuit the dog eats at six", { via: "Test" });
  save("Biscuit the dog hates storms", { via: "Test" });
  const before = m.readMemory("about-me");
  assert.equal(m.forgetDetail(bot.id, "Biscuit").choices.length, 2);
  assert.equal(m.readMemory("about-me"), before, "two matches: nothing removed");
  assert.deepEqual(m.forgetDetail(bot.id, "Biscuit hates storms"), { forgot: "Biscuit the dog hates storms" });
  assert.match(m.readMemory("about-me"), /eats at six/);
  assert.deepEqual(m.forgetDetail(bot.id, "the unicorn"), {});
  assert.deepEqual(m.forgetDetail(bot.id, "about the"), {}, "no real words: nothing");
});

test("a bot's own notes from a routine stay quiet; what a routine saves about him says so", () => {
  const n = notes().length;
  m.remember({ text: "Brief works best under 200 words", where: "bot", botId: bot.id, via: "Morning Brief" });
  assert.equal(notes().length, n);
  save("School fete is in March", { via: "Morning Brief" });
  assert.equal(notes().at(-1).source, "Morning Brief");
  assert.match(m.listRemembered()[0].from, /by Morning Brief$/);
});

test("a heads-up about someone shows what was remembered about them, and only them", async () => {
  await m.notifyUser({ title: "Dinner with Kim at 7", body: "Leave by 6:30 pm", type: "bot-alert", priority: "high" });
  await m.notifyUser({ title: "Kimberley road closed", body: "Leave early", type: "bot-alert", priority: "high" });
  const by = Object.fromEntries(m.headsUps().map((h) => [h.title, h.remembered]));
  assert.match(by["Dinner with Kim at 7"].text, /^Kim is vegetarian/);
  assert.match(by["Dinner with Kim at 7"].from, /^Saved on /);
  assert.equal(by["Kimberley road closed"], undefined);
});

test("in a chat: the bot saves, he undoes, then asks to forget", { timeout: 40000 }, async () => {
  const model = await fakeModel((body) => {
    const last = body.messages.at(-1);
    const said = JSON.stringify(last.content ?? "");
    if (last.role === "tool") return { text: "Okay." };
    if (/Forget that/.test(said)) return { tool: "forget_memory", args: { what: "last" } };
    if (/allergic/.test(said)) return { tool: "memory_save", args: { note: "Allergic to penicillin", scope: "me" } };
    if (/aisle/.test(said)) return { tool: "remember_fact", args: { category: "travel", text: "Prefers aisle seats" } };
    return { text: "ok" };
  });
  const e = await startEngine({});
  try {
    await useModel(e, model.url);
    const main = (await e.call("/api/state")).data.bots.find((b) => b.name === "Main");
    const msgs = async () => (await e.call(`/api/bots/${main.id}/messages`)).data;
    const send = async (text, n) => {
      await e.call(`/api/bots/${main.id}/messages`, "POST", { text });
      await e.until(async () => (await msgs()).filter((x) => x.role === "assistant" && x.text === "Okay." && x.status === "done").length >= n, text, 10000);
    };
    await send("By the way I'm allergic to penicillin", 1);
    const line = (await msgs()).find((x) => x.remembered);
    assert.equal(line.text, "I'll remember: Allergic to penicillin");
    assert.match((await e.call("/api/remembered")).data[0].from, /by Main, after you said “By the way I'm allergic to penicillin”/);
    assert.equal((await e.call(`/api/remembered/${line.remembered.id}/undo`, "POST")).status, 200);
    assert.doesNotMatch((await e.call("/api/memory/about-me")).data.text, /penicillin/);
    assert.equal((await e.call("/api/remembered/none/undo", "POST")).status, 400);
    await send("I like the aisle seat", 2);
    assert.equal((await e.call("/api/remembered")).data[0].text, "Prefers aisle seats");
    await send("Forget that", 3);
    assert.deepEqual((await e.call("/api/remembered")).data, []);
    assert.equal((await e.call("/api/activity")).data.facts.length, 0);
  } finally {
    await e.stop();
    model.close();
  }
});
