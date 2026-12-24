// In-breaths between sentences: where a person would take one, never regular, never before a short line or at the start.
import { test } from "node:test";
import assert from "node:assert/strict";
import { load } from "./_load.mjs";

const { withBreaths } = await load("../engine/src/breaths.ts");
const dice = (seed) => () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
const say = (n) => ({ kind: "speech", text: Array(n).fill("word").join(" "), seq: 1 });
const gap = (ms = 350) => ({ kind: "pause", ms, seq: 1 });
const talk = Array.from({ length: 40 }, () => [gap(), say(14)]).flat();
const breaths = (l) => l.filter((x) => x.kind === "clip");

test("long talk has breaths, but not in every gap, and no two the same", () => {
  const b = breaths(withBreaths(talk, { said: 0 }, dice(5)));
  assert.ok(b.length > 12 && b.length < 34, String(b.length));
  assert.equal(new Set(b.map((x) => x.seed)).size, b.length);
  assert.ok(new Set(b.map((x) => x.ms)).size > 8);
  assert.ok(b.every((x) => x.name === "breath" && x.seq === 1 && x.ms >= 200 && x.ms <= 420 && x.level >= 0.5 && x.level <= 1));
});

test("the words, their order and the rest of the talk are untouched", () => {
  const out = withBreaths(talk, { said: 0 }, dice(3));
  assert.deepEqual(out.filter((x) => x.kind === "speech"), talk.filter((x) => x.kind === "speech"));
  // About a tenth of a second more for each breath at most, on average.
  const length = (l) => l.reduce((n, x) => n + (x.ms ?? 0), 0);
  assert.ok(length(out) - length(talk) < breaths(out).length * 160);
});

test("none before the first words, a short line, right after another sound, or in a tiny gap", () => {
  const always = () => 0;
  assert.equal(breaths(withBreaths([gap(), say(20)], { said: 0 }, always)).length, 0);
  assert.equal(breaths(withBreaths([gap(), say(3)], { said: 30 }, always)).length, 0);
  assert.equal(breaths(withBreaths([gap(80), say(20)], { said: 30 }, always)).length, 0);
  assert.equal(breaths(withBreaths([{ kind: "clip", name: "sigh" }, gap(), say(20)], { said: 30 }, always)).length, 1);
  assert.equal(breaths(withBreaths([gap(), say(20)], { said: 30 }, always)).length, 1);
});
