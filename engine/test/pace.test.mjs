// The pace inside a sentence (pace.ts): it moves, it isn't a pattern, the chosen speed stays the average, figures aren't rushed.
import { test } from "node:test";
import assert from "node:assert/strict";
import { load } from "./_load.mjs";

const m = await load("test/_pace-entry.ts");
/** Repeatable chance, so a failure can be looked at. */
const dice = (seed) => () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296);
const T = "I had a look at the kettles for you this morning, and the one you liked is back in the shop near your work.";
const speeds = (c) => c.map((p) => p[1]);
const spread = (v) => { const a = v.reduce((x, y) => x + y, 0) / v.length; return Math.sqrt(v.reduce((x, y) => x + (y - a) ** 2, 0) / v.length); };
const mean = (v) => v.reduce((x, y) => x + y, 0) / v.length;

test("parts of a sentence are clearly faster than others, within limits", () => {
  for (let s = 1; s <= 200; s++) {
    const n = speeds(m.paceCurve(T, "natural", dice(s)));
    const l = speeds(m.paceCurve(T, "lively", dice(s)));
    assert.ok(Math.max(...n) / Math.min(...n) > 1.08, `seed ${s}: ${n}`);
    assert.ok(n.every((v) => v >= 0.82 && v <= 1.24) && l.every((v) => v >= 0.74 && v <= 1.38));
  }
  const all = (k) => mean(Array.from({ length: 200 }, (_, s) => spread(speeds(m.paceCurve(T, k, dice(s + 1))))));
  assert.ok(all("lively") > all("natural") * 1.3);
});

test("the same sentence is never paced the same way twice, and the fast part moves about", () => {
  const a = Array.from({ length: 100 }, (_, s) => speeds(m.paceCurve(T, "natural", dice(s + 1))));
  assert.equal(new Set(a.map(String)).size, 100);
  const fastest = new Set(a.map((v) => v.indexOf(Math.max(...v))));
  assert.ok(fastest.size >= 10, `the fastest word was only ever one of ${fastest.size}`);
});

test("the speed chosen in Settings stays the average", () => {
  const took = Array.from({ length: 400 }, (_, s) => {
    const c = m.paceCurve(T, "natural", dice(s + 1));
    let from = 0;
    return c.reduce((n, [at, v]) => { const long = 2 * (at - from); from += long; return n + long / v; }, 0);
  });
  assert.ok(Math.abs(mean(took) - 1) < 0.03, String(mean(took)));
});

test("prices, dates and times are never hurried", () => {
  const t = "The cheapest one is forty-two dollars fifty and it comes on Tuesday the third of January.";
  const words = t.split(" ");
  for (let s = 1; s <= 200; s++) m.paceCurve(t, "lively", dice(s)).forEach(([, v], i) => {
    if (m.isFigure(words[i].toLowerCase().replace(/[^a-z0-9-]/g, ""))) assert.ok(v <= 1, `${words[i]} at ${v}`);
  });
});

test("even is one steady speed, and short bits aren't chopped up", () => {
  const items = [{ kind: "speech", text: T }, { kind: "pause", ms: 300 }];
  assert.equal(m.withPace(items, "even"), items);
  assert.equal(m.paceCurve("Okay, sure.", "natural", dice(3)).length, 1);
  assert.deepEqual(m.paceCurve("...", "natural"), []);
});

test("words, moods and speeds are untouched; breaths vary a little", () => {
  const out = m.withPace([{ kind: "speech", text: T, mood: "gentle", rate: 0.96, seq: 2 }, { kind: "pause", ms: 300, seq: 2 }, { kind: "clip", name: "breath", seq: 2 }], "natural", dice(9));
  const { pace, ...rest } = out[0];
  assert.deepEqual(rest, { kind: "speech", text: T, mood: "gentle", rate: 0.96, seq: 2 });
  assert.ok(pace.every(([at], i) => at > 0 && at < 1 && (!i || at > pace[i - 1][0])));
  assert.ok(out[1].ms >= 240 && out[1].ms <= 375);
  assert.deepEqual(out[2], { kind: "clip", name: "breath", seq: 2 });
});
