// Stage 4b: the fuller Today screen. Checks the screen source, since it is a read-only view.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const payday = readFileSync(new URL("../../ui/src/payday.tsx", import.meta.url), "utf8");
const main = readFileSync(new URL("../../ui/src/main.tsx", import.meta.url), "utf8");
const day = payday.slice(payday.indexOf("export function useDay("), payday.indexOf("export function upcomingPlans"));
const today = payday.slice(payday.indexOf("export function Today("), payday.indexOf("function Field("));

test("Today loads plans for today and tomorrow and the journeys route", () => {
  assert.match(today, /useDay\(\)/);
  assert.match(day, /useRoute<[^>]*>\("places\/expected\?day=today"\)/);
  assert.match(today, /useRoute<[^>]*>\("places\/expected\?day=tomorrow"\)/);
  assert.match(day, /useRoute<[^>]*>\("journeys"\)/);
});

test("Next band is journeys first, then payday, then weather, else none", () => {
  const i = today.indexOf("nextJourney(");
  const j = today.indexOf("nextBill(", i);
  const k = today.indexOf("warning ?", j);
  assert.ok(i > 0 && j > i && k > j);
  assert.match(today, /nextItem \? <button class="callout"/);
  assert.match(today, /<\/button> : null\}/);
  assert.match(payday, /Leave now for/);
  assert.match(payday, /Leave by \$\{hm\(best\.leaveBy\)\} for/);
});

test("empty-day lines exist", () => {
  assert.ok(today.includes("Nothing in your calendar today."));
  assert.ok(today.includes("Nothing in your calendar tomorrow."));
  assert.ok(payday.includes("No venue yet"));
});

test("the home stop is skipped and tomorrow shows five", () => {
  assert.match(today, /filter\(\(s\) => !s\.home\)/);
  assert.match(today, /\.slice\(0, 5\)/);
});

test("main passes openJourney to Today", () => {
  assert.match(main, /<Today [^\n]*openJourney=\{\(key\) => setView\(\{ kind: "journey", key \}\)\}/);
});

test("Coming up and the plan links are still there, and the screen stays read-only", () => {
  assert.ok(today.includes("<h2>Coming up</h2>"));
  for (const t of ["Morning Brief", "Arrange a time", "Tracker", "Journeys", "Places", "Weather"]) assert.ok(today.includes(`title="${t}"`), t);
  assert.ok(!/method:\s*"(POST|PUT|DELETE)"/.test(today) && !/api\([^)]*body/.test(today));
});

test("Today is a searchable destination in Yours with its original route", async () => {
  const { load } = await import("./_load.mjs");
  const nav = await load("test/_nav-entry.ts");
  const ctx = { flag: () => false, remote: true };
  const item = nav.directory(ctx).flatMap((g) => g.items).find((f) => f.id === "today");
  assert.deepEqual(item.route, { kind: "today" });
  assert.equal(nav.searchFeatures("Today", ctx)[0].id, item.id);
  assert.deepEqual(nav.parseLink("feature:today"), item.route);
});
