// Handoffs: a bot gives another bot a task (work_assign). It runs in the other bot's chat with that bot's own tools,
// shows on the Jobs screen as "from" the first bot, and the result comes back as a note (no new turn). Never to
// itself, and at most two handoffs deep.
import { test } from "node:test";
import assert from "node:assert/strict";
import { fakeModel, startEngine, useModel } from "./_engine.mjs";

const lastUserText = (body) => {
  const c = body.messages.filter((m) => m.role === "user").at(-1)?.content;
  return typeof c === "string" ? c : String([...(c ?? [])].reverse().find((x) => x.type === "text")?.text ?? "");
};
const toolNames = (body) => (body.tools ?? []).map((t) => t.function?.name ?? t.name);

test("handoffs: another bot does the task, the result comes back, loops are limited", { timeout: 120000 }, async () => {
  let main = "";
  const model = await fakeModel((body) => {
    const last = body.messages.at(-1);
    if (last.role === "tool") return { text: "Okay." };
    const t = lastUserText(body);
    if (!toolNames(body).includes("work_assign")) return { text: "No handoff tool." };
    if (/HAND-ONE/.test(t)) return { tool: "work_assign", args: { bot: "Helper", request: "HELPER-JOB: look up the number" } };
    if (/HAND-SELF/.test(t)) return { tool: "work_assign", args: { bot: main, request: "do it yourself" } };
    if (/START-CHAIN/.test(t)) return { tool: "work_assign", args: { bot: "Helper", request: "CHAIN-1 pass it on" } };
    if (/CHAIN-1/.test(t)) return { tool: "work_assign", args: { bot: "Third", request: "CHAIN-2 pass it on again" } };
    if (/CHAIN-2/.test(t)) return { tool: "work_assign", args: { bot: main, request: "CHAIN-3 one too many" } };
    if (/HELPER-JOB/.test(t)) return { text: "Found it: 42." };
    return { text: "Chat answer." };
  });
  const e = await startEngine();
  try {
    await useModel(e, model.url);
    const bot = (await e.call("/api/state")).data.bots[0];
    main = bot.name;
    const helper = (await e.call("/api/bots", "POST", { name: "Helper" })).data;
    const third = (await e.call("/api/bots", "POST", { name: "Third" })).data;
    const messages = async (id) => (await e.call(`/api/bots/${id}/messages`)).data;
    const idle = (id) => e.until(async () => !(await e.call("/api/state")).data.bots.find((b) => b.id === id)?.busy && (await messages(id)).at(-1)?.status !== "streaming", "bot idle", 20000);
    const say = async (text) => {
      await e.call(`/api/bots/${bot.id}/messages`, "POST", { text });
      await e.until(async () => (await messages(bot.id)).some((m) => m.role === "assistant" && m.status === "done" && m.at && m.text) && (await messages(bot.id)).at(-1)?.role !== "user", "a reply", 20000);
      await idle(bot.id);
    };
    const work = async () => (await e.call("/api/work")).data.tasks;

    // Off with the work list: no handoff tool.
    await say("HAND-ONE please");
    assert.equal((await messages(bot.id)).at(-1).text, "No handoff tool.");
    await e.call("/api/features", "PUT", { name: "agent.workList", on: true });

    // 1. Handed to Helper: done in Helper's chat, shown as from the first bot, result back as a note.
    await say("HAND-ONE please");
    const t1 = await e.until(async () => (await work()).find((t) => t.request.startsWith("HELPER-JOB") && t.status === "done"), "helper task done", 20000);
    assert.equal(t1.bot, "Helper");
    assert.equal(t1.by, main);
    assert.equal(t1.depth, 1);
    assert.equal(t1.result, "Found it: 42.");
    const helperReq = model.seen.find((r) => /HELPER-JOB/.test(lastUserText(r)));
    assert.match(lastUserText(helperReq), new RegExp(`handed to you by ${main}`));
    assert.match(lastUserText(helperReq), /still need the person's approval/);
    const note = await e.until(async () => (await messages(bot.id)).find((m) => m.role === "note" && /Helper finished/.test(m.text)), "result note");
    assert.match(note.text, /Found it: 42\./);
    // The note doesn't start a turn by itself.
    const seenBefore = model.seen.length;
    await new Promise((r) => setTimeout(r, 1500));
    assert.equal(model.seen.length, seenBefore, "no new turn for the note");
    assert.equal((await messages(bot.id)).at(-1).id, note.id);
    // The first bot's next turn sees the result.
    await say("what did Helper find?");
    assert.match(JSON.stringify(model.seen.at(-1).messages), /Found it: 42/);

    // 2. Never to itself.
    await say("HAND-SELF please");
    const self = (await messages(bot.id)).filter((m) => m.role === "tool" && m.tool?.name === "work_assign").at(-1);
    assert.equal(self.tool.isError, true);
    assert.match(self.tool.result, /different bot/);

    // 3. At most two handoffs deep: main → Helper → Third → (main refused).
    await say("START-CHAIN please");
    const c2 = await e.until(async () => (await work()).find((t) => t.request.startsWith("CHAIN-2") && t.status === "done"), "chain step 2 done", 30000);
    assert.equal(c2.bot, "Third");
    assert.equal(c2.by, "Helper");
    assert.equal(c2.depth, 2);
    await idle(third.id);
    const refused = (await messages(third.id)).filter((m) => m.role === "tool" && m.tool?.name === "work_assign").at(-1);
    assert.equal(refused.tool.isError, true);
    assert.match(refused.tool.result, /handed on twice/);
    assert.ok(!(await work()).some((t) => t.request.startsWith("CHAIN-3")), "no third handoff");

    // Helper, which handed on step 2, gets that result back as a note too.
    await idle(helper.id);
    assert.ok((await messages(helper.id)).some((m) => m.role === "note" && /Third finished/.test(m.text)));
  } catch (err) {
    console.error(e.log().slice(-4000));
    throw err;
  } finally {
    await e.stop();
    model.close();
  }
});
