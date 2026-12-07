// Personal decisions: compare options against a budget and what matters, in plain arithmetic (whole cents), with
// the working shown; missing numbers are asked for, never guessed; nothing is ever bought.
import { test } from "node:test";
import assert from "node:assert/strict";
import { fakeModel, startEngine, useModel } from "./_engine.mjs";
import { load } from "./_load.mjs";

const m = await load("src/compare.ts");

const phones = {
  question: "Which phone?",
  budgetCents: 120000,
  priceWeight: 3,
  criteria: [
    { name: "Battery", weight: 4, better: "higher", unit: "h" },
    { name: "Weight", weight: 1, better: "lower", unit: "g" },
  ],
  options: [
    { name: "Alpha", priceCents: 99900, scores: { Battery: 20, Weight: 200 } },
    { name: "Beta", priceCents: 119900, scores: { Battery: 30, Weight: 180 } },
    { name: "Gamma", priceCents: 149900, scores: { Battery: 40, Weight: 170 } },
  ],
};

test("money is whole cents, shown as dollars", () => {
  assert.equal(m.money(0), "$0.00");
  assert.equal(m.money(5), "$0.05");
  assert.equal(m.money(129900), "$1,299.00");
  assert.equal(m.money(123456789), "$1,234,567.89");
  assert.equal(m.money(-250), "-$2.50");
});

test("over-budget options are left out; points and totals can be checked by hand", () => {
  const r = m.compareOptions(phones);
  assert.deepEqual(r.overBudget, [{ name: "Gamma", priceCents: 149900, overCents: 29900 }]);
  assert.deepEqual(r.ranked.map((x) => x.name), ["Beta", "Alpha"]);
  // Beta: price 0 pts ×3, battery 100 ×4, weight 100 ×1 → 500/8 = 62.5 → 63. Alpha: 100×3 + 0 + 0 = 300/8 = 37.5 → 38.
  const [beta, alpha] = r.ranked;
  assert.deepEqual(beta.parts.map((p) => p.points), [0, 100, 100]);
  assert.equal(beta.exact, 62.5);
  assert.equal(beta.total, 63);
  assert.equal(alpha.total, 38);
  assert.equal(r.closeCall, false);
  // Alpha wins only on price: price would need weight w' with (w'−3)·100 > 500−300 → w' = 6 > 5, so nothing flips it.
  assert.deepEqual(r.wouldFlip, []);
  const text = m.explain(r, { Battery: "h", Weight: "g" });
  assert.match(text, /Best fit: Beta \(63\/100\), \$1\.00 under budget/);
  assert.match(text, /Runner-up: Alpha \(38\/100\), better on Price/);
  assert.match(text, /Gamma: left out, \$1,499\.00 is \$299\.00 over budget/);
  assert.match(text, /Battery 30 h → 100 pts ×4/);
  assert.match(text, /Nothing has been bought, booked or paid for/);
});

test("what would change the answer, close calls and ties", () => {
  const r = m.compareOptions({ ...phones, priceWeight: 4, criteria: [{ name: "Battery", weight: 3, better: "higher" }] });
  // Beta 300/7 ≈ 42.9, Alpha 400/7 ≈ 57.1 → Alpha first; Battery to 5 gives Beta 500 > 400.
  assert.equal(r.ranked[0].name, "Alpha");
  assert.deepEqual(r.wouldFlip, [{ criterion: "Battery", from: 3, to: 5 }]);
  assert.match(m.explain(r), /if Battery mattered 5\/5 instead of 3\/5, Beta would come first/);
  // A dead heat: the cheaper one is first, and that's said.
  const tie = m.compareOptions({ options: [{ name: "P", priceCents: 500, scores: { Q: 1 } }, { name: "R", priceCents: 400, scores: { Q: 2 } }], priceWeight: 3, criteria: [{ name: "Q", weight: 3, better: "higher" }] });
  assert.equal(tie.ranked[0].name, "R");
  const even = m.compareOptions({ options: [{ name: "P", priceCents: 400, scores: { Q: 2 } }, { name: "R", priceCents: 500, scores: { Q: 1 } }], priceWeight: 3, criteria: [{ name: "Q", weight: 3, better: "lower" }] });
  assert.equal(even.tieBrokenBy, "price");
  assert.equal(even.ranked[0].name, "P");
  assert.match(m.explain(even), /scored the same; P is first because it costs less/);
});

test("things that are equal everywhere are said not to matter; no budget needs no prices", () => {
  const r = m.compareOptions({ criteria: [{ name: "Stars", better: "higher" }, { name: "Size", better: "higher" }], options: [{ name: "X", scores: { Stars: 4, Size: 10 } }, { name: "Y", scores: { Stars: 4, Size: 12 } }] });
  assert.deepEqual(r.allEqual, ["Stars"]);
  assert.equal(r.ranked[0].name, "Y");
  assert.match(m.explain(r), /Same for every option \(so it doesn't change the result\): Stars/);
});

test("nothing in budget: the closest is named", () => {
  const r = m.compareOptions({ ...phones, budgetCents: 50000 });
  assert.equal(r.ranked.length, 0);
  assert.match(m.explain(r), /None of the options fits the budget\. The closest is Alpha at \$999\.00 \(\$499\.00 over\)/);
});

test("missing or bad numbers are asked for, never guessed", () => {
  assert.throws(() => m.compareOptions({ options: [{ name: "A" }] }), /at least two options/);
  assert.throws(() => m.compareOptions({ ...phones, options: [phones.options[0], { name: "Beta", priceCents: 1, scores: { Battery: 30 } }] }), /missing \(ask the person or look them up; don't guess\): Beta: Weight\./);
  assert.throws(() => m.compareOptions({ ...phones, budgetCents: 1200.5 }), /whole number of cents/);
  assert.throws(() => m.compareOptions({ ...phones, options: [{ ...phones.options[0], priceCents: 999.99 }, phones.options[1]] }), /price of "Alpha" must be a whole number of cents/);
  assert.throws(() => m.compareOptions({ budgetCents: 100, criteria: [{ name: "Q", better: "higher" }], options: [{ name: "A", priceCents: 50, scores: { Q: 1 } }, { name: "B", scores: { Q: 2 } }] }), /every option needs a price\. Missing: B/);
  assert.throws(() => m.compareOptions({ ...phones, criteria: [{ name: "Battery", weight: 9, better: "higher" }] }), /0 \(ignore\) to 5/);
  assert.throws(() => m.compareOptions({ ...phones, criteria: [{ name: "Battery", better: "more" }] }), /higher or lower/);
  assert.throws(() => m.compareOptions({ ...phones, options: [phones.options[0], { ...phones.options[1], name: "alpha" }] }), /both called/);
  assert.throws(() => m.compareOptions({ options: [{ name: "A" }, { name: "B" }] }), /Nothing to compare on/);
});

test("the compare_options tool: off by default, then the bot gets the working", { timeout: 60000 }, async () => {
  const model = await fakeModel((body) => {
    const last = body.messages.at(-1);
    if (last.role === "tool") return { text: "Here's the comparison." };
    if (!body.tools?.some((t) => (t.function?.name ?? t.name) === "compare_options")) return { text: "No compare tool." };
    return { tool: "compare_options", args: phones };
  });
  const e = await startEngine();
  try {
    await useModel(e, model.url);
    const bot = (await e.call("/api/state")).data.bots[0];
    const ask = async () => {
      await e.call(`/api/bots/${bot.id}/messages`, "POST", { text: "Compare these phones" });
      return e.until(async () => {
        const msgs = (await e.call(`/api/bots/${bot.id}/messages`)).data;
        const last = msgs.at(-1);
        return last?.role === "assistant" && last.status !== "streaming" && last.text ? last.text : null;
      }, "a reply", 20000);
    };
    assert.equal(await ask(), "No compare tool.");
    await e.call("/api/features", "PUT", { name: "decisions.compare", on: true });
    assert.equal(await ask(), "Here's the comparison.");
    const toolMsg = model.seen.at(-1).messages.find((x) => x.role === "tool");
    assert.match(String(toolMsg.content), /Best fit: Beta \(63\/100\)/);
    assert.match(String(toolMsg.content), /Nothing has been bought/);
    // No approval card: it only calculates.
    assert.deepEqual((await e.call("/api/cards")).data, []);
  } catch (err) {
    console.error(e.log().slice(-3000));
    throw err;
  } finally {
    await e.stop();
    model.close();
  }
});
