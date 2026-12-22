// Morning Brief: "Waiting on your OK" and "Things I'm working on for you". Off until turned on, read live from the
// records, today's brief only, and never sent to an AI.
import { test } from "node:test";
import assert from "node:assert/strict";
import { fakeModel, startEngine, useModel } from "./_engine.mjs";

const lastText = (body) => {
  const c = body.messages.filter((m) => m.role === "user").at(-1)?.content;
  return typeof c === "string" ? c : String([...(c ?? [])].reverse().find((x) => x.type === "text")?.text ?? "");
};

test("Morning Brief shows what is waiting on your OK and what is being worked on", { timeout: 120000 }, async () => {
  const idea = { title: "Shorter brief headings", problem: "Headings are long.", change: "Trim them.", area: "other", risk: "low" };
  const suggest = [{ tool: "improve_evidence", args: {} }, { tool: "improve_propose", args: { suggestions: [idea] } }];
  const model = await fakeModel((body) => {
    if (/SUGGEST/.test(lastText(body)) && suggest.length) return suggest.shift();
    if (body.messages.at(-1)?.role === "tool") return { text: "Thanks." };
    const t = lastText(body);
    if (/ASK-ME/.test(t)) return { tool: "ask_user", args: { question: "Which day suits you?" } };
    if (/SLOW/.test(t)) return { chunks: Array(40).fill("working "), chunkDelay: 700 };
    if (/PUBLISH-OLD/.test(t)) return { tool: "morning_brief_publish", args: { date: "2026-01-05", summary: "An old day." } };
    if (/PUBLISH/.test(t)) return { tool: "morning_brief_publish", args: { summary: "Your day.", proposed_events: [{ summary: "Staff meeting", start: "2027-01-05T15:00" }] } };
    return { text: "Done." };
  });
  const e = await startEngine({ env: { TZ: "UTC" } });
  try {
    await useModel(e, model.url);
    const state = async () => (await e.call("/api/state")).data;
    const [bot] = (await state()).bots;
    const helper = (await e.call("/api/bots", "POST", { name: "Helper" })).data;
    const say = (id, text) => e.call(`/api/bots/${id}/messages`, "POST", { text });
    const setting = (on) => e.call("/api/brief/settings", "PUT", { prefs: { progress: on } });
    const give = async (botId, request) => (await e.call("/api/work", "POST", { botId, request })).data.task;
    const task = async (id) => (await e.call("/api/work")).data.tasks.find((t) => t.id === id);
    await e.call("/api/features", "PUT", { name: "agent.workList", on: true });

    await say(bot.id, "PUBLISH");
    const id = await e.until(async () => (await e.call("/api/briefings")).data[0]?.id, "brief published");
    const read = async (which = id) => (await e.call(`/api/briefings/${which}`)).data;

    // Off by default: not in the brief, and not counted in the notification.
    assert.equal((await e.call("/api/brief/settings")).data.prefs.progress, false);
    assert.equal((await read()).progress, undefined);
    const alerts = async () => (await e.call("/api/alerts")).data.filter((a) => a.type === "briefing");
    assert.doesNotMatch((await alerts())[0].body, /waiting on your OK/);

    // On: the proposed event waits for an OK, until it is decided.
    await setting(true);
    let p = (await read()).progress;
    assert.deepEqual(p.waiting.map((x) => x.title), ["1 event to add to your calendar"]);
    assert.deepEqual([p.waitingCount, p.workingCount, p.cards, p.improvements], [1, 0, false, false], "answered in the brief, so no button to For you");
    const brief = await read();
    await e.call(`/api/briefings/${id}/events/${brief.proposedEvents[0].id}`, "POST", { approve: false });
    assert.equal((await read()).progress.waitingCount, 0);

    // One job running, one queued behind it.
    const slow = await give(helper.id, "SLOW tidy the reading list");
    await e.until(async () => (await task(slow.id))?.status === "running", "job running");
    const next = await give(helper.id, "Plan the excursion");
    p = (await read()).progress;
    assert.deepEqual(p.working.map((x) => [x.title, x.detail]), [
      ["SLOW tidy the reading list", "Helper is working on it"], ["Plan the excursion", "Waiting to start, with Helper"]]);
    await e.call(`/api/work/${next.id}/stop`, "POST");
    assert.deepEqual((await read()).progress.working.map((x) => x.title), ["SLOW tidy the reading list"], "a stopped job leaves the list");

    // A job stopped at a question is under "waiting on your OK" only, once; answering it moves it to finished.
    const ask = await give(bot.id, "ASK-ME book the hall");
    const card = await e.until(async () => (await state()).cards.find((c) => c.title === "Which day suits you?"), "question");
    p = (await read()).progress;
    assert.deepEqual(p.waiting.map((x) => [x.title, x.detail]), [["Which day suits you?", `${bot.name} has a question`]]);
    assert.deepEqual([p.cards, p.improvements], [true, false]);
    // An idea from Improver counts too, with its own way in.
    await e.call("/api/improve/settings", "PUT", { autoApplySafe: false });
    const improver = (await state()).bots.find((b) => b.name === "Improver");
    await e.call(`/api/bots/${improver.id}`, "PATCH", { providerId: "standin", model: "fake", approvalMode: "auto" });
    await say(improver.id, "SUGGEST");
    await e.until(async () => {
      await e.call("/api/improve/reveal", "POST", {});
      return (await e.call("/api/improve")).data.shown.length;
    }, "suggestion");
    p = (await read()).progress;
    assert.equal(p.improvements, true);
    assert.ok(p.waiting.some((x) => x.title === "1 improvement to review"));
    assert.ok(!p.working.some((x) => /book the hall/.test(x.title)));
    await e.call(`/api/cards/${card.id}`, "POST", { allow: true, answer: "Friday" });
    await e.until(async () => (await task(ask.id))?.status === "done", "job done");
    p = (await read()).progress;
    assert.deepEqual([p.waitingCount, p.cards], [1, false], "only the improvement is left");
    assert.ok(p.working.some((x) => x.title === "ASK-ME book the hall" && x.detail === `${bot.name} finished this`));

    // Published while on: the notification says how many are waiting. Another day's brief shows neither list.
    await say(bot.id, "PUBLISH");
    await e.until(async () => (await alerts()).length === 2, "second brief");
    assert.ok((await alerts()).some((a) => /2 waiting on your OK\. Tap to open/.test(a.body)));
    await say(bot.id, "PUBLISH-OLD");
    const old = await e.until(async () => (await e.call("/api/briefings")).data.find((b) => b.date === "2026-01-05")?.id, "old brief");
    assert.equal((await read(old)).progress, undefined);

    // Reading the lists asked no AI, and turning it off hides them at once.
    const asked = model.seen.length;
    for (let i = 0; i < 3; i++) await read();
    assert.equal(model.seen.length, asked);
    await setting(false);
    assert.equal((await read()).progress, undefined);
  } finally {
    await e.stop();
    model.close();
  }
});
