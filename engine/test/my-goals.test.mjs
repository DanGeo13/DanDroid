// Dan's own goals: kept up to date by talking to a bot, a plan that waits for his yes, steps that become tasks,
// reminders (saved code, no AI) and routines, one Undo, and every feature switchable by asking.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { load } from "./_load.mjs";
import { fakeModel, startEngine, useModel } from "./_engine.mjs";

process.env.MAUSDROID_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "md-my-goals-"));
const m = await load("test/_my-goals-entry.ts");
const RUN = [{ text: "Buy running shoes", due: "2027-01-09" }, { text: "Run for 20 minutes", time: "7:00", days: [1, 3, 5] }, { text: "Find a new running route", who: "dandroid", time: "17:00", days: [0] }];

test("a plan sets nothing up until it's agreed; then steps become a task, a no-AI reminder and a routine", () => {
  const g = m.addGoal({ title: "Run 5 km", why: "To feel fitter", by: "2027-03-28", steps: RUN });
  assert.equal(m.goalView(g).waiting, true);
  assert.equal(m.listRoutines().length, 0);
  const on = m.startPlan(g.id, "bot1");
  const [shoes, run, route] = on.steps;
  assert.equal(m.getTodo(shoes.todoId).title, "Buy running shoes");
  const reminder = m.getRoutine(run.routineId), job = m.getRoutine(route.routineId);
  assert.deepEqual([reminder.title, reminder.mode, reminder.schedule.kind, reminder.schedule.days, reminder.schedule.time], ["Run for 20 minutes", "script", "weekly", [1, 3, 5], "07:00"]);
  assert.equal(m.scriptProblem(reminder.script), null, "the reminder's code passes the same checks as any saved code");
  assert.notEqual(job.mode, "script");
  assert.throws(() => m.startPlan(g.id, "bot1"), /already started/);

  // "I did my run": counted, and in the weekly line.
  m.updateGoal(g.id, { did: [run.id], note: "Ran 2 km without stopping" }, "bot1");
  assert.deepEqual(m.weeklyProgress(), [{ title: "Run 5 km", detail: "Run for 20 minutes: 1 of 3 this week · 1 step to go" }]);
  assert.match(m.goalLines(), /Ran 2 km without stopping/);
  assert.match(m.weeklyProgress(Date.now() + 8 * 86_400_000)[0].detail, /0 of 3 this week/);

  // Ticked on the Tasks screen: done here too.
  m.updateTodo(shoes.todoId, { done: true });
  assert.equal(m.goalView(m.getGoal(g.id)).done, 1);

  // "Make it 6:30 instead": the same routine moves, and what he logged stays.
  const moved = m.updateGoal(g.id, { steps: [{ id: shoes.id, text: shoes.text }, { id: run.id, text: run.text, time: "06:30", days: [1, 3, 5] }] }, "bot1");
  assert.equal(moved.steps[1].routineId, run.routineId);
  assert.equal(moved.steps[1].times.length, 1);
  assert.equal(m.getRoutine(run.routineId).schedule.time, "06:30");
  assert.equal(m.getRoutine(route.routineId), undefined, "a step taken out takes its routine with it");
  const back = m.undoGoal(g.id, "bot1");
  assert.equal(m.getRoutine(run.routineId).schedule.time, "07:00");
  assert.ok(m.getRoutine(back.steps[2].routineId), "undo makes the removed routine again");
  assert.throws(() => m.undoGoal(g.id, "bot1"), /nothing to undo/);

  // Pause and carry on; a routine he switched off himself stays off when something else changes.
  m.updateGoal(g.id, { status: "paused" }, "bot1");
  assert.equal(m.getRoutine(run.routineId).enabled, false);
  m.updateGoal(g.id, { status: "active" }, "bot1");
  assert.equal(m.getRoutine(run.routineId).enabled, true);
  m.updateRoutine(run.routineId, { enabled: false });
  m.updateGoal(g.id, { note: "Rest week" }, "bot1");
  assert.equal(m.getRoutine(run.routineId).enabled, false);
});

test("dropping a goal clears its open tasks and stops its reminders; Undo brings them back", () => {
  const g = m.addGoal({ title: "Learn piano", steps: [{ text: "Find a teacher" }, { text: "Practise", time: "18:00" }] });
  const on = m.startPlan(g.id, "bot1");
  m.updateGoal(g.id, { status: "dropped" }, "bot1");
  assert.equal(m.getTodo(on.steps[0].todoId).status, "dismissed");
  assert.equal(m.getRoutine(on.steps[1].routineId).enabled, false);
  assert.ok(!m.listGoals().some((x) => x.id === g.id));
  m.undoGoal(g.id, "bot1");
  assert.equal(m.getTodo(on.steps[0].todoId).status, "open");
  assert.equal(m.getRoutine(on.steps[1].routineId).enabled, true);
  // Undoing the very first change (adding it) removes it.
  const h = m.addGoal({ title: "Read more" });
  assert.equal(m.undoGoal(h.id, "bot1"), null);
  assert.throws(() => m.getGoal(h.id), /no goal with that id/);
});

test("undoing the start of a plan takes its tasks and routines away again", () => {
  const g = m.addGoal({ title: "Tidy garage", steps: [{ text: "Hire a skip" }, { text: "Sort one shelf", time: "10:00", days: [6] }] });
  const on = m.startPlan(g.id, "bot1");
  const off = m.undoGoal(g.id, "bot1");
  assert.equal(off.agreed, false);
  assert.equal(m.getRoutine(on.steps[1].routineId), undefined);
  assert.equal(m.getTodo(on.steps[0].todoId).status, "dismissed");
});

test("wrong details get a plain reason and change nothing", () => {
  const n = m.listGoals(true).length;
  for (const [input, why] of [[{ title: " " }, /what the goal is/], [{ title: "X", by: "Easter" }, /YYYY-MM-DD/], [{ title: "X", by: "2027-02-31" }, /YYYY-MM-DD/], [{ title: "X", steps: [{ text: "a", days: [1] }] }, /needs a time/], [{ title: "X", steps: [{ text: "a", time: "7", days: [1] }] }, /isn't a time/], [{ title: "X", steps: [{ text: "a", time: "07:00", days: [8] }] }, /0 \(Sunday\)/], [{ title: "run 5 KM" }, /already a goal/]])
    assert.throws(() => m.addGoal(input), why);
  assert.equal(m.listGoals(true).length, n);
  const g = m.listGoals()[0];
  assert.throws(() => m.updateGoal(g.id, {}, "bot1"), /Nothing to change/);
  assert.throws(() => m.updateGoal(g.id, { did: ["step_nope"] }, "bot1"), /no step/);
});

test("every available feature, and the switches on other screens, can be changed by asking", async () => {
  const all = m.listSelfSettings();
  for (const [name, f] of Object.entries(m.FEATURES).filter(([, f]) => f.available)) assert.ok(all.some((s) => s.name === name && s.label.startsWith(f.label)), `${name} can't be changed by asking`);
  assert.deepEqual([(await m.changeSelfSetting("agent.workList", "on")).label, m.SELF_SETTINGS["agent.workList"].get()], ["Work list", true]);
  // Each on/off setting really goes both ways.
  for (const s of all.filter((x) => x.values === "on / off")) for (const v of ["off", "on"]) assert.equal((await m.changeSelfSetting(s.name, v)).after, v === "on", `${s.name} → ${v}`);
  for (const [n, v] of [["brief_goals", "daily"], ["brief_events", "never"], ["brief_holidays", "skip"], ["decision_intelligence", "disabled"], ["speech_pause", "relaxed"], ["speech_expressiveness", "subtle"]]) assert.equal((await m.changeSelfSetting(n, v)).after, v);
  await assert.rejects(m.changeSelfSetting("brief_goals", "sometimes"), /monday, daily, off/);
  // What lowers a guard, or sends more to an online AI, is flagged so the bot says so.
  assert.match(m.loosening("proactive.codo", "off"), /guard rails/);
  assert.match(m.loosening("decision_intelligence", "proactive"), /by itself/);
  await m.changeSelfSetting("decisions.replyDesk", "off");
  assert.match(m.loosening("decisions.replyDesk", "on"), /ChatGPT may be sent the service, sender/);
  assert.equal(m.loosening("ui.pant", "off"), null);
  // Nothing about keys, passwords or accounts is here.
  assert.ok(!all.some((s) => /key|password|token|account/i.test(s.name)));
});

const lastUser = (body) => JSON.stringify(body.messages.filter((x) => x.role === "user").at(-1)?.content ?? "");

test("by talking: a goal and a setting are updated in the background; a plan needs a yes; an automatic run can't change them", { timeout: 60000 }, async () => {
  let goalId = "", stepId = "";
  const model = await fakeModel((body) => {
    const t = lastUser(body);
    const results = body.messages.slice(body.messages.findLastIndex((x) => x.role === "user") + 1).filter((x) => x.role === "tool").length;
    if (/fitter/.test(t)) {
      if (results === 0) return { tool: "my_goals", args: { action: "add", title: "Get fitter", steps: [{ text: "Walk for 30 minutes", time: "07:00" }] } };
      if (results === 1) return { tool: "my_goals", args: { action: "start", id: /id (goal_\w+)/.exec(JSON.stringify(body.messages.at(-1)))[1] } };
    }
    if (/Yes, start/.test(t) && results === 0) return { tool: "my_goals", args: { action: "start", id: goalId } };
    if (/did my walk/.test(t) && results === 0) return { tool: "my_goals", args: { action: "update", id: goalId, did: [stepId] } };
    if (/keep an eye/.test(t) && results === 0) return { tool: "settings_change", args: { action: "set", name: "proactive.heartbeats", value: "on" } };
    if (/PUBLISH/.test(t) && results === 0) return { tool: "morning_brief_publish", args: { summary: "Your day." } };
    if (/ROUTINE-JOB/.test(t) && results === 0) return { tool: "settings_change", args: { action: "set", name: "proactive.heartbeats", value: "off" } };
    if (/ROUTINE-JOB/.test(t) && results === 1) return { tool: "my_goals", args: { action: "update", id: goalId, status: "dropped" } };
    return { text: "Done." };
  });
  let e = await startEngine({ env: { TZ: "UTC" } });
  try {
    await useModel(e, model.url);
    const main = (await e.call("/api/state")).data.bots[0];
    // Even set to ask about everything, a bot keeps goals and settings without a card.
    await e.call(`/api/bots/${main.id}`, "PATCH", { approvalMode: "ask-all" });
    const goals = async () => (await e.call("/api/my-goals")).data.goals;
    const tools = async (name) => (await e.call(`/api/bots/${main.id}/messages`)).data.filter((x) => x.tool?.name === name && x.tool.status !== "running");
    const say = (text) => e.call(`/api/bots/${main.id}/messages`, "POST", { text });

    await say("I want to get fitter this year, can you help me");
    await e.until(async () => (await tools("my_goals")).length === 2, "added, then tried to start");
    let [g] = await goals();
    assert.deepEqual([g.title, g.waiting], ["Get fitter", true]);
    assert.match(JSON.stringify((await tools("my_goals"))[1].tool), /haven't seen this plan yet/, "a plan can't be started in the message that suggests it");
    goalId = g.id;
    stepId = g.steps[0].id;

    await say("Yes, start it please");
    await e.until(async () => !(await goals())[0].waiting, "started after his yes");
    const routine = (await e.call("/api/state")).data.routines?.find((r) => r.title === "Walk for 30 minutes") ?? (await e.call("/api/routines")).data.find((r) => r.title === "Walk for 30 minutes");
    assert.ok(routine);

    await say("I did my walk this morning, felt good");
    await e.until(async () => (await goals())[0].steps[0].thisWeek === 1, "progress recorded");
    assert.match(JSON.stringify(model.seen.at(-1).messages[0]), /The person's goals[\s\S]*Get fitter/, "the bot sees the goals, so it recognises progress");

    const heartbeats = async () => (await e.call("/api/features")).data.features.find((f) => f.name === "proactive.heartbeats").on;
    await say("Could you keep an eye on my email and calendar through the day");
    await e.until(heartbeats, "feature switched on by asking");
    assert.equal((await e.call("/api/cards")).data.length, 0, "no cards");

    // The reminder runs as saved code: no AI request.
    const before = model.seen.length;
    const ran = await e.call(`/api/routines/${routine.id}/run`, "POST", {});
    assert.ok(ran.status < 300, JSON.stringify(ran.data));
    await e.until(async () => (await e.call("/api/alerts")).data.some((a) => /Walk for 30 minutes/.test(a.title)), "reminder shown");
    assert.equal(model.seen.length, before, "no AI was used");

    // A routine (which may be reading an email or a page) can't change settings or goals.
    const r = (await e.call("/api/routines", "POST", { botId: main.id, title: "Read things", prompt: "ROUTINE-JOB", schedule: { kind: "daily", time: "03:00" } })).data;
    await e.call(`/api/routines/${r.id}/run`, "POST", {});
    await e.until(async () => /only change when the person asks/.test(JSON.stringify((await tools("my_goals")).at(-1)?.tool)), "refused");
    assert.equal(await heartbeats(), true);
    assert.equal((await goals()).length, 1);

    // By hand works too, with plain errors.
    assert.equal((await e.call("/api/my-goals", "POST", { title: "Learn Italian", by: "" })).data.goals.length, 2);
    assert.equal((await e.call("/api/my-goals", "POST", { title: "" })).status, 400);

    // The Morning Brief: every day when asked for, otherwise Mondays only, and never when off.
    await e.call(`/api/bots/${main.id}`, "PATCH", { approvalMode: "auto" });
    await say("PUBLISH");
    const id = await e.until(async () => (await e.call("/api/briefings")).data[0]?.id, "brief");
    const shown = async (goals) => (await e.call("/api/brief/settings", "PUT", { prefs: { goals } }), (await e.call(`/api/briefings/${id}`)).data.goals);
    assert.deepEqual(await shown("daily"), [{ title: "Get fitter", detail: "Walk for 30 minutes: 1 of 7 this week" }, { title: "Learn Italian", detail: "No steps yet. Ask me for a plan" }]);
    assert.equal(await shown("off"), undefined);
    assert.equal(Boolean(await shown("monday")), new Date().getUTCDay() === 1);

    // It's all still there after a restart.
    await new Promise((r) => setTimeout(r, 400)); // everything is written 0.15 s after it changes (store.ts)
    await e.kill();
    e = await startEngine({ dir: e.dir, env: { TZ: "UTC" } });
    assert.deepEqual((await goals()).map((x) => [x.title, x.waiting]), [["Get fitter", false], ["Learn Italian", false]]);
  } finally {
    await e.stop();
    model.close();
  }
});
