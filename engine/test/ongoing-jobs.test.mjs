// Ongoing jobs: steps, "check again later", surviving restarts, limits, and Stop for jobs and routine runs.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fakeModel, startEngine, useModel } from "./_engine.mjs";

const lastText = (body) => {
  const c = body.messages.filter((m) => m.role === "user").at(-1)?.content;
  return typeof c === "string" ? c : String([...(c ?? [])].reverse().find((x) => x.type === "text")?.text ?? "");
};
const toolNames = (body) => (body.tools ?? []).map((t) => t.function?.name ?? t.name);

/** Moves every waiting job's next check into the past, as if the time had come while the app was closed. */
function makeDue(dir) {
  const find = (d) => fs.readdirSync(d, { withFileTypes: true }).flatMap((f) => (f.isDirectory() ? find(path.join(d, f.name)) : f.name === "work-tasks.json" ? [path.join(d, f.name)] : []));
  const [file] = find(dir);
  const all = JSON.parse(fs.readFileSync(file, "utf8"));
  for (const t of all) if (t.status === "waiting") t.nextCheckAt = new Date(Date.now() - 3600_000).toISOString();
  fs.writeFileSync(file, JSON.stringify(all));
}

const steps = (done) => ["Order the books", "Wait for the parcel", "Tell Dan"].map((text, i) => ({ text, done: i < done }));

test("ongoing jobs: steps, checking again after a restart, finishing, and Stop", { timeout: 120000 }, async () => {
  let arrived = false;
  const model = await fakeModel((body) => {
    const t = lastText(body);
    const tool = body.messages.at(-1)?.role === "tool";
    if (/SLOW-CHECK/.test(t) && /Checking on this job/.test(t)) return { chunks: Array(40).fill("still looking "), chunkDelay: 700 };
    if (/PARCEL|SLOW-CHECK/.test(t)) {
      if (tool) return { text: /Checking on this job/.test(t) && arrived ? "The parcel arrived." : "Still waiting." };
      if (/Checking on this job/.test(t) && arrived) return { tool: "job_progress", args: { steps: steps(3), note: "It arrived." } };
      return { tool: "job_progress", args: { steps: steps(1), note: "Ordered. Waiting for the parcel.", check_again_in_minutes: 60 } };
    }
    if (/TOO-SOON/.test(t) && !tool) return { tool: "job_progress", args: { check_again_in_minutes: 1 } };
    if (/SLOW/.test(t)) return { chunks: Array(40).fill("working "), chunkDelay: 700 };
    return { text: "Done." };
  });
  let e = await startEngine();
  const dir = e.dir;
  try {
    await useModel(e, model.url);
    const bot = (await e.call("/api/state")).data.bots[0];
    const work = async () => (await e.call("/api/work")).data;
    const task = async (id) => (await work()).tasks.find((t) => t.id === id);
    const row = async (id) => (await work()).ongoing.find((o) => o.id === id);
    const give = async (request) => (await e.call("/api/work", "POST", { botId: bot.id, request })).data.task;
    const stop = (id) => e.call(`/api/ongoing/${id}/stop`, "POST");
    const waiting = (id) => e.until(async () => (await task(id))?.status === "waiting", "job waiting", 20000);

    // The tool isn't there while the work list is off.
    await e.call(`/api/bots/${bot.id}/messages`, "POST", { text: "hello" });
    await e.until(async () => model.seen.length > 0, "a chat request");
    assert.ok(!toolNames(model.seen.at(-1)).includes("job_progress"));
    await e.call("/api/features", "PUT", { name: "agent.workList", on: true });

    // The bot lists its steps and asks to check again: the job waits, and nothing runs meanwhile.
    const job = await give("PARCEL order the books");
    await waiting(job.id);
    let o = await row(job.id);
    assert.deepEqual([o.status, o.steps.filter((x) => x.done).length, o.steps.length, o.checks], ["waiting", 1, 3, 1]);
    assert.equal(o.note, "Ordered. Waiting for the parcel.");
    const mins = (Date.parse(o.nextCheckAt) - Date.now()) / 60_000;
    assert.ok(mins > 58 && mins <= 60, `next check in ${mins} minutes`);
    assert.ok((await e.call("/api/for-you")).data.work.some((x) => x.id === job.id && x.nextCheckAt));
    // Too soon is refused, so the job simply ends.
    const soon = await give("TOO-SOON");
    await e.until(async () => (await task(soon.id))?.status === "done", "too-soon job ended", 20000);
    assert.match(JSON.stringify(model.seen.at(-1).messages), /15 minutes to 14 days/);

    // A restart in between: still waiting, and not run before its time.
    await new Promise((r) => setTimeout(r, 400));
    await e.kill();
    let asked = model.seen.length;
    e = await startEngine({ dir });
    await new Promise((r) => setTimeout(r, 6500));
    assert.equal((await task(job.id)).status, "waiting");
    assert.equal(model.seen.length, asked, "nothing ran before its time");

    // The time passes while the app is closed: it checks once it's back, still nothing, and waits again.
    await e.kill();
    makeDue(dir);
    e = await startEngine({ dir });
    await e.until(async () => (await task(job.id))?.checks === 2 && (await task(job.id)).status === "waiting", "second check", 20000);
    const again = model.seen.find((r) => /Checking on this job again/.test(lastText(r)));
    assert.match(lastText(again), /\[x\] Order the books[\s\S]*\[ \] Wait for the parcel[\s\S]*Ordered\. Waiting for the parcel/);

    // A check cut off by a restart is tried again, with a warning; the third time it has news and finishes.
    const cut = await give("SLOW-CHECK watch the price");
    await waiting(cut.id);
    arrived = true;
    await new Promise((r) => setTimeout(r, 400));
    await e.kill();
    makeDue(dir);
    e = await startEngine({ dir });
    await e.until(async () => (await task(job.id))?.status === "done", "job finished", 25000);
    const doneJob = await task(job.id);
    assert.equal(doneJob.result, "The parcel arrived.");
    assert.equal(doneJob.nextCheckAt, undefined);
    assert.ok(!(await row(job.id)), "a finished job leaves the list");
    const alerts = (await e.call("/api/alerts")).data.filter((a) => a.type === "job-result");
    assert.deepEqual(alerts.map((a) => [a.title, a.link]), [["Job finished: PARCEL order the books", "jobs:"]]);
    assert.ok((await e.call("/api/for-you")).data.headsUp.some((h) => /^Job finished/.test(h.title)));

    await e.until(async () => (await task(cut.id))?.status === "running", "slow check running", 25000);
    await new Promise((r) => setTimeout(r, 500));
    await e.kill();
    e = await startEngine({ dir });
    o = await row(cut.id);
    assert.equal(o.status, "waiting");
    assert.match(o.held, /restarted during the last check/);

    // Stop: a waiting job never checks again.
    await stop(cut.id);
    assert.equal((await task(cut.id)).status, "stopped");
    assert.match((await task(cut.id)).result, /won't check again/);
    await e.kill();
    makeDue(dir);
    asked = model.seen.length;
    e = await startEngine({ dir });
    await new Promise((r) => setTimeout(r, 6500));
    assert.equal(model.seen.length, asked, "a stopped job doesn't start again");

    // Stop on a routine run: only that run, and it isn't retried or reported as a failure.
    const rt = (await e.call("/api/routines", "POST", { botId: bot.id, title: "Tidy up", prompt: "SLOW tidy", schedule: { kind: "daily", time: "03:00" } })).data;
    const run = (await e.call(`/api/routines/${rt.id}/run`, "POST")).data;
    await e.until(async () => (await row(run.id))?.status === "running", "routine running");
    assert.equal((await row(run.id)).title, "Tidy up");
    assert.equal((await stop(run.id)).status, 200);
    assert.ok(!(await row(run.id)));
    await e.until(async () => !(await e.call("/api/state")).data.busy?.includes?.(bot.id), "bot free");
    const saved = (await e.call(`/api/routines/${rt.id}/runs`)).data?.find?.((r) => r.id === run.id);
    if (saved) assert.deepEqual([saved.status, saved.error, saved.retryAt], ["skipped", "Stopped by you.", undefined]);
    assert.equal((await e.call("/api/alerts")).data.filter((a) => a.type === "routine-result").length, 0);
    assert.equal((await stop("nope")).status, 400);
  } catch (err) {
    console.error(e.log().slice(-3000));
    throw err;
  } finally {
    await e.stop();
    model.close();
  }
});

test("ongoing jobs: a check follows the rules for automatic work", { timeout: 60000 }, async () => {
  const model = await fakeModel((body) => body.messages.at(-1)?.role === "tool" ? { text: "Waiting." }
    : /PARCEL/.test(lastText(body)) ? { tool: "job_progress", args: { note: "Waiting.", check_again_in_minutes: 60 } } : { text: "Done." });
  let e = await startEngine();
  const dir = e.dir;
  try {
    await useModel(e, model.url);
    const bot = (await e.call("/api/state")).data.bots[0];
    for (const name of ["agent.workList", "proactive.codo"]) await e.call("/api/features", "PUT", { name, on: true });
    const consent = (v) => e.call("/api/automations/policy", "PUT", { consent: { "routine-run": v } });
    const row = async () => (await e.call("/api/work")).data.ongoing[0];
    await consent("ask");
    await e.call("/api/work", "POST", { botId: bot.id, request: "PARCEL one" });
    await e.until(async () => (await row())?.status === "waiting", "waiting");
    await new Promise((r) => setTimeout(r, 400));
    await e.kill();
    makeDue(dir);
    const asked = model.seen.length;
    e = await startEngine({ dir });
    // "Ask first": a card, no AI until you say yes. Saying no stops the job.
    const card = await e.until(async () => (await e.call("/api/state")).data.cards.find((c) => /Check on "PARCEL one" now/.test(c.title)), "card", 20000);
    assert.equal(model.seen.length, asked);
    await e.call(`/api/cards/${card.id}`, "POST", { allow: false });
    await e.until(async () => !(await row()), "stopped");
    assert.equal(model.seen.length, asked);

    // "Never": put off with the reason shown, not run.
    await consent("never");
    await e.call("/api/work", "POST", { botId: bot.id, request: "PARCEL two" });
    await e.until(async () => (await row())?.status === "waiting", "waiting again");
    await new Promise((r) => setTimeout(r, 400));
    await e.kill();
    makeDue(dir);
    const before = model.seen.length;
    e = await startEngine({ dir });
    const held = await e.until(async () => (await row())?.held, "held", 20000);
    assert.match(held, /never happen automatically/);
    assert.ok(Date.parse((await row()).nextCheckAt) > Date.now());
    assert.equal(model.seen.length, before);
  } finally {
    await e.stop();
    model.close();
  }
});
