// How each sentence is said (delivery.ts): the mood follows what's said and how the person feels, only for the voice that has moods.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { load } from "./_load.mjs";

process.env.MAUSDROID_HOME ??= fs.mkdtempSync(path.join(os.tmpdir(), "md-delivery-"));
const m = await load("test/_delivery-entry.ts");
const warm = (text, theirs = "") => m.speechItems(text, { engine: "dandroid-warm", theirs });
const moods = (items) => items.filter((i) => i.kind === "speech").map((i) => i.mood);

test("the mood fits the sentence", () => {
  for (const [t, want] of [
    ["Oh, that's lovely news!", "excited"],
    ["Congratulations, you got the job.", "excited"],
    ["I'm so sorry to hear that.", "gentle"],
    ["That sounds really hard.", "gentle"],
    ["Unfortunately the shop is closed.", "gentle"],
    ["Be careful, this can't be undone.", "serious"],
    ["That email looks like a scam.", "serious"],
    ["Want me to book it?", "curious"],
    ["It's forty-two dollars fifty, down from fifty-nine dollars.", "steady"],
    ["The park is near the river.", "normal"],
    // Turned round by a "not", or an ordinary use of the word.
    ["That's not great news.", "normal"],
    ["It isn't urgent.", "normal"],
  ]) assert.equal(m.moodOf(t), want, t);
});

test("how the person feels colours the reply", () => {
  assert.equal(m.feelingOf("I'm so stressed, it's been a rough day"), "low");
  assert.equal(m.feelingOf("Guess what, I got the job!"), "up");
  assert.equal(m.feelingOf("What's the weather tomorrow?"), "");
  assert.equal(m.feelingOf("I'm not so happy with that"), "");
  // Never bouncy with someone having a hard time, whatever the words.
  for (const t of ["That's great news!", "Want to talk?", "The park is open."]) assert.equal(m.moodOf(t, "low"), "gentle");
  assert.equal(m.moodOf("Go and celebrate!", "up"), "excited");
  assert.equal(m.moodOf("The park is near the river.", "", "gentle"), "steady", "eases back, doesn't jump");
});

test("a reply is said sentence by sentence, each in its mood, with breaths that vary", () => {
  const items = warm("Oh, congratulations! You must be so happy with that result after all the work you put in this year. Your first day is Monday. Do you want me to set an alarm?", "I got the job!");
  assert.deepEqual(moods(items), ["excited", "normal", "curious"]);
  const breaths = items.filter((i) => i.kind === "pause").map((i) => i.ms);
  assert.ok(new Set(breaths).size > 1, JSON.stringify(breaths));
  assert.ok(breaths.every((b) => b >= 120 && b <= 650), JSON.stringify(breaths));
  assert.ok(items.every((i) => i.pitch === undefined), "no pitch shifting: the mood brings its own tune");
  assert.ok(m.breathAfter("Oh, nice.", "normal") < m.breathAfter("It's a long one with quite a few words in it, so it needs a proper breath after.", "normal"));
});

test("the AI's own cue wins, and a cue is never spoken", () => {
  const items = warm("{gentle}The results came back. {serious}Please ring them today.");
  assert.deepEqual(moods(items), ["gentle", "serious"]);
  assert.ok(!items.some((i) => /[{}]/.test(i.text ?? "")));
});

test("no words are lost or changed by the moods", () => {
  const t = "Oh, that's great! See Dr. Lee at 9 a.m. tomorrow. It's $12.50/kg, sadly. Be careful. Okay? Thanks {pause 300} for that.";
  const words = (items) => items.filter((i) => i.kind === "speech").map((i) => i.text).join(" ");
  assert.equal(words(warm(t)), words(m.speechItems(t, { engine: "dandroid-kokoro" })));
  assert.deepEqual(m.sentences("See Dr. Lee. Then rest"), ["See Dr. Lee.", "Then rest"]);
});

test("other voices keep the older delivery, and calls use moods too", () => {
  assert.ok(m.speechItems("Oh, congratulations! That's great.", { engine: "dandroid-kokoro" }).every((i) => i.mood === undefined));
  const ph = m.makePhrase(1, "I'm so sorry to hear that.", true, undefined, 300, { feeling: "low", mood: "normal", last: "Okay." });
  assert.deepEqual(ph.items.map((i) => i.ms ?? i.mood), [234, "gentle"]);
  assert.ok(m.makePhrase(1, "I'm so sorry to hear that.", true, undefined, 300).items.every((i) => i.mood === undefined));
});
