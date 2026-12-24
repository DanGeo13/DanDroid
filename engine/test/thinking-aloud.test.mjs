// No long silences on a call: words that fit the question, then updates that fit the work.
import { test } from "node:test";
import assert from "node:assert/strict";
import { load } from "./_load.mjs";

const { firstWords, stillGoing, quietBefore, isPreamble } = await load("../engine/src/thinking-aloud.ts");
const first = () => 0;

test("the first words fit what was asked", () => {
  assert.match(firstWords("Will it rain on Saturday?", [], first), /forecast/);
  assert.match(firstWords("Am I free on Friday afternoon?", [], first), /calendar/);
  assert.match(firstWords("Any emails from the plumber?", [], first), /email/);
  assert.match(firstWords("Find me a cheap kettle", [], first), /look that up/);
  assert.match(firstWords("Should I take the job?", [], first), /think/);
  assert.doesNotMatch(firstWords("I'm feeling really stressed about my calendar", [], first), /calendar/);
  assert.match(firstWords("blue", [], first), /check|look/);
});

test("it doesn't use the same line twice running", () => {
  const a = firstWords("Will it rain?", [], first);
  assert.notEqual(firstWords("Will it rain?", [a], first), a);
});

test("updates say what it's doing, get further apart, and offer a way out", () => {
  assert.equal(stillGoing("calendar_list", 0), "Still checking your calendar.");
  assert.match(stillGoing("web_search", 1), /longer.*looking that up/);
  assert.match(stillGoing("", 2), /cancel that/);
  assert.ok(quietBefore(0) < quietBefore(1) && quietBefore(1) < quietBefore(2) && quietBefore(2) < quietBefore(9));
});

test("the AI's own 'let me check' is spotted, and a real answer never is", () => {
  for (const t of ["Let me check.", "One sec, looking.", "Sure, let me look at that.", "Checking your calendar now."]) assert.ok(isPreamble(t), t);
  for (const t of ["Let me check: it's 24 degrees.", "You're free on Friday.", "Looking good, you have nothing on and the whole afternoon is clear.", "Let me know what time?"]) assert.ok(!isPreamble(t), t);
});
