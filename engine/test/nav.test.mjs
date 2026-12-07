// The bottom bar is Home · Today · Talk · Saved · More, drawn from the navigation registry (Dan's choice, 7 Dec 2026).
// Journeys and the Morning Brief live on the Today screen (and in More); Today stays lit on journey screens.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { load } from "./_load.mjs";

const nav = await load("test/_nav-entry.ts");
const main = readFileSync(new URL("../../ui/src/main.tsx", import.meta.url), "utf8");
const payday = readFileSync(new URL("../../ui/src/payday.tsx", import.meta.url), "utf8");

test("nav has exactly five buttons in order", () => {
  assert.deepEqual(nav.PRIMARY.map((f) => f.tabLabel), ["Home", "Today", "Talk", "Saved", "More"]);
  assert.match(main, /<PrimaryNav route=\{view\}/);
});

test("no Brief or Journeys button in the nav; both open from Today", () => {
  assert.ok(!nav.PRIMARY.some((f) => ["Brief", "Journeys"].includes(f.tabLabel)));
  assert.equal(nav.feature("briefing").parent, "today");
  assert.equal(nav.feature("journeys").parent, "today");
  assert.match(main, /openJourneys=\{\(\) => setView\(\{ kind: "journeys" \}\)\}/);
});

test("Today is lit for its screens, including journeys", () => {
  for (const r of [{ kind: "today" }, { kind: "payday" }, { kind: "weather" }, { kind: "places" }, { kind: "arrange" }, { kind: "journeys" }, { kind: "journey", key: "k" }, { kind: "briefing" }]) assert.equal(nav.primaryFor(r).id, "today", r.kind);
  assert.equal(nav.primaryFor({ kind: "list" }).id, "home");
  assert.equal(nav.primaryFor({ kind: "resources" }).id, "saved");
  assert.equal(nav.primaryFor({ kind: "goals" }).id, "more");
});

test("Talk calls the pinned bot; tapping the tab you're on does nothing", () => {
  assert.match(main, /f\.id === "talk"\) return setView\(\{ kind: "call", botId: \(bots\.find\(\(b\) => b\.pinned\) \?\? bots\[0\]\)\?\.id \}\)/);
  assert.match(main, /if \(!f\.route \|\| f\.route\.kind === view\.kind\) return;/);
});

test("Morning Brief row on Today opens the briefing", () => {
  assert.match(payday, /<SignRow [^\n]*title="Morning Brief" note="Today's briefing" onClick=\{openBriefing\}/);
  assert.match(main, /openBriefing=\{\(\) => setView\(\{ kind: "briefing" \}\)\}/);
  assert.ok(payday.indexOf("Morning Brief") < payday.indexOf('title="Arrange a time"'));
});
