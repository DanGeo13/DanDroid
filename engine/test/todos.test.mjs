// Tasks (todos.ts): plain-code groups, suggestions that never act alone, Start handing the task to Main, and the
// bot tools. Engine tests use a fake model only.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { load } from "./_load.mjs";
import { fakeModel, startEngine, useModel } from "./_engine.mjs";

process.env.MAUSDROID_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "md-todos-"));
const t = await load("src/todos.ts");

const DAY = 86_400_000;
const NOW = new Date("2026-12-12T09:00:00");
const ago = (days) => new Date(NOW.getTime() - days * DAY);

test("groups: Important stays short, older important tasks move to Can wait, suggestions wait for the person", () => {
  const starred = t.addTodo({ title: "Renew rego", important: true }, ago(1));
  const oldStar = t.addTodo({ title: "Sort the garage", important: true }, ago(10));
  const dueSoon = t.addTodo({ title: "Return library books", due: new Date(NOW.getTime() + 5 * 3600_000).toISOString() }, ago(20));
  const overdue = t.addTodo({ title: "Pay the water bill", due: ago(2).toISOString() }, ago(5));
  const later = t.addTodo({ title: "Clean the gutters" }, ago(2));
  const s = t.suggestTodo({ title: "Book the car service", why: "The service reminder email says it's due", by: "Inbox" }, ago(1));
  assert.equal(t.suggestTodo({ title: "book the car service", why: "again", by: "Inbox" }, NOW), null, "same open suggestion isn't added twice");

  const g = t.groups([{ id: "r1", sender: "Sam", text: "Can you send the form?", reason: "Asks you a question" }], NOW);
  assert.deepEqual(g.important.map((x) => x.title).sort(), [starred.title, dueSoon.title, overdue.title].sort());
  assert.equal(g.important[0].id, overdue.id, "earliest due first");
  assert.equal(g.olderImportant, 1);
  assert.ok(g.canWait.some((x) => x.id === oldStar.id) && g.canWait.some((x) => x.id === later.id));
  assert.deepEqual(g.suggested.map((x) => x.kind), ["task", "reply"]);
  assert.equal(g.suggested[0].why, "The service reminder email says it's due");
  assert.equal(g.suggested[1].title, "Reply to Sam");
  assert.equal(g.needsYou, 4, "3 important + 1 bot suggestion; replies are counted by Reply Desk");

  // Keeping a suggestion ("Later") moves it into the person's own list.
  t.updateTodo(s.id, { accept: true }, NOW);
  assert.ok(t.groups([], NOW).canWait.some((x) => x.id === s.id));
  // Done and undo.
  t.updateTodo(later.id, { done: true }, NOW);
  assert.ok(t.groups([], NOW).doneToday.some((x) => x.id === later.id));
  t.updateTodo(later.id, { done: false }, NOW);
  assert.ok(t.groups([], NOW).canWait.some((x) => x.id === later.id));
});

test("unused suggestions expire after 14 days; bad input is refused plainly", () => {
  const old = t.suggestTodo({ title: "Old idea", why: "noticed long ago", by: "Main" }, ago(20));
  assert.ok(t.expireSuggestions(NOW) >= 1);
  assert.equal(t.getTodo(old.id).status, "dismissed");
  assert.throws(() => t.addTodo({ title: "  " }), /Say what the task is/);
  assert.throws(() => t.addTodo({ title: "x", due: "next blue moon" }), /isn't a date/);
  assert.throws(() => t.suggestTodo({ title: "x", why: "", by: "Main" }), /why it's needed/);
});

test("Start hands the task to Main as the person's message; bots add and suggest with tools", async () => {
  const model = await fakeModel((body) => {
    const users = body.messages.filter((m) => m.role === "user");
    const last = JSON.stringify(users.at(-1));
    const answered = body.messages.at(-1).role === "tool";
    if (last.includes("noticed")) return answered ? { text: "Suggested it." } : { tool: "task_suggest", args: { title: "Pay the council rates", why: "The rates notice says it's due on the 20th" } };
    if (last.includes("add milk")) return answered ? { text: "Added." } : { tool: "task_add", args: { title: "Buy milk" } };
    return { text: "On it." };
  });
  const e = await startEngine();
  try {
    await useModel(e, model.url);
    const added = (await e.call("/api/todos", "POST", { title: "Book a dentist appointment", important: true })).data;
    assert.equal(added.title, "Book a dentist appointment");
    let g = (await e.call("/api/todos")).data;
    const feed = (await e.call("/api/for-you")).data;
    assert.equal(feed.tasks.count, g.needsYou);
    assert.deepEqual(feed.tasks.items[0], { id: added.id, title: added.title });
    assert.ok(feed.tasks.items.length <= 3 && feed.replies.items.length <= 3);
    assert.equal(feed.replies.count, (await e.call("/api/state")).data.pendingReplies);
    assert.ok(Array.isArray(feed.headsUp) && Array.isArray(feed.work) && Array.isArray(feed.briefs));
    assert.equal(g.important[0].id, added.id);
    assert.equal((await e.call("/api/state")).data.tasksNeedYou, 1);

    const r = (await e.call(`/api/todos/${added.id}/start`, "POST")).data;
    assert.ok(r.botId);
    const msgs = await e.until(async () => {
      const m = (await e.call(`/api/bots/${r.botId}/messages`)).data;
      const list = Array.isArray(m) ? m : m.messages ?? [];
      return list.some((x) => x.role === "user" && x.text.includes('"Book a dentist appointment"')) && list.some((x) => x.role === "assistant" && x.text === "On it.") ? list : null;
    }, "Main got the task and answered");
    assert.equal(msgs.find((x) => x.role === "user").source, "you");
    g = (await e.call("/api/todos")).data;
    assert.ok(g.important[0].startedAt, "marked started");
    // The task shows how that work is really going, from its recorded steps.
    g = await e.until(async () => { const v = (await e.call("/api/todos")).data; return v.important[0].work?.state === "ready" ? v : null; }, "the finished work is ready to check");
    // The standing instructions reach the AI, not the chat.
    assert.doesNotMatch(msgs.find((x) => x.role === "user").text, /tick it off/);
    assert.match(JSON.stringify(model.seen), /tick it off/);

    // Said plainly, adding a task is a quick answer: plain code through the same task_add tool, no AI call.
    const calls = model.seen.length;
    await e.call(`/api/bots/${r.botId}/messages`, "POST", { text: "Please add buy milk to my tasks" });
    await e.until(async () => (await e.call("/api/todos")).data.canWait.some((x) => /^buy milk$/i.test(x.title)), "task_add added it");
    const quiet = (await e.call("/api/for-you")).data.tasks, view = (await e.call("/api/todos")).data;
    assert.equal(quiet.count, view.needsYou, "a task that can wait is never counted");
    if (!view.needsYou) assert.ok(quiet.items.some((x) => /^buy milk$/i.test(x.title)), "but it is shown");
    assert.equal(model.seen.length, calls, "no AI was asked");
    // Said loosely, the AI still does it with the tool.
    await e.call(`/api/bots/${r.botId}/messages`, "POST", { text: "could you jot down that I need to add milk somewhere" });
    await e.until(async () => (await e.call("/api/todos")).data.canWait.some((x) => x.title === "Buy milk"), "the AI added it with task_add");
    await e.call(`/api/bots/${r.botId}/messages`, "POST", { text: "I noticed the rates notice" });
    g = await e.until(async () => {
      const v = (await e.call("/api/todos")).data;
      return v.suggested.some((x) => x.title === "Pay the council rates") ? v : null;
    }, "task_suggest suggested it");
    const sug = g.suggested.find((x) => x.title === "Pay the council rates");
    assert.equal(sug.why, "The rates notice says it's due on the 20th");
    assert.ok(sug.by);
    // Suggestions never start by themselves; dismissing removes it.
    await e.call(`/api/todos/${sug.id}`, "POST", { dismiss: true });
    assert.ok(!(await e.call("/api/todos")).data.suggested.some((x) => x.id === sug.id));
    assert.equal((await e.call("/api/todos/nope", "POST", { done: true })).status >= 400, true);
  } finally {
    await e.stop();
    model.close();
  }
});
