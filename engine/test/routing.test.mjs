import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import { load } from "./_load.mjs";

const golden = {
  quick: [
    "Hi there", "Thanks Dan", "Set a timer for pasta", "Remind me to mark Year 7 tomorrow",
    "When is recess?", "Spell accommodation", "How many days until Friday?", "Add milk to my list",
    "Turn off the kitchen lights", "Call Mum", "What time is it in Tokyo?", "Convert ten miles to km",
    "What's my next class?", "Is my flight on time?", "Define erosion", "What's half of $34?",
    "Wake me up at six", "Mute my phone", "When does the bus leave?", "What's the weather in Sydney?",
  ],
  everyday: [
    "What could I cook with leftover pumpkin?", "Any suggestions for indoor recess?",
    "Which novel should I read next?", "Recommend a picnic spot near Parramatta",
    "What should we pack for camp?", "Brainstorm names for the chess club",
    "Where could we go for lunch?", "Suggest a low-cost anniversary gift",
    "Draft a note to parents about swimming", "Write a birthday card for Dad", "Summarise the staff bulletin",
    "Explain fractions to Year 5", "Plan my day in Canberra", "Suggest dinner ideas", "Rewrite this email politely",
    "Give me a packing list", "How does compound interest work?", "Make a shopping list for tacos",
    "Help me organise tomorrow's lessons", "Describe the water cycle", "Summarize my bank statement",
    "Plan tomorrow around two meetings", "Give me five quiz questions", "Translate this letter into French",
    "Explain travel insurance", "Write feedback for a reluctant reader", "Draft a rent enquiry", "Plan a day at the beach",
  ],
  hard: [
    "Cell D9 shows #REF!", "My markbook formula doubles the total",
    "Fix it please", "The attendance portal won’t load", "Calendar sync is not working",
    "The app crashes on startup", "Decode this stack trace", "Broken link in my gradebook",
    "Error 403 on the booking page", "Why is Excel returning #VALUE!?",
    "Draft a detailed Year 8 progress report", "Prepare a formal school funding proposal",
    "Write a full end-of-term report", "I need a thorough curriculum review",
    "Produce a detailed student wellbeing policy", "Create a formal overnight camp risk assessment",
    "Debug my login function", "Build a homework tracker", "Write a script to sort photos", "Fix this SQL query",
    "Refactor the calendar component", "Create a website for our school", "Implement a CSV parser",
    "Write Python to chart attendance", "Design a database for receipts", "Code a travel calculator",
    "Summarise this 90-page policy", "Read several sources on literacy and compare findings",
    "Compare three mortgage offers", "Check the invoice before I pay it", "Review the contract before signing",
    "Draft a detailed report on attendance", "Reconcile two bank statements", "Read these four articles and summarise them",
    "Prepare a formal proposal for camp", "Check all recipients before sending the newsletter",
  ],
  deep: [
    "Investigate the drop in reading results", "Work out why our water usage doubled",
    "Figure out why staff keep missing notices", "What's causing these recurring charges?",
    "Trace the root cause of late bus arrivals", "Find out why the class average fell",
    "Compare our broadband options and recommend the best deal",
    "Weigh up three venues for camp and choose one",
    "Compare the available health plans and tell me which to pick",
    "Recommend a lender after comparing the mortgage offers",
    "Evaluate our transport alternatives and propose a plan",
    "Compare options for next year's timetable and suggest a way forward",
    "Research evidence for spaced practice", "Design a term plan for science", "Write a unit plan on rivers",
    "Audit our school attendance records", "Develop a strategy for reducing debt", "Research rail passes across Europe",
    "Make a multi-step plan to renovate the house", "Audit the code for reliability", "Research mortgage refinancing options",
    "Plan a full term of Year 9 maths", "Create a step-by-step plan to move interstate", "Audit my annual spending",
    "Develop a literacy strategy", "Research the best insulation for Sydney", "Design a six-week unit on poetry",
    "Research accessible routes through Japan", "Build a migration strategy for our database",
    "Audit the family budget", "Research the impact of homework", "Plan a whole unit on probability",
  ],
};

const dir = fs.mkdtempSync(os.tmpdir() + "/routing-");
process.env.MAUSDROID_DATA_DIR = dir;
fs.writeFileSync(dir + "/smart-models.json", JSON.stringify({
  ladders: { chatgpt: { light: "tiny", standard: "middle", heavy: "large" } }, log: [],
}));
fs.writeFileSync(dir + "/chatgpt-models.json", JSON.stringify({
  at: Date.now(), models: [
    { id: "tiny", efforts: [{ effort: "medium" }] },
    { id: "large", efforts: [{ effort: "high" }, { effort: "xhigh" }] },
  ],
}));
const { route, saveSlots, slotsStatus, noteUsage, nearLimit, pickModel, saveLadder, ensureDefaultBots, mainBot, toolsFor } = await load("test/_routing.mjs");
const ask = (text, surface = "chat", extra = {}) => route({
  text, surface, tools: [], attachments: [], retries: 0, promptTokens: 100, ...extra,
});

ensureDefaultBots();
const tools = (await toolsFor(mainBot(), false, true)).map(t => ({ name: t.spec.name, acts: !!t.risk || !!t.alwaysAsk }));
assert.ok(tools.some(t => t.acts));

for (const promptTokens of [100, 8000, 30000]) {
  const context = { promptTokens, tools: promptTokens === 100 ? [] : tools };
  test(`golden requests with ${context.tools.length} tools and ${promptTokens} prompt tokens`, t => {
    const misses = [];
    const total = Object.values(golden).flat().length;
    assert.ok(total >= 116);
    const start = performance.now();
    for (const [tier, requests] of Object.entries(golden)) {
      for (const text of requests) {
        const actual = ask(text, "chat", context).tier;
        if (actual !== tier) misses.push({ text, tier, actual });
        if (tier === "hard" || tier === "deep") assert.notEqual(actual, "quick", text);
      }
    }
    const average = (performance.now() - start) / total;
    t.diagnostic(`${total - misses.length}/${total}, ${average.toFixed(3)} ms per request. Misses ${JSON.stringify(misses)}`);
    assert.ok(average < 5);
    assert.ok(misses.length <= total * 0.1);
  });
}

test("only requests to act get the tool adjustment", () => {
  for (const text of ["Email the parents the excursion note", "Pay the electricity bill", "Delete last week's drafts"]) {
    const result = ask(text, "chat", { tools });
    assert.equal(result.score, ask(text).score + 10);
    assert.equal(result.tier, "quick");
  }
  for (const text of ["Draft an email to parents", "Remind me to pay the bill", "Explain how to delete a draft"]) {
    assert.equal(ask(text, "chat", { tools }).score, ask(text).score);
  }
});

test("voice and popup speed, hints, retries and decisions", () => {
  for (const surface of ["assistant-popup", "voice-call"]) {
    assert.equal(ask("Write a note", surface).tier, "quick");
    assert.equal(ask("Debug this script", surface).tier, "everyday");
    assert.equal(ask("Think harder and explain fractions", surface).tier, "hard");
    assert.equal(ask("Research rail passes", surface).tier, "hard");
  }
  assert.equal(ask("Explain gravity briefly").tier, "quick");
  assert.equal(ask("Research mortgages", "decision").tier, "quick");
  assert.equal(ask("Hi", "chat", { retries: 2 }).escalateTo, "deep");
});

test("speed hints respect the troubleshooting and research minimum tiers", () => {
  for (const surface of ["chat", "voice-call", "assistant-popup"]) {
    for (const task of ["#DIV/0!", "Fix this", "It won't open", "SyntaxError", "Debug SQL"]) {
      const result = ask("Quick answer: " + task, surface);
      assert.ok(result.score >= 25, task);
      assert.notEqual(result.tier, "quick", task);
    }
    for (const task of ["Investigate absenteeism", "Figure out why fees doubled", "Research fares", "Compare plans and recommend one"]) {
      const result = ask(task, surface, { userHint: "faster" });
      assert.ok(result.score >= 50, task);
      assert.ok(["hard", "deep"].includes(result.tier), task);
    }
  }
});

test("only background steps down until reset or a newer report", async () => {
  const p = { id: "chatgpt", label: "Example" };
  await noteUsage(p, { used: 0.9, resetsAt: Date.now() + 60000 });
  assert.equal(ask("Briefly debug this", "background").tier, "everyday");
  assert.equal(ask("Quick answer: investigate delays", "background").tier, "hard");
  assert.equal(ask("Debug this script", "background").tier, "everyday");
  assert.equal(ask("Debug this script").tier, "hard");
  assert.equal(ask("Debug this script", "routine").tier, "hard");
  await noteUsage(p, { used: 0.1 });
  assert.equal(nearLimit(p.id), false);
  await noteUsage(p, { limited: true, resetsAt: Date.now() - 1 });
  assert.equal(nearLimit(p.id), false);
});

test("migration, slot order, supported efforts and other providers", () => {
  assert.deepEqual(["quick", "everyday", "hard", "deep"].map(k => slotsStatus()[k]?.model), ["tiny", "middle", "large", undefined]);
  assert.equal(ask("Hi").effort, undefined);
  assert.equal(ask("Research literacy").effort, "xhigh");
  saveSlots({ quick: { model: "tiny" }, deep: { model: "large" } });
  assert.equal(ask("Debug this script").model, "tiny");
  assert.equal(ask("Debug this script").effort, "medium");
  saveSlots({ hard: { model: "middle" }, deep: { model: "large" } });
  assert.equal(ask("Hi").model, "middle");
  assert.equal(ask("Hi").effort, "low");
  saveSlots({ everyday: { model: "middle" } });
  assert.equal(ask("Research literacy").effort, "high");
  assert.equal(ask("Explain gravity").effort, "medium");
  assert.throws(() => saveSlots({ deep: { model: "../bad name" } }));
  saveLadder("other", { light: "small", standard: "mid", heavy: "big" });
  assert.equal(pickModel({ id: "other" }, "Research literacy").model, "big");
});

test("prompt, media and tool costs add up at the boundaries", () => {
  const score = extra => ask("Hi", "chat", extra).score;
  assert.equal(score({ requestTokens: 3000 }), 5);
  assert.equal(score({ requestTokens: 3001 }), 20);
  assert.equal(score({ requestTokens: 15000 }), 20);
  assert.equal(score({ requestTokens: 15001 }), 40);
  assert.equal(score({ promptTokens: 60000 }), 5);
  assert.equal(score({ promptTokens: 60001 }), 15);
  assert.equal(score({ tools: Array(9).fill({ name: "send", acts: true }) }), 5);
  const attached = kind => score({ attachments: [{ kind, bytes: 1024 }] });
  assert.equal(attached("application/pdf") - attached("image/png"), 10);
  assert.equal(attached("audio/wav") - attached("image/png"), 20);
  assert.equal(score({ retries: 10 }), 100);
});
