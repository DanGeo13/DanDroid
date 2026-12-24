// The start of the day in Main's chat: real counts in one plain sentence, two picks at most, each with its reason.
import { test } from "node:test";
import assert from "node:assert/strict";
import { load } from "./_load.mjs";

const { daySummary, dayPicks } = await load("../ui/src/day-card.tsx");
const view = (v = {}) => ({ important: [], suggested: [], canWait: [], doneToday: [], ...v });
const task = (id, more = {}) => ({ id, title: `Task ${id}`, ...more });

test("the sentence says what's really waiting, and nothing when nothing is", () => {
  assert.equal(daySummary(view(), {}), "Nothing needs you right now.");
  assert.equal(daySummary(view({ important: [task("a")] }), {}), "You have 1 important task.");
  assert.equal(daySummary(view({ important: [task("a"), task("b")] }), { replies: { count: 1 }, headsUp: [{}, {}] }), "You have 2 important tasks, 1 message that may need a reply and 2 heads-ups.");
});

test("two picks at most: suggestions first, each with why it matters", () => {
  const picks = dayPicks(view({
    suggested: [{ kind: "reply", id: "r", title: "Reply", why: "x" }, { kind: "task", id: "s", title: "Renew it", why: "It ends on Friday" }],
    important: [task("a", { note: "Bring the form" }), task("b")],
  }));
  assert.deepEqual(picks.map((p) => [p.id, p.why, Boolean(p.suggested)]), [["s", "It ends on Friday", true], ["a", "Bring the form", false]]);
  assert.equal(dayPicks(view({ important: [task("b")] }))[0].why, "You marked this important.");
});
