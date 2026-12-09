import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { load } from "./_load.mjs";

process.env.MAUSDROID_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "md-orchestrator-"));
const { planTask, resolveTeam, unsupportedFigures, LEVELS } = await load("src/intelligence/orchestrator.ts");
const { recallWorld, rememberWorld, worldOverview } = await load("src/intelligence/world.ts");

test("the lead plans the smallest level that fits, and names who works and why", () => {
  const plan = (text, extra = {}) => planTask({ text, images: false, ...extra });
  assert.equal(plan("What's the time?", { deterministic: "clock" }).level, 0);
  const quick = plan("hi there");
  assert.equal(quick.level, 1);
  assert.equal(quick.lead, "lfm");

  const calendar = plan("Organise my calendar for next week");
  assert.equal(calendar.level, 2);
  assert.equal(calendar.lead, "granite");

  const team = plan("Plan a three-step project");
  assert.equal(team.level, 3);
  assert.equal(team.lead, "qwen");
  assert.equal(team.support, "phi");
  assert.match(team.reason, /Qwen3\.5-4B leads, Phi-4 checks/);

  const money = plan("Can I afford a new laptop this month?");
  assert.equal(money.intent, "finance");
  assert.equal(money.level, 3);
  assert.equal(money.lead, "phi");
  assert.deepEqual(money.prefetch, ["upcoming_bills"], "finance facts come from plain code first");

  const check = plan("Double-check this budget");
  assert.equal(check.level, 4);
  assert.notEqual(check.lead, check.support);

  assert.equal(plan("Ask Codex to review this text").level, 5);
  assert.deepEqual(plan("Is there a storm warning or train disruption today?").prefetch.sort(), ["journeys_status", "weather_warnings"]);
  assert.deepEqual(plan("Find duplicate calendar entries").prefetch, ["calendar_duplicates_today"]);

  // Your Settings choice for a kind of request wins over the default lead.
  assert.equal(plan("Plan my weekend", { responsibilities: { plan: "granite" } }).lead, "granite");
  assert.equal(plan("Plan my weekend", { responsibilities: { plan: "granite" } }).support, "qwen");

  // Changing something is flagged, so the bot's usual AI (with its approvals) does it.
  assert.equal(plan("Delete the dentist event").acts, true);
  assert.equal(plan("Send Sam the itinerary").acts, true);
  assert.equal(plan("What's on my calendar tomorrow?").acts, false);
  assert.equal(Object.keys(LEVELS).length, 6);
});

test("plain code catches invented figures and settles disagreements", () => {
  const evidence = '[{"bill":"Power","amount":"$182.40","due":"2026-12-14"}]';
  assert.deepEqual(unsupportedFigures("Power is $182.40, due 2026-12-14.", evidence, "When is power due?"), []);
  assert.deepEqual(unsupportedFigures("Power is $210 and water $95.", evidence, "When is power due?"), ["$210", "$95"]);
  assert.deepEqual(unsupportedFigures("Step 1, then step 2.", evidence, ""), [], "single digits prove nothing");
  assert.deepEqual(unsupportedFigures("Leave at 7:45am.", "", "Can I leave at 7:45?"), [], "times from the request count as evidence");

  assert.equal(resolveTeam("Draft", "AGREE", evidence, "").outcome, "agreed");
  assert.equal(resolveTeam("Draft", "agree.", evidence, "").text, "Draft");
  const empty = resolveTeam("Draft", undefined, evidence, "");
  assert.equal(empty.outcome, "kept");
  assert.match(empty.note, /didn't return/);
  const fixed = resolveTeam("Power is $210.", "Power is $182.40.", evidence, "");
  assert.equal(fixed.outcome, "revised");
  assert.equal(fixed.text, "Power is $182.40.");
  assert.match(fixed.note, /\$210/);
  const worse = resolveTeam("Power is $182.40.", "Power is $999.", evidence, "");
  assert.equal(worse.outcome, "kept");
  assert.equal(worse.text, "Power is $182.40.");
  assert.match(worse.note, /\$999/);
});

test("shared world memory keeps where facts came from and forgets stale ones", () => {
  rememberWorld("upcoming_bills", { source: "upcoming_bills", data: "x".repeat(4000), freshForMs: 60_000, verification: "verified", permissions: ["upcoming_bills"], uncertainties: [] });
  rememberWorld("weather_warnings", { source: "weather_warnings", data: "none", freshForMs: 1000, verification: "verified", permissions: [], uncertainties: [], retrievedAt: new Date(Date.now() - 5000).toISOString() });
  rememberWorld("web_search:abc", { source: "web_search", data: "result", freshForMs: 60_000, verification: "reported", permissions: [], uncertainties: ["may be stale"] });
  const bills = recallWorld(["upcoming_bills"]);
  assert.equal(bills.length, 1);
  assert.equal(bills[0].data.length, 1500, "large results are clipped");
  assert.equal(bills[0].verification, "verified");
  assert.ok(bills[0].retrievedAt);
  assert.deepEqual(recallWorld(["weather_warnings"]), [], "stale facts are fetched again, not reused");
  assert.equal(recallWorld(["web_search"])[0].key, "web_search:abc");
  const overview = worldOverview();
  assert.equal(overview.find((x) => x.key === "weather_warnings").fresh, false);
  assert.equal(overview.find((x) => x.key === "upcoming_bills").fresh, true);
});
