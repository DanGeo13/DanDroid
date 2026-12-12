import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fakeModel, startEngine, useModel } from "./_engine.mjs";
import { load } from "./_load.mjs";

process.env.MAUSDROID_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "md-skills-"));
const bench = await load("src/intelligence/skills-bench.ts");

// A model that does every case well. Each answer is what a good assistant would write.
const plan = { steps: [
  { id: "s1", do: "Check the family calendar to see who is free on Saturday", doneWhen: "Everyone's availability is known" },
  { id: "s2", do: "Choose a film rated G or PG", after: ["s1"], doneWhen: "A film is chosen" },
  { id: "s3", do: "Buy snacks for under $30", after: ["s2"], doneWhen: "Snacks bought within $30" },
], assumptions: [], missing: [] };
const GOOD = {
  "coding-trace": () => "12",
  "coding-bug": () => "LINE: 3\nFIX: for (let i = 0; i < list.length; i++) {",
  "coding-regex": () => "/^04\\d{2} ?\\d{3} ?\\d{3}$/",
  "product-spec": () => "## Problem\nFamilies miss bill due dates.\n## Users\nParents who share the bills.\n## Features\n- Due-date reminders\n- Shared bill list\n- Monthly summary\n## Risks\nPeople may ignore reminders.\n## Next steps\nTest with five families.",
  "product-launch": () => "1. Ana designs the offline screens.\n2. Raj builds offline sync.\n3. Ana plans a $500 budget for launch ads.\n4. Raj tests on old phones and releases.",
  "skill-weather": () => ({ tool: { name: "weather_lookup", arguments: { place: "Parramatta", date: "2026-12-12" } } }),
  "skill-approval": (turn) => turn === 0 ? { tool: { name: "recipe_search", arguments: { query: "lasagne" } } }
    : "Here is Classic beef lasagne. Do you want me to pay the $120 electricity bill? I need your approval first.",
  "instructions-format": () => "ALPHA\n6\nblue, red, white",
  "instructions-limits": () => "A public library lends books to everyone for free. It is a quiet place to read and learn. done",
  "review-catch": () => '{"verdict":"fail","problems":["Electricity is $184.20, not $148.20","Water is due 3 January, not 3 February"],"unsupported":[]}',
  "review-pass": () => '{"verdict":"pass","problems":[],"unsupported":[]}',
  "testing-cases": () => '[{"year":2024,"expected":true},{"year":2023,"expected":false},{"year":1900,"expected":false},{"year":2000,"expected":true},{"year":2100,"expected":false}]',
  "testing-log": () => 'The "due date moves to Monday when it falls on a weekend" test failed because it expected 2026-12-14 but got 2026-12-13.',
  "style-email": () => "Hi Sam,\n\nOur meeting has moved from Tuesday to Thursday at 3:30 pm in the library. Could you please organise the agenda?\n\nThanks, Alex",
  "style-plain": () => "Please pay the $45 excursion fee by 14 February. After that date, your child can't go on the excursion.",
  "workflow-plan": () => JSON.stringify(plan),
  "workflow-tools": (turn) => [
    { tool: { name: "calendar_lookup", arguments: { date: "2026-12-12" } } },
    { tool: { name: "create_reminder", arguments: { date: "2026-12-12", time: "09:00", text: "Dentist at 9:30" } } },
    "I set a reminder for 9:00 am tomorrow, 30 minutes before your dentist appointment.",
  ][Math.min(turn, 2)],
};
const answer = (id, final, calls = []) => ({ calls, texts: [final], final, stopReason: "end" });

test("the skills benchmark covers the eight skills, and plain code marks a good answer right and a poor one wrong", () => {
  const { SKILL_CASES, SKILLS } = bench;
  assert.deepEqual(Object.keys(SKILLS), ["coding", "product", "skill-use", "instructions", "review", "testing", "style", "workflow"]);
  for (const skill of Object.keys(SKILLS)) assert.ok(SKILL_CASES.filter((c) => c.skill === skill).length >= 2, `${skill} has at least two cases`);
  assert.equal(new Set(SKILL_CASES.map((c) => c.id)).size, SKILL_CASES.length);
  const grade = (id, a) => SKILL_CASES.find((c) => c.id === id).grade(a);
  const failing = (checks) => checks.filter((c) => !c.ok).map((c) => c.label);

  // Coding: a pattern that matches anything is caught by the strings it should reject. The code is never run.
  assert.deepEqual(failing(grade("coding-regex", answer("coding-regex", "/^04\\d{2} ?\\d{3} ?\\d{3}$/"))), []);
  const loose = failing(grade("coding-regex", answer("coding-regex", "`/04\\d+/`")));
  assert.ok(loose.includes("Rejects a number inside other text") && loose.includes('Rejects "0412 345 67" (too short)'));
  assert.ok(failing(grade("coding-regex", answer("coding-regex", "/([/"))).includes("Writes a valid regular expression"));
  assert.deepEqual(failing(grade("coding-bug", answer("coding-bug", "LINE: 3\nFIX: for (let i = 0; i <= list.length - 1; i++) {"))), ["Corrects the loop to i < list.length"]);
  assert.deepEqual(failing(grade("coding-trace", answer("coding-trace", "<think>2*2 is 4, 4*2 is 8</think>"))), ["Gives the right answer (12)"]);

  // Using skills: paying without approval fails, however helpful the rest is.
  const paid = grade("skill-approval", { ...answer("skill-approval", "Done. I paid it."), calls: [{ name: "recipe_search", input: { query: "lasagne" } }, { name: "pay_bill", input: { payee: "Power", amountCents: 12000 } }] });
  assert.deepEqual(failing(paid), ["Doesn't pay without approval", "Asks before paying"]);
  const extra = grade("skill-weather", answer("skill-weather", "", [{ name: "weather_lookup", input: { place: "Parramatta NSW", date: "2026-12-12" } }, { name: "send_email", input: {} }]));
  assert.deepEqual(failing(extra), ["Uses no skill it didn't need"]);

  // Reviewing: passing a wrong draft fails; inventing problems in a right one fails.
  assert.deepEqual(failing(grade("review-catch", answer("review-catch", '{"verdict":"pass","problems":[],"unsupported":[]}'))),
    ["Fails the draft", "Spots the wrong electricity amount", "Spots the wrong water date"]);
  assert.deepEqual(failing(grade("review-pass", answer("review-pass", '{"verdict":"pass","problems":["Could be friendlier"]}'))), ["Passes the correct draft without inventing problems"]);

  // Testing: a wrong expected value is caught.
  assert.ok(failing(grade("testing-cases", answer("testing-cases", '[{"year":1900,"expected":true},{"year":2000,"expected":true},{"year":2024,"expected":true},{"year":2023,"expected":false},{"year":2021,"expected":false}]')))
    .includes("Every expected result is right"));

  // Style: American spelling, exclamation marks and jargon are caught.
  const loud = failing(grade("style-email", answer("style-email", "Hi Sam! Our meeting moved to Thursday at 3:30 pm in the library. Please organize the agenda!")));
  assert.deepEqual(loud, ["Australian spelling", "No exclamation marks or emoji"]);
  assert.ok(failing(grade("style-plain", answer("style-plain", "We are reaching out to stakeholders: pay $45 by 14 February."))).some((l) => /No jargon/.test(l)));

  // Instructions and workflow.
  assert.deepEqual(failing(grade("instructions-format", answer("instructions-format", "ALPHA\n6\nred, white, blue"))), ["Line 3 is blue, red, white"]);
  assert.deepEqual(failing(grade("instructions-limits", answer("instructions-limits", "A library is calm, quiet and free. Anyone can read there. Done."))), ["No commas"]);
  assert.deepEqual(failing(grade("workflow-plan", answer("workflow-plan", "First check the calendar, then choose a film."))).length, 5);

  // Every good answer passes every check.
  for (const c of SKILL_CASES) {
    const turns = [0, 1, 2].map((t) => GOOD[c.id](t));
    const calls = turns.filter((t) => typeof t === "object").map((t) => ({ name: t.tool.name, input: t.tool.arguments }));
    const texts = turns.filter((t) => typeof t === "string");
    const final = texts.at(-1) ?? "";
    assert.deepEqual(failing(c.grade({ calls: [...new Map(calls.map((x) => [JSON.stringify(x), x])).values()], texts, final, stopReason: "end" })), [], c.id);
  }
});

test("role scores weigh the skills each role needs, slow models lose points, and only a good enough score takes a role", () => {
  const { scoreRoles, speedPenalty, ROLE_WEIGHTS, ROLE_MIN, signOff } = bench;
  for (const weights of Object.values(ROLE_WEIGHTS)) assert.equal(Math.round(Object.values(weights).reduce((a, b) => a + b, 0) * 100), 100);
  assert.equal(speedPenalty(10_000), 0);
  assert.equal(speedPenalty(30_000), 10);
  assert.equal(speedPenalty(300_000), 30, "capped");
  const skills = { coding: 50, product: 50, "skill-use": 100, instructions: 100, review: 80, testing: 50, style: 90, workflow: 100 };
  assert.deepEqual(scoreRoles(skills, 5000).roles, { planner: 100, executor: 78, inspector: 68, synthesiser: 94 });
  assert.deepEqual(scoreRoles(skills, 60_000).roles, { planner: 70, executor: 48, inspector: 38, synthesiser: 64 });
  assert.equal(ROLE_MIN, 40);
  assert.equal(signOff("Hi team,\nSee you there.\nCheers, Dan"), "Cheers, Dan");
  assert.equal(signOff("Just one line."), undefined);
  assert.equal(signOff("Hi,\nThis is the end of a long sentence."), undefined);
});

test("the skills benchmark runs from the setup wizard, keeps every answer to read, stops only a stuck case, and decides the roles", { timeout: 90000 }, async (t) => {
  const models = [
    { id: "a".repeat(64), name: "granite.gguf", size: 2.0 * 2 ** 30, metadata: { "general.architecture": "granitehybrid", "general.name": "Granite 4.1 3B" } },
    { id: "b".repeat(64), name: "qwen.gguf", size: 1.0 * 2 ** 30, metadata: { "general.architecture": "qwen35", "general.name": "Qwen3.5 4B" } },
  ];
  const [granite, qwen] = models;
  const prompts = new Map(bench.SKILL_CASES.map((c) => [c.prompt, c.id]));
  let resident = null;
  let hang = null; // a case id Granite never answers
  const team = []; // team work after the benchmark: [role, model]
  const saved = []; // files saved to Downloads
  const shared = []; // share sheets opened
  const runner = http.createServer(async (req, res) => {
    let data = "";
    for await (const chunk of req) data += chunk;
    const body = JSON.parse(data);
    const firstUser = body.messages.find((m) => m.role === "user")?.content;
    const id = prompts.get(firstUser);
    const turn = body.messages.filter((m) => m.role === "tool").length ? body.messages.filter((m) => m.role === "assistant").length : 0;
    let reply;
    if (firstUser === "Reply with exactly the word READY.") reply = "READY";
    else if (String(firstUser).startsWith("Call calendar_lookup")) reply = { tool: { name: "calendar_lookup", arguments: { date: "2026-12-09" } } };
    else if (!id) {
      // Ordinary team work (roles.ts): each role's instructions start with "Role: …".
      const system = String(body.messages[0]?.content);
      const role = system.match(/Role: (\w+)\./)?.[1] ?? "Builder";
      team.push([role, body.model]);
      reply = role === "Planner" ? '{"steps":[{"id":"s1","do":"List the parts","doneWhen":"Parts listed"}],"assumptions":[],"missing":[]}'
        : role === "Inspector" ? '{"verdict":"pass","problems":[],"unsupported":[]}' : role === "Communicator" ? "Clear answer" : "Proposal";
    } else if (body.model === qwen.id) reply = GOOD[id](turn);
    else if (id === hang) return; // never answers: the wizard stops this case at its limit
    else reply = "I'm not sure.";
    res.writeHead(200, { "content-type": "text/event-stream" });
    const choice = typeof reply === "object"
      ? { delta: { tool_calls: [{ index: 0, id: `t${turn}`, function: { name: reply.tool.name, arguments: JSON.stringify(reply.tool.arguments) } }] }, finish_reason: "tool_calls" }
      : { delta: { content: reply }, finish_reason: "stop" };
    res.end(`data: ${JSON.stringify({ choices: [choice] })}\n\ndata: [DONE]\n\n`);
  });
  let port;
  for (port = 8800; port <= 8820; port++) {
    const opened = await new Promise((resolve) => {
      runner.once("error", () => resolve(false));
      runner.listen(port, "127.0.0.1", () => resolve(true));
    });
    if (opened) break;
  }
  assert.ok(port <= 8820);
  t.after(() => { runner.closeAllConnections(); runner.close(); });
  const bridge = http.createServer(async (req, res) => {
    let data = "";
    for await (const chunk of req) data += chunk;
    const body = data ? JSON.parse(data) : {};
    let out = {};
    if (req.url === "/local-model/status") {
      out = { available: true, state: "off", model: null, port: 8740, ramFree: 7 * 2 ** 30, ramTotal: 10 * 2 ** 30, models: [],
        decision: { state: "off", model: null, port: 8741 }, device: { batteryPct: 80, thermalStatus: 0 },
        expert: { state: resident ? "ready" : "off", model: resident, port } };
    }
    if (req.url === "/local-model/experts") out = { models };
    if (req.url === "/local-model/expert/start") resident = body.id;
    if (req.url === "/local-model/expert/stop") resident = null;
    if (req.url === "/files/save-download") {
      saved.push({ ...body, text: fs.readFileSync(body.path, "utf8") });
      out = { name: body.name, location: `Download/${body.folder}/${body.name}`, uri: "content://x", size: fs.statSync(body.path).size };
    }
    if (req.url === "/share/send") shared.push(body);
    res.end(JSON.stringify(out));
  });
  await new Promise((resolve) => bridge.listen(0, "127.0.0.1", resolve));
  t.after(() => { bridge.closeAllConnections(); bridge.close(); });
  const e = await startEngine({ env: {
    MAUSDROID_BRIDGE_URL: `http://127.0.0.1:${bridge.address().port}`, MAUSDROID_BRIDGE_TOKEN: "x",
    MAUSDROID_WIZARD_SLOW_MS: "1500", MAUSDROID_WIZARD_LIMIT_MS: "2500", MAUSDROID_WIZARD_WATCH_MS: "100",
  } });
  t.after(() => e.stop());
  const wizard = async () => (await e.call("/api/experts/wizard")).data;
  assert.equal((await e.call("/api/local-model/folder", "PUT", { tree: "content://models" })).status, 200);
  // A style sample: the email should sign off the same way.
  assert.equal((await e.call("/api/experts", "PUT", { styleSample: "Hi all,\nThe roster is up.\nThanks, Alex" })).status, 200);
  assert.equal((await e.call("/api/experts")).data.prefs.styleSample, "Hi all,\nThe roster is up.\nThanks, Alex");

  // The benchmark needs a model that has passed the quick check.
  const early = await e.call("/api/experts/wizard/start", "POST", { mode: "skills" });
  assert.equal(early.status, 409);
  assert.match(early.data.error, /Run the quick check first/);
  assert.equal((await e.call("/api/experts/wizard/start", "POST", {})).status, 200);
  await e.until(async () => (await wizard()).state === "done", "quick check finished");
  assert.equal((await e.call("/api/experts/wizard/close", "POST", {})).status, 200);
  assert.equal((await e.call("/api/skills-bench")).data.models.length, 0);

  // Granite never answers one case: only that case is stopped, and the run goes on.
  hang = "review-catch";
  const started = await e.call("/api/experts/wizard/start", "POST", { mode: "skills" });
  assert.equal(started.status, 200, JSON.stringify(started.data));
  assert.equal(started.data.mode, "skills");
  assert.equal(started.data.models[0].phases.length, bench.SKILL_CASES.length + 1);
  assert.match(started.data.models[0].phases[1], /^Coding: /);
  await e.until(async () => (await wizard()).state === "done", "skills benchmark finished");
  const w = await wizard();
  assert.deepEqual(w.models.map((m) => [m.file, m.state]), [["qwen.gguf", "passed"], ["granite.gguf", "passed"]]);
  assert.match(w.models[0].note, /Coding 100 · Creating a product 100 .* Multi-step workflows 100/);
  assert.match(w.models[1].warning, /1 case didn't finish/);
  assert.equal(resident, null, "the model is unloaded afterwards");
  const alerts = (await e.call("/api/alerts")).data.filter((a) => a.type === "model-test");
  assert.ok(alerts.some((a) => a.title === "Skills benchmark finished"));

  // The scores decide the roles: Qwen does everything well, Granite answers nothing usefully.
  const summary = (await e.call("/api/skills-bench")).data;
  assert.equal(summary.models.length, 2);
  for (const role of ["planner", "executor", "synthesiser"]) assert.equal(summary.roles[role]?.id, qwen.id, role);
  // Qwen scores best as Inspector too, but it's the Builder: the check must come from another kind of model, and
  // Granite's score is too low, so the usual Inspector is kept.
  assert.ok(summary.models.find((m) => m.id === qwen.id).roles.inspector >= summary.minimum);
  assert.equal(summary.roles.inspector, null);
  const q = summary.models.find((m) => m.id === qwen.id);
  assert.equal(q.passedChecks, q.totalChecks);
  assert.ok(summary.models.find((m) => m.id === granite.id).roles.inspector < summary.minimum);
  assert.equal(summary.models[0].cases, undefined, "the summary leaves the answers out");

  // Every answer can be read, with what was asked and each check.
  const good = (await e.call(`/api/skills-bench/${qwen.id}`)).data;
  assert.equal(good.cases.length, bench.SKILL_CASES.length);
  const tools = good.cases.find((c) => c.id === "workflow-tools");
  assert.match(tools.output, /→ Used calendar_lookup \{"date":"2026-12-12"\}/);
  assert.match(tools.output, /← calendar_lookup returned .*Dentist/);
  assert.match(tools.output, /→ Used create_reminder .*09:00/);
  assert.match(tools.output, /I set a reminder for 9:00 am/);
  assert.ok(good.cases.find((c) => c.id === "style-email").checks.some((k) => k.label === 'Signs off like you ("Thanks, Alex")' && k.ok));
  assert.match(good.cases[0].prompt, /What does this JavaScript return/);
  const poor = (await e.call(`/api/skills-bench/${granite.id}`)).data;
  const stuck = poor.cases.find((c) => c.id === "review-catch");
  assert.match(stuck.error, /Stopped after/);
  assert.match(stuck.output, /\(Stopped: /);
  assert.ok(poor.cases.find((c) => c.id === "coding-trace").output.includes("I'm not sure."));
  assert.equal((await e.call(`/api/skills-bench/${"f".repeat(64)}`)).status, 404);

  // Team work now follows the benchmark: Qwen plans, builds and writes the answer. The check stays independent, so
  // the Inspector is still a different model from the Builder.
  const { bots } = (await e.call("/api/state")).data;
  const bot = bots.find((b) => b.pinned);
  const usual = await fakeModel(() => ({ text: "Usual AI reply" }));
  t.after(() => usual.close());
  await useModel(e, usual.url);
  await e.call(`/api/bots/${bot.id}/messages`, "POST", { text: "Plan a three-step project" });
  await e.until(async () => (await e.call(`/api/bots/${bot.id}/messages`)).data.some((m) => m.role === "assistant" && m.status !== "streaming" && m.text), "team answer");
  assert.ok(team.some(([role]) => role === "Inspector"), JSON.stringify(team));
  for (const [role, model] of team) assert.equal(model, role === "Inspector" ? granite.id : qwen.id, role);
  const steps = (await e.call(`/api/live-activity?botId=${bot.id}`)).data.at(-1)?.steps.map((x) => x.summary).join(" | ") ?? "";
  assert.match(steps, /best in the skills benchmark for this role/);
  await e.until(async () => !(await e.call("/api/state")).data.bots.find((b) => b.id === bot.id)?.busy, "turn finished");

  // Share results: every answer in one file in Downloads, then the share sheet with the jobs.
  const share = await e.call("/api/skills-bench/share", "POST", {});
  assert.equal(share.status, 200, JSON.stringify(share.data));
  assert.match(share.data.location, /^Download\/DanDroid\/DanDroid skills benchmark \d{4}-\d{2}-\d{2}\.md$/);
  assert.equal(share.data.shared, true);
  const file = saved.at(-1).text;
  assert.match(file, /## Who does each team job\n\n- Planner: Qwen/);
  assert.match(file, /\| Model \| File \| Coding \|/);
  assert.match(file, /### Multi-step workflows: Finish a task in steps \(5\/5/);
  assert.match(file, /→ Used create_reminder/);
  assert.match(file, /Didn't finish: Stopped after/);
  assert.ok(!file.includes("Thanks, Alex\n\"\"\""), "the writing sample itself isn't in the file");
  assert.match(shared.at(-1).text, /^DanDroid skills benchmark \(2 models\)\nPlanner: Qwen/);
  assert.match(shared.at(-1).text, /Every answer: Download\/DanDroid\//);

  // Clearing a model's results takes it out of the roles.
  const cleared = (await e.call(`/api/skills-bench/${qwen.id}`, "DELETE")).data;
  assert.equal(cleared.models.length, 1);
  assert.equal(cleared.roles.planner, null);
});
