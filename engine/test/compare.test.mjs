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

test("money spare each pay: how many pays an over-budget option would take", () => {
  const r = m.compareOptions({ ...phones, budgetCents: 150000, sparePerPayCents: 150000, budgetNote: "from Payday" });
  // Gamma 149,900 fits now; make one that doesn't.
  const big = m.compareOptions({ ...phones, options: [...phones.options, { name: "Delta", priceCents: 310000, scores: { Battery: 50, Weight: 160 } }], budgetCents: 150000, sparePerPayCents: 150000, budgetNote: "from Payday" });
  assert.deepEqual(big.overBudget, [{ name: "Delta", priceCents: 310000, overCents: 160000, pays: 3 }]);
  assert.match(m.explain(big), /Budget: \$1,500\.00 \(from Payday\)/);
  assert.match(m.explain(big), /Delta: left out, \$3,100\.00 is \$1,600\.00 over budget; saving this pay's spare money, about 3 pays to cover it/);
  assert.equal(r.overBudget.length, 0);
});

test("compare_options with Payday: its own switch, only totals shared, nothing guessed", { timeout: 60000 }, async () => {
  let args = { ...phones, budgetCents: undefined, budgetFrom: "payday" };
  const model = await fakeModel((body) => (body.messages.at(-1).role === "tool" ? { text: "Done." } : { tool: "compare_options", args }));
  const e = await startEngine();
  try {
    await useModel(e, model.url);
    const bot = (await e.call("/api/state")).data.bots[0];
    await e.call("/api/features", "PUT", { name: "decisions.compare", on: true });
    const toolResult = async () => {
      const before = model.seen.length;
      await e.call(`/api/bots/${bot.id}/messages`, "POST", { text: "What can I afford?" });
      await e.until(async () => model.seen.length >= before + 2 && (await e.call(`/api/bots/${bot.id}/messages`)).data.at(-1)?.text === "Done.", "reply", 20000);
      return String(model.seen.at(-1).messages.findLast((x) => x.role === "tool").content);
    };
    const schema = () => JSON.stringify(model.seen.at(-1).tools.find((t) => (t.function?.name ?? t.name) === "compare_options"));

    // Switch off: no budgetFrom offered, and asking for it is refused.
    assert.match(await toolResult(), /Using Payday for the budget is switched off/);
    assert.doesNotMatch(schema(), /budgetFrom/);
    await e.call("/api/features", "PUT", { name: "decisions.paydayBudget", on: true });

    // On, but Payday isn't set up: asks for a budget instead of guessing.
    assert.match(await toolResult(), /Payday isn't set up yet/);
    assert.match(schema(), /budgetFrom/);

    // $2,000 a fortnight, rent $500 a fortnight → $1,500 spare each pay.
    await e.call("/api/payday/settings", "POST", { amountCents: 200000, firstPayDate: "2026-01-01", cycleDays: 14 });
    await e.call("/api/payday/expenses", "POST", { title: "Rent", kind: "bill", amountCents: 50000, frequency: "fortnightly", firstDueDate: "2026-01-02" });
    args = { ...phones, budgetCents: undefined, budgetFrom: "payday", options: [...phones.options, { name: "Delta", priceCents: 310000, scores: { Battery: 50, Weight: 160 } }] };
    const out = await toolResult();
    assert.match(out, /Budget: \$1,500\.00 \(from Payday: pay \$2,000\.00 − bills \$500\.00 − one-offs \$0\.00 − savings \$0\.00 = \$1,500\.00 spare each pay\)/);
    assert.match(out, /Delta: left out.*about 3 pays to cover it/);
    assert.doesNotMatch(out, /Rent/, "bill names are never shared");

    // The AI can't write its own "from Payday" note or spare amount.
    args = { ...phones, budgetNote: "from Payday: made up", sparePerPayCents: 1 };
    const forged = await toolResult();
    assert.doesNotMatch(forged, /made up|pays to cover/);

    // A budget of nothing spare: said plainly, no comparison.
    await e.call("/api/payday/expenses", "POST", { title: "Car", kind: "bill", amountCents: 160000, frequency: "fortnightly", firstDueDate: "2026-01-03" });
    args = { ...phones, budgetCents: undefined, budgetFrom: "payday" };
    assert.match(await toolResult(), /Nothing is spare this pay .*\$100\.00 short\). Tell the person; don't suggest buying anything/);
  } catch (err) {
    console.error(e.log().slice(-3000));
    throw err;
  } finally {
    await e.stop();
    model.close();
  }
});
