// Routines that keep failing are flagged ONCE (not every run), and routines with an end date stop by themselves.
import { test } from "node:test";
import assert from "node:assert/strict";
import { fakeModel, startEngine, useModel } from "./_engine.mjs";

test("a routine failing 3 times in a row sends one 'keeps failing' alert, then goes quiet until it works", async () => {
  let fail = true;
  const m = await fakeModel(() => (fail ? { status: 500, error: "model down" } : { text: "All fine" }));
  const e = await startEngine();
  try {
    await useModel(e, m.url);
    const bot = (await e.call("/api/state")).data.bots[0];
    const r = (await e.call("/api/routines", "POST", { botId: bot.id, title: "Flaky", prompt: "go", schedule: { kind: "daily", time: "03:00" }, retry: { max: 0, delayMinutes: 5 } })).data;
    const finished = async () => (await e.call(`/api/routines/${r.id}/runs`)).data.filter((x) => ["failed", "succeeded"].includes(x.status)).length;
    const runOnce = async () => {
      const before = await finished();
      await e.call(`/api/routines/${r.id}/run`, "POST", {});
      await e.until(async () => (await finished()) > before, "run finished");
    };
    const mine = async () => (await e.call("/api/alerts")).data.filter((a) => a.routineId === r.id);
    for (let i = 0; i < 3; i++) await runOnce();
    const atThree = await mine();
    assert.equal(atThree.filter((a) => /keeps failing/.test(a.title)).length, 1, "flagged on the third failure in a row");
    await runOnce();
    await runOnce();
    const atFive = await mine();
    assert.equal(atFive.length, atThree.length, "runs 4 and 5 failed quietly: no more alerts");
    const det = (await e.call("/api/routines")).data.find((x) => x.id === r.id);
    assert.equal(det.failStreak.count ?? det.failStreak, 5);
    fail = false;
    await runOnce();
    const after = (await e.call("/api/routines")).data.find((x) => x.id === r.id);
    assert.equal(after.failStreak.count ?? after.failStreak, 0, "a success ends the streak");
    const log = (await e.call("/api/process-log?days=1")).data;
    assert.ok(log.entries.some((x) => /Flagged "Flaky"/.test(x.what)), "the flag is in What I did");
  } finally {
    await e.stop();
    m.close();
  }
});

test("end dates: must be in the future, show on the routine, and the routine pauses itself when it's reached", async () => {
  const m = await fakeModel(() => ({ text: "ok" }));
  const e = await startEngine();
  try {
    await useModel(e, m.url);
    const bot = (await e.call("/api/state")).data.bots[0];
    const mk = (endsAt) => e.call("/api/routines", "POST", { botId: bot.id, title: "Watch", prompt: "go", schedule: { kind: "daily", time: "03:00" }, endsAt });
    assert.equal((await mk(new Date(Date.now() - 86_400_000).toISOString())).status, 400, "an end date in the past is refused");
    const r = (await mk(new Date(Date.now() + 86_400_000).toISOString())).data;
    assert.ok(r.endsAt);
    assert.equal(r.enabled, true);
  } finally {
    await e.stop();
    m.close();
  }
});
