import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { load } from "./_load.mjs";

const nav = await load("test/_nav-entry.ts");
const main = readFileSync(new URL("../../ui/src/main.tsx", import.meta.url), "utf8");
const payday = readFileSync(new URL("../../ui/src/payday.tsx", import.meta.url), "utf8");

test("nav has exactly three buttons in order", () => {
  assert.deepEqual(nav.PRIMARY.map((f) => f.tabLabel), ["Chat", "For you", "Yours"]);
  assert.match(main, /<PrimaryNav route=\{view\}/);
});

test("no Brief or Journeys button in the nav; both open from Today", () => {
  assert.ok(!nav.PRIMARY.some((f) => ["Brief", "Journeys"].includes(f.tabLabel)));
  assert.equal(nav.feature("briefing").parent, "for-you");
  assert.equal(nav.feature("journeys").parent, "more");
  assert.match(main, /openJourneys=\{\(\) => setView\(\{ kind: "journeys" \}\)\}/);
});

test("Today and Morning Brief light For you, travel lights Yours", () => {
  for (const r of [{ kind: "today" }, { kind: "payday" }, { kind: "weather" }, { kind: "places" }, { kind: "arrange" }, { kind: "journeys" }, { kind: "journey", key: "k" }, { kind: "briefing" }]) assert.equal(nav.primaryFor(r).id, ["today", "briefing"].includes(r.kind) ? "for-you" : "more", r.kind);
  assert.equal(nav.primaryFor({ kind: "list" }).id, "home");
  assert.equal(nav.primaryFor({ kind: "resources" }).id, "more");
  assert.equal(nav.primaryFor({ kind: "goals" }).id, "more");
});

test("Speak calls Main; tapping the tab you're on does nothing", () => {
  assert.match(main, /onCall=\{\(\) => setView\(\{ kind: "call", botId: current.id \}\)/);
  assert.match(readFileSync(new URL("../../ui/src/chat.tsx", import.meta.url), "utf8"), /onClick=\{onCall\}[^>]*>\s*<IconMic \/> Speak/);
  assert.match(main, /if \(!f\.route \|\| f\.route\.kind === view\.kind\) return;/);
});

test("Morning Brief row on Today opens the briefing", () => {
  assert.match(payday, /<SignRow [^\n]*title="Morning Brief" note="Today's briefing" onClick=\{openBriefing\}/);
  assert.match(main, /openBriefing=\{\(\) => setView\(\{ kind: "briefing" \}\)\}/);
  assert.ok(payday.indexOf("Morning Brief") < payday.indexOf('title="Arrange a time"'));
});
