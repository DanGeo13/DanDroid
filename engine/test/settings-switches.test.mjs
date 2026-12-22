// Settings → AI → Optional features: every switch sits in exactly one plain group, so none goes missing from the
// screen, and the descriptions people read carry no developer terms.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { load } from "./_load.mjs";

process.env.MAUSDROID_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "md-switches-"));
const m = await load("test/_settings-switches-entry.ts");
const settings = fs.readFileSync(new URL("../../ui/src/settings.tsx", import.meta.url), "utf8");
const { features } = m.listFeatures();

test("every available switch is in exactly one group; groups only name real switches", () => {
  const named = m.FEATURE_GROUPS.flatMap((g) => g.names);
  assert.deepEqual(named.filter((n, i) => named.indexOf(n) !== i), [], "a switch is in two groups");
  for (const n of named) assert.ok(features.some((f) => f.name === n && f.available), `group names "${n}", which isn't an available switch`);
  for (const f of features.filter((x) => x.available)) assert.ok(named.includes(f.name), `"${f.label}" (${f.name}) isn't in a group`);
  const { groups, planned } = m.groupFeatures(features);
  assert.ok(!groups.some((g) => g.id === "other"), "nothing falls into Other");
  assert.equal(groups.reduce((a, g) => a + g.items.length, 0) + planned.length, features.length, "every switch is shown once");
});

test("a new, ungrouped switch still shows (under Other), never hidden", () => {
  const { groups } = m.groupFeatures([...features, { name: "x.new", available: true, label: "New thing", note: "", on: false }]);
  assert.deepEqual(groups.find((g) => g.id === "other").items.map((f) => f.name), ["x.new"]);
});

test("the decisions group links to Decision Intelligence, which exists on the AI page", () => {
  const g = m.FEATURE_GROUPS.find((x) => x.id === "decisions");
  assert.ok(g.names.every((n) => n.startsWith("decisions.")));
  assert.match(settings, new RegExp(`id="${g.needs.target}"`));
  assert.match(settings, /<details class="row-detail feature-group"/, "groups open on tap");
  // Inside the group the repeated words are said once, not on every switch.
  for (const f of features.filter((x) => g.names.includes(x.name))) {
    const s = m.shown(g, f);
    assert.doesNotMatch(s.label, /^Decisions:/, f.name);
    assert.doesNotMatch(s.note, /^With Decision Intelligence on/, f.name);
    assert.match(s.note, /^[A-Z]/, f.name);
  }
});

test("plain words: no plan names or developer terms in what people read", () => {
  const jargon = /\b(plan name|sqlite|mastra|tailwind|scss|preact|memory_recall|memory_deep|eidetic|nebula)\b/i;
  for (const f of features.filter((x) => x.available)) {
    assert.doesNotMatch(f.label, jargon, f.name);
    assert.doesNotMatch(f.note, jargon, f.name);
  }
  for (const g of m.FEATURE_GROUPS) assert.ok(g.title.length <= 28 && g.about.length <= 110, g.id);
});

test("Turn all off refreshes shared flags after disabling features", () => {
  const button = settings.slice(settings.indexOf('await api("features/disable-all"'), settings.indexOf(">Turn all off"));
  assert.match(button, /features\/disable-all[\s\S]*refreshFlags\(\)/);
});

test("AI settings offer workflow review after decisions and use the review preferences route", () => {
  assert.match(settings, /<DecisionIntelligence \/>\s*<WorkflowReview \/>/);
  assert.match(settings, /useLoad<ReviewPrefs>\("review-prefs"\)/);
  assert.match(settings, /api\("review-prefs", \{ method: "PUT", body \}\)/);
  assert.doesNotMatch(settings, /local-model|api\("experts|decision\/unload/);
});
