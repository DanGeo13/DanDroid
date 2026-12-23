// The work list: tasks for bots, each run as its own turn, stoppable one at a time, protected against double taps,
// showing "Needs you" while a bot waits on the person, and marked "Interrupted" (never re-run by itself) after a restart.
import { test } from "node:test";
import assert from "node:assert/strict";
import { fakeModel, startEngine, useModel } from "./_engine.mjs";

// The new request itself: the last text of the last user message (catch-up notes come before it).
const lastUserText = (body) => {
  const c = body.messages.filter((m) => m.role === "user").at(-1)?.content;
  return typeof c === "string" ? c : String([...(c ?? [])].reverse().find((x) => x.type === "text")?.text ?? "");
};

test("work list: separate tasks, stop one, duplicates, needs-you, restart", { timeout: 120000 }, async () => {
  // The stand-in AI: slow for SLOW tasks, asks a question for ASK tasks, otherwise answers at once.
  const model = await fakeModel((body) => {
    const last = body.messages.at(-1);
    if (last.role === "tool") return { text: "Thanks." };
    const t = lastUserText(body);
    if (/ASK-ME/.test(t)) return { tool: "ask_user", args: { question: "Which day suits you?" } };
    if (/SLOW/.test(t)) return { chunks: ["Working ", "on ", "it ", "slowly ", "now."], chunkDelay: 700 };
    const m = t.match(/TASK-[A-Z]/);
    return { text: m ? `Done with ${m[0]}.` : "Chat answer." };
  });
  let e = await startEngine();
  const dir = e.dir;
  try {
    await useModel(e, model.url);
    const bot = (await e.call("/api/state")).data.bots[0];
    const work = async () => (await e.call("/api/work")).data;
    const task = async (id) => (await work()).tasks.find((t) => t.id === id);
    const give = (request, key) => e.call("/api/work", "POST", { botId: bot.id, request, ...(key ? { key } : {}) });

    // Off by default: nothing can be given.
    assert.equal((await work()).on, false);
    const off = await give("TASK-A");
    assert.equal(off.status, 400);
    assert.match(off.data.error, /work list is off/i);
    await e.call("/api/features", "PUT", { name: "agent.workList", on: true });

    // 1. A slow task, a second task and a chat message behind it: each runs on its own.
    const a = (await give("SLOW TASK-A")).data.task;
    await e.until(async () => (await task(a.id))?.status === "running", "task A running");
    const b = (await give("TASK-B")).data.task;
    await e.call(`/api/bots/${bot.id}/messages`, "POST", { text: "just chatting meanwhile" });
    assert.equal((await task(b.id)).status, "queued");
    // A double tap (same key) doesn't create a second task.
    const k1 = (await give("TASK-K", "same-key")).data;
    const k2 = (await give("TASK-K", "same-key")).data;
    assert.equal(k2.duplicate, true);
    assert.equal(k2.task.id, k1.task.id);

    // 2. Stopping task B (still waiting) leaves A running.
    await e.call(`/api/work/${b.id}/stop`, "POST");
    assert.equal((await task(b.id)).status, "stopped");
    assert.equal((await task(a.id)).status, "running");
    const doneA = await e.until(async () => ((await task(a.id))?.status === "done" ? task(a.id) : null), "task A done", 20000);
    assert.match(doneA.result, /slowly now/);
    await e.until(async () => (await task(k1.task.id))?.status === "done", "task K done", 20000);

    // Each was its own request, in order: A, then the chat message, then K. Nothing saw a request still waiting.
    const reqA = model.seen.find((r) => /SLOW TASK-A/.test(lastUserText(r)));
    assert.doesNotMatch(JSON.stringify(reqA.messages), /TASK-K|TASK-B|just chatting/);
    const reqChat = model.seen.find((r) => /just chatting/.test(lastUserText(r)));
    assert.doesNotMatch(JSON.stringify(reqChat.messages), /TASK-K/, "a task still waiting isn't shown as already said");
    // The stopped task only ever appears marked as cancelled, and never ran.
    for (const r of model.seen) {
      const s = JSON.stringify(r.messages);
      // …or, in the chat request sent while it was still waiting, named as something being done separately.
      if (/TASK-B/.test(s)) assert.match(s, /stopped before it was done|Being worked on separately right now, so don't do these yourself: [^\]]*TASK-B/);
    }
    assert.ok(!JSON.stringify((await e.call(`/api/bots/${bot.id}/messages`)).data).includes("Done with TASK-B"), "task B never ran");
    const bMsg = (await task(b.id)).msgId;
    const chatB = (await e.call(`/api/bots/${bot.id}/messages`)).data.find((m) => m.id === bMsg);
    assert.equal(chatB.status, "stopped", "the cancelled request is marked in the chat");

    // 3. Stopping a task that's running stops only that one; the next task still runs.
    const c = (await give("SLOW TASK-C")).data.task;
    const d = (await give("TASK-D")).data.task;
    await e.until(async () => (await task(c.id))?.status === "running", "task C running");
    await e.call(`/api/work/${c.id}/stop`, "POST");
    await e.until(async () => (await task(c.id))?.status === "stopped", "task C stopped");
    const doneD = await e.until(async () => ((await task(d.id))?.status === "done" ? task(d.id) : null), "task D still done", 20000);
    assert.equal(doneD.result, "Done with TASK-D.");

    // 4. A bot asking a question: the task shows "Needs you" until it's answered or stopped.
    const q = (await give("ASK-ME TASK-Q")).data.task;
    await e.until(async () => (await task(q.id))?.needsYou, "task Q needs you");
    await e.call(`/api/work/${q.id}/stop`, "POST");
    await e.until(async () => (await task(q.id))?.status === "stopped", "task Q stopped");

    // 5. A restart in the middle: the task is marked interrupted, not re-run; "Run again" gives it afresh.
    const r = (await give("SLOW TASK-R")).data.task;
    await e.until(async () => (await task(r.id))?.status === "running", "task R running");
    // Saves reach the disk within about 0.15 s; a hard kill right after a change can lose that last moment.
    await new Promise((res) => setTimeout(res, 500));
    await e.kill();
    e = await startEngine({ dir });
    assert.equal((await task(r.id)).status, "interrupted");
    const before = model.seen.length;
    await new Promise((res) => setTimeout(res, 1500));
    assert.equal(model.seen.length, before, "nothing re-ran by itself");
    const again = (await e.call(`/api/work/${r.id}/again`, "POST")).data.task;
    assert.equal(again.from, r.id);
    await e.until(async () => (await task(again.id))?.status === "done", "run again done", 20000);
    // Tasks stopped part-way (C, Q) or cut off by the restart (R) show up later only as stopped, never as to-do.
    for (const r of model.seen) {
      for (const name of ["TASK-C", "TASK-Q"]) {
        if (lastUserText(r).includes(name) || r.messages.some((m) => m.role === "tool")) continue;
        const s = JSON.stringify(r.messages);
        if (s.includes(name)) assert.match(s, new RegExp(`stopped before it was done[^"]*${name}|${name}[\\s\\S]{0,800}\\[The person stopped this before it was finished`), `${name} is shown as stopped`);
      }
    }
  } catch (err) {
    console.error(e.log().slice(-4000));
    throw err;
  } finally {
    await e.stop();
    model.close();
  }
});
