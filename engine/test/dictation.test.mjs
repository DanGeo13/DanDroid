// Dictation: the best guess, tidied with plain code (no AI). Half of this checks what must NOT change.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { load } from "./_load.mjs";
import { startEngine } from "./_engine.mjs";

process.env.MAUSDROID_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "md-dict-"));
const m = await load("test/_dictation-entry.ts");
const MINE = [{ word: "Odette", heardAs: ["oh debt", "a debt"] }, { word: "Compass" }, { word: "Will" }, { word: "Priya" }, { word: "Sam" }, { word: "Year 6 camp" }, { word: "O'Brien" }, { word: "Parramatta" }];

const FIXED = [
  // um, uh, er
  ["Um, can you check my calendar", "Can you check my calendar"],
  ["I, um, need to call Mum", "I need to call Mum"],
  ["send uh the report", "send the report"],
  ["buy milk, um, eggs and bread", "buy milk, eggs and bread"],
  ["Is it on Friday, uh?", "Is it on Friday?"],
  ["So er what time is it", "So what time is it"],
  ["Umm uhh remind me tomorrow", "Remind me tomorrow"],
  // doubled small words
  ["Put it on the the calendar", "Put it on the calendar"],
  ["I I want to to go", "I want to go"],
  ["The, the report is late", "The report is late"],
  // his words
  ["tell oh debt I'm late", "tell Odette I'm late"],
  ["email odette about compass", "email Odette about Compass"],
  ["ask o'brien for the form", "ask O'Brien for the form"],
  ["odette's lunch is in parramatta", "Odette's lunch is in Parramatta"],
  // scratch that
  ["Email Sam. Scratch that. Email Priya.", "Email Priya."],
  ["Buy milk. Call the plumber, scratch that, call the electrician", "Buy milk. Call the electrician"],
  ["remind me at 5 scratch that remind me at 6", "Remind me at 6"],
  ["Book lunch at 12.30 p.m. in the city. Scratch that.", "Book lunch at 12.30 p.m. in the city. Scratch that."],
  ["Buy milk. Book a table for 6. Strike that.", "Buy milk."],
  // corrections he spoke
  ["Set it for 3 pm, no sorry, 4 pm", "Set it for 4 pm"],
  ["Set it for 3 pm. No, sorry, 4 pm.", "Set it for 4 pm."],
  ["Meet on Tuesday, I mean Wednesday at noon", "Meet on Wednesday at noon"],
  ["Meet on Tuesday no sorry on Wednesday", "Meet on Wednesday"],
  ["Finish before Monday, no sorry, Tuesday", "Finish before Tuesday"],
  ["Order 5, actually make that 6 chairs", "Order 6 chairs"],
  ["book it for seven o'clock, or rather half past seven", "book it for half past seven"],
  ["Remind me at 3, no sorry, 4 pm", "Remind me at 4 pm"],
  ["Pay $20, no wait, $30 to the class fund", "Pay $30 to the class fund"],
  ["Email Sam, sorry I mean Priya, about camp", "Email Priya, about camp"],
  ["Um, email oh debt on on Monday, no sorry, Tuesday", "Email Odette on on Tuesday"],
];
const KEPT = [
  "uh huh, that works", "Uh-uh, not today", "Take her to the ER now", "the drum and the hum", "Write \"um\" on the board",
  "I had had enough", "He said that that was fine", "It was very very good", "Bye bye", "No no, leave it", "Call me on 0412 345 678",
  "The code is 1 1 2 2", "I gave it to her er's friend's", "Come in in the morning", "so so tired",
  "Do not send it", "Don't call Sam", "Never pay that bill", "I can't come at 3", "Is it not Friday?",
  "I need to scratch that itch", "Can you scratch that off my list", "Tell him to scratch that", "Don't scratch that", "scratch that meeting", "The cat will scratch that chair",
  "I mean it", "What I mean is Tuesday works", "No sorry I can't", "I'm sorry, no", "Not Monday, I mean Tuesday", "It isn't on Tuesday, I mean Wednesday",
  "Meet on Tuesday, I mean the usual time", "Bring 5 kids, I mean Tuesday", "Call 0412 345 678 no sorry 679", "Twenty five, no sorry, six people", "It costs 1,200, I mean 1,300 dollars",
  "There were 5 of them, no sorry about that", "Order 5, no sorry, 4 pm works", "Score was 3, I mean 3.5", "Make that 5",
  "Will will come and Mark will too, may be in May", "the will is in the drawer", "will you come", "I'm in debt", "Fri 5th at 7:45", "Pay $45.50 by 5:30 pm on 12/3",
  "Meet Dr. Smith at 9 a.m. sharp", "It's his, hers and theirs", "Read page 20, 21 and 22", "J'ai mangé à la crèche", "Año nuevo", "https://example.com/um/uh?id=2",
  "On Tuesday or rather later", "Compass", "yes", "No", "stop", "5",
  "Send it to sam-jones@example.com", "Wait, what?", "I actually make that every week", "One. Two. Three.",
];

test("tidies what is clearly a slip, a stutter or a spoken correction", () => {
  const wrong = FIXED.map(([said, want]) => [said, m.tidy(said, MINE), want]).filter(([, got, want]) => got !== want);
  assert.deepEqual(wrong, []);
});
test("keeps everything else word for word", () => {
  const wrong = KEPT.map((s) => [s, m.tidy(s, MINE)]).filter(([s, got]) => s !== got && got !== s.replace("sam-jones", "Sam-jones"));
  assert.deepEqual(wrong, []);
  for (const only of ["um", "Um.", "scratch that", "uh, er"]) assert.equal(m.tidy(only, []), only, "never an empty answer");
  assert.equal(m.tidy("  "), "");
});
test("tidying twice changes nothing more, and long text stays quick", () => {
  for (const s of [...FIXED.map((x) => x[1]), ...KEPT]) assert.equal(m.tidy(m.tidy(s, MINE), MINE), m.tidy(s, MINE), s);
  const t = Date.now();
  m.tidy("Um, the the report no sorry I mean 5 and scratch that itch, ".repeat(400), Array.from({ length: 200 }, (_, i) => ({ word: `Name${i}`, heardAs: [`nay ${i}x`] })));
  assert.ok(Date.now() - t < 1500, `${Date.now() - t} ms`);
});

test("choosing a guess: his words can overrule the phone, numbers and 'not' never change", () => {
  const c = (g, s) => m.choose(g, s, MINE);
  assert.equal(c(["call a debt", "call Odetta"], [0.8, 0.9]), "call Odette", "often heard as");
  assert.equal(c(["email pria", "email Priya"], [0.9, 0.85]), "email Priya");
  assert.equal(c(["email pria", "email Priya"]), "email Priya", "no scores");
  assert.equal(c(["email pria", "email Priya"], [-1, -1]), "email Priya", "scores the phone couldn't give");
  assert.equal(c(["email pria", "email Priya"], [0.9, 0.2]), "email pria", "too unlikely");
  assert.equal(c(["pay pria 50", "pay Priya 15"], [0.9, 0.9]), "pay pria 50");
  assert.equal(c(["don't call pria", "do call Priya"], [0.9, 0.9]), "don't call pria");
  assert.equal(c(["see you there", "see you their"], [0.5, 0.9]), "see you there", "no reason to overrule");
  assert.equal(c([], []), "");
  assert.equal(c(["one guess"], undefined), "one guess");
});

test("a word fixed before sending is offered once; other edits are not", () => {
  assert.deepEqual(m.fixedWord("tell oh debt I'm late", "tell Odette I'm late"), { word: "Odette", heardAs: "oh debt" });
  assert.deepEqual(m.fixedWord("ask may about it", "ask Mae about it"), { word: "Mae", heardAs: "may" });
  assert.deepEqual(m.fixedWord("put it over there now", "put it over Theia now"), { word: "Theia" }, "'there' must never always become a name");
  for (const [a, b] of [["meet at 3 pm", "meet at 4 pm"], ["see you Monday ok", "see you Tuesday ok"], ["send it now", "send it later"], ["send it", "send it"], ["send it to Sam", "send it to Sam and add the whole report please"], ["call pria", "call Priya on Friday about the camp"], ["it's a test", "completely different words here"]])
    assert.equal(m.fixedWord(a, b), null, `${a} → ${b}`);
  m.decline("Odette");
  assert.equal(m.fixedWord("tell oh debt I'm late", "tell Odette I'm late"), null, "No means no");
});

test("the word list: limits, no secrets, nothing risky, and suggestions are never added by themselves", () => {
  assert.throws(() => m.putWord({ word: "" }), /Type a word/);
  assert.throws(() => m.putWord({ word: "123456" }), /letter|code/);
  assert.throws(() => m.putWord({ word: "sk-abcdefghijklmnopqrstuvwxyz123456" }));
  assert.throws(() => m.putWord({ word: "Theia", heardAs: ["there"] }), /too common/);
  m.putWord({ word: "Odette", heardAs: ["oh debt"] });
  m.putWord({ word: "odette", heardAs: ["oh dead"] });
  assert.deepEqual(m.listWords(), [{ word: "odette", heardAs: ["oh debt", "oh dead"] }]);
  m.removeWord("Odette");
  m.createBot({ name: "Kitchen Bot", persona: "Cooks." });
  m.createBot({ name: "Researcher", persona: "Looks things up." });
  assert.ok(m.suggestions().includes("Kitchen Bot"));
  assert.ok(!m.suggestions().includes("Researcher"), "an everyday word is not a useful suggestion");
  assert.deepEqual(m.listWords(), []);
  for (let i = 0; i < 200; i++) m.putWord({ word: `Word ${"abcdefghij"[i % 10]}${"abcdefghijklmnopqrst"[Math.floor(i / 10)]}` });
  assert.throws(() => m.putWord({ word: "One more" }), /full/);
  assert.equal(m.hints().length, 100);
});

test("the phone and the screens: old and new apps both work, and the words go to the phone as hints", async () => {
  const e = await startEngine();
  try {
    assert.equal((await e.call("/api/dictation/words", "POST", { word: "Odette", heardAs: ["oh debt"] })).status, 200);
    assert.equal((await e.call("/api/dictation/words", "POST", { word: "Theia", heardAs: ["there"] })).status, 400);
    const list = (await e.call("/api/dictation/words")).data;
    assert.deepEqual(list.words, [{ word: "Odette", heardAs: ["oh debt"] }]);
    assert.deepEqual(list.hints, ["Odette"]);
    assert.ok(Array.isArray(list.suggestions));
    const tidy = async (b) => (await e.call("/api/dictation/tidy", "POST", b)).data.text;
    assert.equal(await tidy({ text: "um call oh debt" }), "call Odette", "an older app sends one text");
    assert.equal(await tidy({ guesses: ["call pria", "call Odette"], scores: [0.8, 0.8] }), "call Odette");
    assert.equal(await tidy({ guesses: "bad", scores: 5, text: "fine" }), "fine");
    assert.deepEqual((await e.call("/api/dictation/compare", "POST", { before: "ask pria now", after: "ask Priya now" })).data, { offer: { word: "Priya", heardAs: "pria" } });
    await e.call("/api/dictation/decline", "POST", { word: "Priya" });
    assert.deepEqual((await e.call("/api/dictation/compare", "POST", { before: "ask pria now", after: "ask Priya now" })).data, { offer: null });
    assert.deepEqual((await e.call("/api/assistant")).data.words, ["Odette"]);
    await e.call("/api/dictation/words", "POST", { word: "Year 6" });
    for (const w of ["Odette", "Year%206"]) await e.call(`/api/dictation/words/${w}`, "DELETE");
    assert.deepEqual((await e.call("/api/dictation/words")).data.words, []);
  } finally {
    await e.stop();
  }
});
