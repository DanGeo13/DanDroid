// Clear labels (NAVIGATION_RULES.md rule 13): screens are titled with their registry names, bot lists describe bots
// in plain words instead of showing their raw instructions, and reminder wording says what it means.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { load } from "./_load.mjs";

const { aboutBot } = await load("test/_bot-about-entry.ts");
const nav = await load("test/_nav-entry.ts");
const read = (p) => fs.readFileSync(new URL(`../../${p}`, import.meta.url), "utf8");

test("bot descriptions read as plain words, not instructions", () => {
  assert.equal(aboutBot("You are Maus, the user's main personal assistant. Be brief."), "Your main personal assistant");
  assert.equal(aboutBot("You look after the user's email, calendar and messages through connected apps. Draft first."), "Looks after your email");
  assert.equal(aboutBot("You research topics thoroughly using web search and the browser, cite your sources."), "Researches topics thoroughly using web search and the browser");
  assert.equal(aboutBot("Helps plan meals for the week."), "Helps plan meals for the week");
  assert.equal(aboutBot(""), "");
  assert.ok(aboutBot("x".repeat(200)).length <= 80);
  assert.doesNotMatch(aboutBot("You are Improver, DanDroid's self-improvement bot."), /^You are/);
});

test("screens are titled with the names used in the bottom bar and More", () => {
  const titles = { "ui/src/resources.tsx": "Saved", "ui/src/jobs.tsx": "Ongoing jobs", "ui/src/alerts.tsx": "Notifications", "ui/src/reply.tsx": "Reply Desk" };
  for (const [file, name] of Object.entries(titles)) {
    assert.match(read(file), new RegExp(`<h1>${name}</h1>`), file);
    assert.ok(nav.FEATURES.some((f) => f.name === name), `${name} is a registry name`);
  }
});

test("reminders say what they mean", () => {
  const routines = read("ui/src/routines.tsx");
  assert.match(routines, /label: "Certain days", hint: "Weekdays, weekends or days you pick"/);
  assert.doesNotMatch(routines, /Once a Week/);
  assert.match(routines, /Runs by AI \(needs an AI set up in Settings → AI\)/);
});

test("first run ends by opening Settings → AI, with Later to skip", () => {
  const main = read("ui/src/main.tsx");
  assert.doesNotMatch(main, /You're set/);
  assert.match(main, /if \(chooseAi\) setView\(\{ kind: "settings", tab: "AI" \}\)/);
  assert.match(main, />\s*Later\s*</);
});
