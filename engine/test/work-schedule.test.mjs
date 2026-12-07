// Repeating tasks from the work list: set up as ordinary routines (every day / weekday / week at a time), listed on
// Jobs with the other routines, and run through the routine engine like any routine.
import { test } from "node:test";
import assert from "node:assert/strict";
import { fakeModel, startEngine, useModel } from "./_engine.mjs";

test("work list: a task that repeats is a routine", { timeout: 60000 }, async () => {
  const model = await fakeModel(() => ({ text: "Here are three plans." }));
  const e = await startEngine();
  try {
    await useModel(e, model.url);
    const bot = (await e.call("/api/state")).data.bots[0];
    const sched = (body) => e.call("/api/work/schedule", "POST", { botId: bot.id, request: "Compare three phone plans", ...body });

    // Off with the work list.
    const off = await sched({ repeat: { every: "day", time: "08:00" } });
    assert.equal(off.status, 400);
    assert.match(off.data.error, /work list is off/i);
    await e.call("/api/features", "PUT", { name: "agent.workList", on: true });

    // Wrong or missing details are refused with a plain reason.
    assert.match((await sched({ repeat: { every: "day", time: "25:00" } })).data.error, /Choose a time/);
    assert.match((await sched({ repeat: { every: "week", time: "08:00" } })).data.error, /day of the week/);
    assert.match((await sched({ repeat: { every: "hour", time: "08:00" } })).data.error, /how often/);
    assert.match((await e.call("/api/work/schedule", "POST", { botId: bot.id, request: " ", repeat: { every: "day", time: "08:00" } })).data.error, /what the bot should do/);

    // Every weekday at 07:30 and every Sunday at 18:00: ordinary routines.
    const wk = await sched({ repeat: { every: "weekday", time: "07:30" } });
    assert.equal(wk.status, 200);
    assert.deepEqual(wk.data.schedule, { kind: "weekly", time: "07:30", days: [1, 2, 3, 4, 5] });
    assert.equal(wk.data.enabled, true);
    assert.equal(wk.data.botId, bot.id);
    assert.equal(wk.data.prompt, "Compare three phone plans");
    const sun = await sched({ repeat: { every: "week", time: "18:00", day: 0 } });
    assert.deepEqual(sun.data.schedule.days, [0]);
    const daily = await sched({ repeat: { every: "day", time: "09:15" } });
    assert.deepEqual(daily.data.schedule, { kind: "daily", time: "09:15" });

    const routines = (await e.call("/api/routines")).data;
    assert.ok(routines.some((r) => r.id === wk.data.id && r.nextRunAt), "it has a next run");
    // On the Jobs screen with the other routines.
    const jobs = (await e.call("/api/jobs")).data.jobs;
    assert.ok(jobs.some((j) => JSON.stringify(j).includes(wk.data.id)), "listed on Jobs");

    // It runs through the routine engine like any routine.
    const run = (await e.call(`/api/routines/${wk.data.id}/run`, "POST")).data;
    await e.until(async () => {
      const r = (await e.call("/api/routines")).data.find((x) => x.id === wk.data.id);
      return r?.lastResult?.status === "succeeded" ? r : null;
    }, "routine run succeeded", 20000);
    assert.ok(run.id);
    assert.ok(model.seen.some((r) => JSON.stringify(r.messages).includes("Compare three phone plans")));
  } catch (err) {
    console.error(e.log().slice(-3000));
    throw err;
  } finally {
    await e.stop();
    model.close();
  }
});
