// The bottom bar is Home · Today · Journeys · Talk · Saved; the Morning Brief
// lives on the Today screen.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const main = readFileSync(new URL("../../ui/src/main.tsx", import.meta.url), "utf8");
const payday = readFileSync(new URL("../../ui/src/payday.tsx", import.meta.url), "utf8");
const nav = main.match(/<nav class="signnav" aria-label="Main">([\s\S]*?)<\/nav>/)?.[1] ?? "";
const buttons = [...nav.matchAll(/<button[\s\S]*?<\/button>/g)].map((m) => m[0]);
const label = (b) => b.replace(/<button[^\n]*\n/, "").replace(/<Icon\w+ \/>/, "").replace(/<\/button>/, "").trim();

test("nav has exactly five buttons in order", () => {
  assert.deepEqual(buttons.map(label), ["Home", "Today", "Journeys", "Talk", "Saved"]);
});

test("no Brief button in the nav", () => {
  assert.ok(!buttons.some((b) => label(b) === "Brief"));
  assert.ok(!/setView\(\{ kind: "briefing" \}\)/.test(nav));
});

test("Journeys button opens journeys and highlights for journey screens", () => {
  const b = buttons[2];
  assert.match(b, /setView\(\{ kind: "journeys" \}\)/);
  assert.match(b, /view\.kind === "journeys" \|\| view\.kind === "journey" \? "on"/);
  assert.match(b, /aria-current/);
  assert.match(b, /<IconCar \/>/);
});

test("Today is no longer highlighted for journeys", () => {
  assert.ok(!/journey/.test(buttons[1]));
  assert.match(buttons[1], /weather"/);
});

test("Morning Brief row on Today opens the briefing", () => {
  assert.match(payday, /<SignRow [^\n]*title="Morning Brief" note="Today's briefing" onClick=\{openBriefing\}/);
  assert.match(main, /openBriefing=\{\(\) => setView\(\{ kind: "briefing" \}\)\}/);
  assert.ok(payday.indexOf("Morning Brief") < payday.indexOf('title="Arrange a time"'));
});
