// Morning Brief rules: Staff Update choice, sport worksheet choice, Thursday rows, school days.
import { test } from "node:test";
import assert from "node:assert/strict";
import { load } from "./_load.mjs";

const B = await load("src/brief-logic.ts");
const now = new Date("2026-11-23T20:00:00Z");
const days = (n) => new Date(now.getTime() - n * 86400_000).toISOString();
const doc = "application/vnd.google-apps.document";

test("Staff Update: picks this week's, warns on missing or several", () => {
  const files = [
    { id: "1", name: "Staff Update T4W7", mimeType: doc, modifiedTime: days(1) },
    { id: "2", name: "Staff Update T4W6", mimeType: doc, modifiedTime: days(8) },
    { id: "3", name: "Copy of Staff Update T4W7", mimeType: doc, modifiedTime: days(1) },
    { id: "4", name: "Minutes", mimeType: doc, modifiedTime: days(2), contentMatch: true },
    { id: "5", name: "Staff Update folder", mimeType: "application/vnd.google-apps.folder", modifiedTime: days(0) },
  ];
  const p = B.rankStaffUpdates(files, now, { term: 4, week: 7 });
  assert.equal(p.best.id, "1");
  assert.equal(p.warnings.length, 0);
  assert.ok(!p.alternatives.some((f) => f.id === "5"), "folders ignored");
  const none = B.rankStaffUpdates([{ id: "9", name: "Staff Update T3W2", mimeType: doc, modifiedTime: days(60) }], now, { term: 4, week: 7 });
  assert.equal(none.best, null);
  assert.match(none.warnings[0], /No current Staff Update/);
  assert.match(B.rankStaffUpdates([], now).warnings[0], /No Staff Update found/);
  const two = B.rankStaffUpdates([
    { id: "a", name: "Staff Update", mimeType: doc, modifiedTime: days(1) },
    { id: "b", name: "Weekly Staff Update", mimeType: "application/pdf", modifiedTime: days(2) },
  ], now);
  assert.match(two.warnings[0], /Several possible Staff Updates/);
});

test("Sport sheet: untidy names, duplicates, never last week's", () => {
  assert.equal(B.normaliseSheetName("  Copy of  Copy of Week  5 "), "week 5");
  const names = ["Week 5", "Week 6 ", "Copy of Week 6", "Wk7 (1)", "Instructions"];
  const p6 = B.pickSportSheet(names, 6);
  assert.equal(p6.sheet, "Week 6 ");
  assert.deepEqual(p6.duplicates, ["Copy of Week 6"]);
  assert.match(p6.warnings[0], /Duplicate week 6 tabs/);
  assert.equal(B.pickSportSheet(names, 7).sheet, "Wk7 (1)");
  const missing = B.pickSportSheet(names, 8);
  assert.equal(missing.sheet, null);
  assert.match(missing.warnings[0], /Week 8 sport sheet isn't published yet \(latest tab is week 7\)\. Not using an older week/);
  assert.equal(B.pickSportSheet(["T4W3", "T3W3"], 3, 4).sheet, "T4W3", "term-aware");
});

test("Thursday rows for the person", () => {
  const values = [["Sport matrix"], ["Staff", "Monday", "Thursday "], ["J. Smith", "x", "Netball - Court 2"], ["D. Geoghegan", "", "Soccer - Oval"], ["", "", ""]];
  const r = B.extractThursday(values, ["Geoghegan"]);
  assert.deepEqual(r.rows, [["D. Geoghegan", "Soccer - Oval"]]);
  assert.equal(r.column, "Thursday");
  assert.match(B.extractThursday(values, ["Nobody"]).warnings[0], /isn't on this week's sport sheet/);
});

test("School days from confirmed term dates; holidays and pupil-free days", () => {
  const t = {
    terms: [{ name: "Term 4", start: "2026-10-12", end: "2026-12-16", confirmed: true }],
    days: [
      { name: "Staff development day", start: "2026-11-27", end: "2026-11-27", kind: "pupil-free", confirmed: true },
      { name: "Presentation night", start: "2026-12-02", end: "2026-12-02", kind: "event", confirmed: false },
    ],
  };
  const d = (s) => new Date(`${s}T09:00:00`);
  const wk = B.dayStatus(d("2026-11-26"), t);
  assert.equal(wk.schoolDay, true);
  assert.equal(wk.week, 7);
  assert.equal(B.dayStatus(d("2026-11-27"), t).schoolDay, false);
  assert.match(B.dayStatus(d("2026-11-28"), t).reason, /Weekend/);
  assert.match(B.dayStatus(d("2026-12-21"), t).reason, /School holidays/);
  assert.deepEqual(B.dayStatus(d("2026-12-02"), t).events, ["Presentation night"]);
  const unset = B.dayStatus(d("2026-11-26"), { terms: [], days: [] });
  assert.equal(unset.unconfirmed, true, "assumptions are flagged");
});

// ---- Staff Update must match the current school year, term and week (mocked Drive results) ----
const terms = { terms: [{ name: "Term 4", start: "2026-10-12", end: "2026-12-16", confirmed: true }], days: [] };
const wk = (date, t = terms) => B.currentSchoolWeek(new Date(`${date}T08:00:00`), t);
const file = (id, name, mod) => ({ id, name, mimeType: doc, modifiedTime: new Date(mod).toISOString(), webViewLink: `https://x/${id}` });

test("Staff Update: current week is worked out from term dates, never guessed", () => {
  assert.deepEqual(wk("2026-11-26").current, { year: 2026, term: 4, week: 7 });
  assert.deepEqual(wk("2026-12-03").current, { year: 2026, term: 4, week: 8 });
  assert.equal(wk("2026-11-26", { terms: [], days: [] }).current, null);
  assert.equal(wk("2026-11-26", { terms: [{ ...terms.terms[0], confirmed: false }], days: [] }).current, null);
  assert.equal(wk("2026-12-25").current, null, "holidays");
});

test("Staff Update: matching current update wins even when an older one was modified more recently", () => {
  const files = [
    file("old", "Staff Update Term 4 Week 7 2026", "2026-12-02T09:00:00Z"),
    file("cur", "Staff Update Term 4 Week 8 2026", "2026-11-30T09:00:00Z"),
  ];
  const p = B.matchStaffUpdate(files, { year: 2026, term: 4, week: 8 });
  assert.equal(p.best.id, "cur");
  assert.equal(p.previousReference, null);
  assert.deepEqual(p.warnings, []);
});

test("Staff Update: Week 8 missing -> null, warning names Week 8, Week 7 only as previousReference", () => {
  const files = [file("w7", "Staff Update Term 4 Week 7 2026", "2026-11-23T09:00:00Z"), file("w6", "Staff Update Term 4 Week 6 2026", "2026-11-16T09:00:00Z")];
  const p = B.matchStaffUpdate(files, { year: 2026, term: 4, week: 8 });
  assert.equal(p.best, null);
  assert.deepEqual(p.warnings, ["Staff Update for Term 4 Week 8 not found in connected sources"]);
  assert.equal(p.previousReference.name, "Staff Update Term 4 Week 7 2026");
  assert.deepEqual([p.previousReference.year, p.previousReference.term, p.previousReference.week], [2026, 4, 7]);
  assert.match(p.previousReference.label, /2026 Term 4 Week 7/);
  assert.equal(p.alternatives.length, 0);
});

test("Staff Update: wrong year, term-only, week-only and yearless titles don't match", () => {
  const cur = { year: 2026, term: 4, week: 7 };
  const wrongYear = B.matchStaffUpdate([file("a", "Staff Update Term 4 Week 7 2025", "2026-11-23T09:00:00Z")], cur);
  assert.equal(wrongYear.best, null);
  assert.equal(wrongYear.previousReference.year, 2025, "labelled with its real year");
  for (const name of ["Staff Update Term 4 Week 6 2026", "Staff Update Term 3 Week 7 2026", "Staff Update Week 7 2026", "Staff Update T4W7"])
    assert.equal(B.matchStaffUpdate([file("b", name, "2026-11-23T09:00:00Z")], cur).best, null, name);
});

test("Staff Update: unverifiable school week presents nothing as current and says why", () => {
  const p = B.matchStaffUpdate([file("a", "Staff Update Term 4 Week 7 2026", "2026-11-23T09:00:00Z")], null, "No term dates are set up.");
  assert.equal(p.best, null);
  assert.equal(p.previousReference, null);
  assert.match(p.warnings[0], /current school week couldn't be verified/);
  assert.ok(!/not found in connected sources/.test(p.warnings[0]));
});
