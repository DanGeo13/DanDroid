// Several requests at once in one chat (side-work.ts), and telling the person about them (request-updates.ts,
// spoken-updates.ts). A stand-in AI and a stand-in phone; the real engine in between.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fakeModel, startEngine, useModel, wait } from "./_engine.mjs";
import { load } from "./_load.mjs";

const textOf = (c) => (typeof c === "string" ? c : (c ?? []).map((x) => x.text ?? "").join("\n"));
const lastUser = (body) => textOf(body.messages.filter((m) => m.role === "user").at(-1)?.content);
/** Which stand-in request this call is for: the last ASK-word in the newest user message. */
const askOf = (body) => (lastUser(body).match(/ASK-[A-Z]+/g) ?? []).at(-1);
const all = (body) => body.messages.map((m) => textOf(m.content)).join("\n");

async function setup(handler, { env = {}, dir } = {}) {
  const model = await fakeModel(handler);
  const e = await startEngine({ env, dir });
  await useModel(e, model.url);
  const bot = (await e.call("/api/state")).data.bots[0];
  const say = async (text) => (await e.call(`/api/bots/${bot.id}/messages`, "POST", { text })).data;
  const chat = async () => (await e.call(`/api/bots/${bot.id}/messages`)).data;
  const reply = (re, ms = 20000) => e.until(async () => (await chat()).find((m) => m.role === "assistant" && m.status !== "streaming" && re.test(m.text)), `reply ${re}`, ms);
  const msg = async (id) => (await chat()).find((m) => m.id === id);
  const busy = async () => (await e.call("/api/state")).data.bots.find((b) => b.id === bot.id).busy;
  const end = async () => (await e.stop().catch(() => {}), model.close());
  return { e, model, bot, say, chat, reply, msg, busy, end };
}

test("a new request starts straight away; each answer says what it's for; nothing is mixed up or done twice", { timeout: 60000 }, async () => {
  let release;
  const slow = new Promise((r) => (release = r));
  const t = await setup(async (body) => {
    const ask = askOf(body);
    if (ask === "ASK-SLOW") await slow;
    return { text: `Answer for ${ask}` };
  });
  try {
    await t.say("ASK-FIRST what is in the fridge");
    await t.reply(/ASK-FIRST/);
    {
      const a = await t.say("ASK-SLOW compare every mini PC under 400 dollars");
      await t.e.until(() => t.model.seen.some((b) => askOf(b) === "ASK-SLOW"), "slow request sent");
      const b = await t.say("ASK-QUICK write a birthday message for Sam");
      const answer = await t.reply(/Answer for ASK-QUICK/);
      assert.ok(!(await t.chat()).some((m) => /Answer for ASK-SLOW/.test(m.text)), "the first is still going");
      assert.equal(await t.busy(), true);
      assert.equal(answer.replyTo, undefined, "right under its own request: no label needed");
      assert.equal((await t.msg(b.id)).run, undefined, "no longer shown as working");

      const sent = t.model.seen.find((x) => askOf(x) === "ASK-QUICK");
      assert.match(all(sent), /ASK-FIRST/, "it knows the chat so far");
      assert.match(all(sent), /Being worked on separately right now, so don't do these yourself: "ASK-SLOW/);
      assert.equal((all(sent).match(/ASK-SLOW/g) ?? []).length, 1, "the running request is only named, never given as something to do");

      release();
      const late = await t.reply(/Answer for ASK-SLOW/);
      await t.e.until(async () => !(await t.busy()), "all done");
      const order = (await t.chat()).filter((m) => m.role === "user" || m.text).map((m) => m.id);
      assert.equal(order[order.indexOf(late.id) - 1], a.id, "right under its own request");
    }
    // The next turn knows both exchanges, once each.
    await t.say("ASK-NEXT anything else today");
    await t.reply(/ASK-NEXT/);
    const next = all(t.model.seen.at(-1));
    assert.equal((next.match(/ASK-QUICK write a birthday/g) ?? []).length, 1);
    assert.equal((next.match(/Answer for ASK-QUICK/g) ?? []).length, 1);
    assert.equal((next.match(/Answer for ASK-SLOW/g) ?? []).length, 1);
    // Only the real bots exist, and each request ran once.
    assert.ok((await t.e.call("/api/state")).data.bots.every((b) => !/-side-/.test(b.id)));
    assert.equal(t.model.seen.filter((b) => askOf(b) === "ASK-QUICK").length, 1);
    // Every request has its own live activity, with the message it belongs to.
    const tasks = (await t.e.call(`/api/live-activity?botId=${t.bot.id}`)).data;
    const quick = tasks.find((x) => /ASK-QUICK/.test(x.title));
    assert.equal(quick.status, "completed");
    assert.ok((await t.chat()).some((m) => m.id === quick.replyId && /ASK-QUICK/.test(m.text)), "opens from the answer people see");
  } finally {
    release();
    await t.end();
  }
});

test("a request still being worked on isn't picked up by the next one", { timeout: 60000 }, async () => {
  let release;
  const slow = new Promise((r) => (release = r));
  let first;
  const one = new Promise((r) => (first = r));
  const t = await setup(async (body) => {
    const ask = askOf(body);
    if (ask === "ASK-ONE") await one;
    if (ask === "ASK-SIDE") await slow;
    return { text: `Answer for ${ask}` };
  });
  try {
    await t.say("ASK-ONE find a plumber near Penrith");
    await t.e.until(() => t.model.seen.length === 1, "first");
    const side = await t.say("ASK-SIDE plan the Year 6 excursion");
    await t.e.until(() => t.model.seen.length === 2, "second");
    first();
    await t.reply(/ASK-ONE/);
    // The bot itself is free again: this runs as its own turn while the other is still going.
    await t.say("ASK-THREE list the public holidays");
    await t.reply(/ASK-THREE/);
    const third = t.model.seen.find((b) => askOf(b) === "ASK-THREE");
    assert.doesNotMatch(all(third), /ASK-SIDE/);
    assert.equal((await t.msg(side.id)).run, "working");
    release();
    await t.reply(/ASK-SIDE/);
    await t.e.until(async () => !(await t.busy()), "done");
    await t.say("ASK-FOUR what did we talk about");
    await t.reply(/ASK-FOUR/);
    assert.equal((all(t.model.seen.at(-1)).match(/ASK-SIDE plan/g) ?? []).length >= 1, true, "and once it's answered, the bot knows about it");
  } finally {
    first();
    release();
    await t.end();
  }
});

test("a correction waits for the request it changes; Stop stops just one; the fifth waits for a place", { timeout: 60000 }, async () => {
  const gates = {};
  const gate = (k) => (gates[k] ??= (() => { let open; const p = new Promise((r) => (open = r)); return { p, open }; })());
  const t = await setup(async (body) => {
    const ask = askOf(body);
    if (/^ASK-G/.test(ask ?? "")) await gate(ask).p;
    if (/make it Saturday/.test(lastUser(body))) return { text: "Changed to Saturday" };
    return { text: `Answer for ${ask}` };
  });
  try {
    const sent = {};
    for (const k of ["GA", "GB", "GC", "GD", "GE"]) {
      sent[k] = await t.say(`ASK-${k} research topic number ${k} for me please`);
      await wait(120);
    }
    await t.e.until(() => t.model.seen.length === 4, "four at once");
    await wait(300);
    assert.equal(t.model.seen.length, 4, "the fifth hasn't started");
    assert.equal((await t.msg(sent.GE.id)).run, "waiting");

    // Stop one: the others carry on and the fifth takes its place.
    assert.equal((await t.e.call(`/api/bots/${t.bot.id}/messages/${sent.GC.id}/stop`, "POST")).data.stopped, true);
    await t.e.until(() => t.model.seen.some((b) => askOf(b) === "ASK-GE"), "the fifth started");
    assert.equal((await t.msg(sent.GC.id)).run, "stopped");
    assert.equal((await t.msg(sent.GB.id)).run, "working");

    // "Actually…" belongs to the latest one, and runs after it with its context.
    const fix = await t.say("actually, make it Saturday");
    await wait(200);
    assert.equal((await t.msg(fix.id)).run, "waiting");
    assert.ok(!t.model.seen.some((b) => /make it Saturday/.test(lastUser(b))));
    gate("ASK-GE").open();
    await t.reply(/Changed to Saturday/);
    const fixed = t.model.seen.find((b) => /make it Saturday/.test(lastUser(b)));
    assert.match(all(fixed), /Answer for ASK-GE/, "same conversation as the request it changes");
    assert.equal((await t.msg(fix.id)).run, undefined);

    // Stop everything.
    await t.e.call(`/api/bots/${t.bot.id}/stop`, "POST");
    await t.e.until(async () => !(await t.busy()), "all stopped");
    assert.equal((await t.msg(sent.GB.id)).run, "stopped");
    assert.ok(!(await t.chat()).some((m) => /Answer for ASK-(GA|GB|GC|GD)/.test(m.text)));
  } finally {
    for (const g of Object.values(gates)) g.open();
    await t.end();
  }
});

test("approvals from a second request: the card is the bot's, and what it makes belongs to the bot", { timeout: 60000 }, async () => {
  let release;
  const slow = new Promise((r) => (release = r));
  const t = await setup(async (body) => {
    const ask = askOf(body);
    if (ask === "ASK-LONG") await slow;
    const done = body.messages.at(-1)?.role === "tool";
    if (ask === "ASK-ROUTINE" && !done) return { tool: "routine_create", args: { title: "Water the plants", prompt: "Remind me to water the plants", schedule: { type: "daily", time: "07:10" }, cron: "10 7 * * *", system: "schedule" } };
    if (ask === "ASK-QUESTION" && !done) return { tool: "ask_user", args: { question: "Red or blue?", options: ["Red", "Blue"] } };
    return { text: `Answer for ${ask}: ${done ? textOf(body.messages.at(-1).content).slice(0, 200) : ""}` };
  });
  try {
    await t.say("ASK-LONG read all my unread newsletters");
    await t.e.until(() => t.model.seen.length === 1, "long one running");
    const q = await t.say("ASK-QUESTION choose a colour for the poster");
    const card = await t.e.until(async () => (await t.e.call("/api/cards")).data[0], "question card");
    assert.equal(card.botId, t.bot.id);
    assert.match(card.about, /^ASK-QUESTION choose/, "says which request it's about");
    const tasks = (await t.e.call(`/api/live-activity?botId=${t.bot.id}`)).data;
    assert.ok(tasks.find((x) => x.requestId === q.id).steps.some((s) => s.status === "input"), "its own activity says it waits for you");
    assert.ok(!tasks.find((x) => /ASK-LONG/.test(x.title)).steps.some((s) => s.status === "input"), "not the other request's");
    await t.e.call(`/api/cards/${card.id}`, "POST", { allow: true, answer: "Blue" });
    await t.reply(/ASK-QUESTION: .*Blue/);

    await t.say("ASK-ROUTINE set up the plant reminder");
    const ok = await t.e.until(async () => (await t.e.call("/api/cards")).data[0] ?? ((await t.chat()).some((m) => /ASK-ROUTINE:/.test(m.text)) && "none"), "routine");
    if (ok !== "none") await t.e.call(`/api/cards/${ok.id}`, "POST", { allow: true });
    await t.reply(/ASK-ROUTINE:/);
    const made = (await t.e.call("/api/routines")).data.find((r) => /Water the plants/.test(r.title));
    assert.ok(made, `routine made: ${(await t.chat()).at(-1).text}`);
    assert.equal(made.botId, t.bot.id);
  } finally {
    release();
    await t.end();
  }
});

test("switched off, or after a restart: one at a time as before, and unfinished requests say so", { timeout: 60000 }, async () => {
  let release;
  const slow = new Promise((r) => (release = r));
  const t = await setup(async (body) => (/ASK-S/.test(askOf(body)) && (await slow), { text: `Answer for ${askOf(body)}` }));
  let again;
  try {
    await t.say("ASK-SA look into solar panels for me");
    await t.e.until(() => t.model.seen.length === 1, "one");
    const b = await t.say("ASK-SB look into heat pumps for me");
    await t.e.until(async () => (await t.msg(b.id)).run === "working", "two");
    await wait(1200); // saved to disk
    await t.e.kill();
    again = await startEngine({ dir: t.e.dir });
    const chat = (await again.call(`/api/bots/${t.bot.id}/messages`)).data;
    assert.equal(chat.find((m) => m.id === b.id).run, "stopped");
    assert.ok(!fs.readdirSync(t.e.dir, { recursive: true }).some((f) => /-side-/.test(String(f))), "a stopped request's notes are removed");
    release();

    const set = (await again.call("/api/self-settings")).data;
    assert.ok(JSON.stringify(set).includes("several_at_once"), "can be changed by asking");
  } finally {
    release();
    await again?.stop().catch(() => {});
    t.model.close();
  }
});

// A stand-in for the ChatGPT program: each request is its own program with its own conversation and DanDroid tools.
const PROGRAM = `
const http = require("node:http");
const args = process.argv.slice(2).join("\\n");
const say = (o) => console.log(JSON.stringify(o));
const url = /http:[^"'\\s]+\\/mcp\\/[^"'\\s]+/.exec(args)[0];
const ask = args.match(/ASK-[A-Z]+/g).at(-1);
const tool = (name, input) => new Promise((ok) => {
  const r = http.request(url, { method: "POST", headers: { "content-type": "application/json", authorization: "Bearer " + process.env.MAUSDROID_MCP_TOKEN } }, (res) => {
    let b = ""; res.on("data", (d) => (b += d)); res.on("end", () => ok(JSON.parse(b).result.content[0].text));
  });
  r.end(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: input } }));
});
(async () => {
  say({ type: "thread.started", thread_id: "thread-" + ask });
  const got = await tool("ask_user", { question: "Question for " + ask, options: ["Yes"] });
  say({ type: "item.completed", item: { type: "agent_message", text: "Answer for " + ask + " (" + url.split("/").at(-1) + (/resume/.test(args) ? ", resumed" : "") + "): " + got } });
  say({ type: "turn.completed" });
})();
`;

test("with ChatGPT: two programs at once, each with its own conversation, questions and answer", { timeout: 60000 }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "md-side-"));
  for (const d of ["bin", "lib", "home/chatgpt/.codex"]) fs.mkdirSync(path.join(dir, "subs", d), { recursive: true });
  for (const f of ["lib/ld-musl-aarch64.so.1", "lib/libstdc++.so.6", "home/chatgpt/.codex/auth.json"]) fs.writeFileSync(path.join(dir, "subs", f), "{}");
  const program = path.join(dir, "program.cjs");
  fs.writeFileSync(program, PROGRAM);
  fs.writeFileSync(path.join(dir, "subs", "bin", "codex"), `#!/bin/sh\n[ "$1" = app-server ] && exit 1\nLD_LIBRARY_PATH= exec "${process.execPath}" "${program}" "$@"\n`, { mode: 0o755 });
  const e = await startEngine({ dir });
  try {
    await e.call("/api/settings/providers/chatgpt", "PUT", { enabled: true });
    const bot = (await e.call("/api/state")).data.bots[0];
    await e.call(`/api/bots/${bot.id}`, "PATCH", { providerId: "chatgpt", model: "some-model" });
    const say = async (text) => (await e.call(`/api/bots/${bot.id}/messages`, "POST", { text })).data;
    const cards = async () => (await e.call("/api/cards")).data;
    const chat = async () => (await e.call(`/api/bots/${bot.id}/messages`)).data;
    const reply = (re) => e.until(async () => (await chat()).find((m) => m.role === "assistant" && re.test(m.text)), `reply ${re}`, 20000);
    const one = await say("ASK-RED plan a trip to Perth for the family");
    await e.until(async () => (await cards()).length === 1, "first question", 20000);
    await say("ASK-BLUE compare three electric bikes");
    const both = await e.until(async () => { const c = await cards(); return c.length === 2 && c; }, "both questions waiting", 20000);
    assert.ok(both.every((c) => c.botId === bot.id));
    const answer = (name) => e.call(`/api/cards/${both.find((c) => c.title.includes(name)).id}`, "POST", { allow: true, answer: `Yes ${name}` });
    await answer("ASK-BLUE");
    const blue = await reply(/^Answer for ASK-BLUE \(bot_\w+-side-[0-9a-f]{8}\): .*Yes ASK-BLUE/s);
    assert.equal(blue.replyTo, undefined);
    await answer("ASK-RED");
    const red = await reply(new RegExp(`^Answer for ASK-RED \\(${bot.id}\\): .*Yes ASK-RED`, "s"));
    assert.equal(red.replyTo?.id, one.id, "came after another request, so it says what it answers");
    // The bot's own conversation is the one it carries on; the finished worker's isn't kept.
    await e.until(async () => !(await e.call("/api/state")).data.bots.find((b) => b.id === bot.id).busy, "idle");
    assert.equal((await e.call("/api/state")).data.bots.find((b) => b.id === bot.id).cliSession, "thread-ASK-RED");
    await say("ASK-GREEN find a swimming class");
    const [c] = await e.until(async () => { const l = await cards(); return l.length === 1 && l; }, "third question", 20000);
    await e.call(`/api/cards/${c.id}`, "POST", { allow: true, answer: "Yes" });
    await reply(/ASK-GREEN \(bot_\w+, resumed\)/);
  } finally {
    await e.stop().catch(() => {});
  }
});

/** A stand-in phone: says what's connected and records what's spoken. */
async function fakePhone(state) {
  const spoken = [];
  const notes = [];
  const focus = [];
  const server = http.createServer((req, res) => {
    let b = "";
    req.on("data", (d) => (b += d));
    req.on("end", () => {
      const body = b ? JSON.parse(b) : {};
      let out = { ok: true };
      if (req.url === "/audio/state") out = state.old ? null : { visible: state.visible, devices: state.devices, inCall: state.inCall, recording: false, speaking: false };
      else if (req.url === "/audio/focus") (focus.push(body.on), (out = { granted: true }));
      else if (req.url === "/speech/enqueue") spoken.push(body.items.map((i) => i.text ?? "").join(" ").replace(/\s+/g, " "));
      else if (req.url === "/speech/state") out = { speaking: false };
      else if (req.url === "/notify") notes.push(body);
      else if (req.url === "/secret/encrypt") out = { cipher: Buffer.from(body.plain).toString("base64") };
      else if (req.url === "/secret/decrypt") out = { plain: Buffer.from(body.cipher, "base64").toString() };
      res.writeHead(out ? 200 : 404, { "content-type": "application/json" });
      res.end(JSON.stringify(out ?? { error: "no" }));
    });
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  return { url: `http://127.0.0.1:${server.address().port}`, spoken, notes, focus, close: () => server.close() };
}
const BUDS = [{ name: "Buds Pro", kind: "bluetooth" }];

test("told when it's ready: spoken in earbuds with a greeting off screen, without one on screen, and after a call", { timeout: 90000 }, async () => {
  const state = { visible: false, devices: BUDS, inCall: false };
  const phone = await fakePhone(state);
  const t = await setup((body) => ({ text: `The answer for ${askOf(body)} is ready. It costs $20.`, delay: 700 }), {
    env: { MAUSDROID_BRIDGE_URL: phone.url, MAUSDROID_BRIDGE_TOKEN: "x", MAUSDROID_REQUEST_WHILE_MS: "300", MAUSDROID_SPOKEN_RETRY_MS: "300" },
  });
  const ask = async (text) => {
    const from = phone.spoken.length;
    await t.say(text);
    return from;
  };
  const heard = (from) => t.e.until(() => phone.spoken.length > from && phone.spoken.slice(from).join(" "), "spoken", 20000);
  try {
    await t.e.call("/api/calls/settings", "PUT", { userName: "Dan" });
    let from = await ask("ASK-AWAY find the cheapest printer ink");
    let said = await heard(from);
    assert.match(said, /^Hi Dan, DanDroid here, just letting you know about your request: ASK-AWAY find the cheapest printer ink\./);
    assert.match(said, /The answer for ASK-AWAY is ready/);
    assert.ok(phone.notes.some((n) => /^Done: ASK-AWAY/.test(n.title)), "a notification too");
    await t.e.until(() => phone.focus.at(-1) === false, "other sound comes back");
    assert.deepEqual(phone.focus, [true, false]);

    state.visible = true;
    const before = phone.notes.length;
    from = await ask("ASK-HERE find a cheap desk lamp");
    said = await heard(from);
    assert.match(said, /^Your request is ready: ASK-HERE find a cheap desk lamp\./);
    assert.doesNotMatch(said, /Hi Dan/);
    assert.equal(phone.notes.length, before, "no notification for something on the screen");

    // On a call: nothing is said until it ends.
    state.visible = false;
    state.inCall = true;
    from = await ask("ASK-CALL find a dentist open late");
    await t.reply(/ASK-CALL is ready/);
    await wait(1200);
    assert.equal(phone.spoken.length, from, "silent during the call");
    state.inCall = false;
    assert.match(await heard(from), /Hi Dan, DanDroid here.*ASK-CALL/);

    // No earbuds: a notification only.
    state.devices = [];
    from = await ask("ASK-NOBUDS find a gift for Mum");
    await t.e.until(() => phone.notes.some((n) => /ASK-NOBUDS/.test(n.title)), "notified");
    await wait(800);
    assert.equal(phone.spoken.length, from);

    // A car or speaker starts switched off; you can switch it on. "Try it" says why nothing was said.
    state.devices = [{ name: "MAZDA", kind: "bluetooth" }];
    const view = (await t.e.call("/api/spoken-updates")).data;
    assert.deepEqual(view.devices.map((d) => [d.name, d.on, d.connected]), [["Buds Pro", true, false], ["MAZDA", false, true]]);
    assert.match((await t.e.call("/api/spoken-updates/try", "POST")).data.why, /off for MAZDA/);
    await t.e.call("/api/spoken-updates", "PUT", { device: "MAZDA", deviceOn: true });
    assert.equal((await t.e.call("/api/spoken-updates/try", "POST")).data.spoke, true);

    await t.e.call("/api/spoken-updates", "PUT", { on: false });
    from = await ask("ASK-OFF find a bike pump");
    await t.reply(/ASK-OFF is ready/);
    await wait(800);
    assert.equal(phone.spoken.length, from, "switched off");
  } finally {
    await t.end();
    phone.close();
  }
});

test("which messages wait for the one before, what's said, and when", async () => {
  const m = await load("test/_side-work-entry.ts");
  for (const s of ["actually, make it Saturday", "no, the other one", "also check the price", "send it to Mum", "Sorry, I meant Friday", "is that open today?", "how's it going?", "never mind", "what about the blue one", "ok thanks"]) assert.equal(m.carriesOn(s), true, s);
  for (const s of ["What's the weather tomorrow?", "Find a plumber in Penrith", "Remind me at 5 to call Sam", "Is it going to rain?", "What's on this week?", "Are there any trains cancelled?", "Write a message to the parents about the excursion and make sure it mentions hats", "Nobel prize winners this year"]) assert.equal(m.carriesOn(s), false, s);

  assert.equal(m.homeOf("bot_1-side-0a1b2c3d"), "bot_1");
  assert.equal(m.isSide("bot-side-show"), false);

  assert.equal(m.gist("## Prices\n- **Bunnings**: $20\n- [Coles](https://x.y/z): $22"), "Prices Bunnings: $20 Coles: $22");
  const long = m.gist(`${"A first sentence that says plenty. ".repeat(12)}`);
  assert.ok(long.length <= 220 && long.endsWith("plenty."), "ends on a whole sentence");

  const phone = { visible: false, devices: BUDS, inCall: false, recording: false, speaking: false };
  const go = (p, o) => m.decide(p === null ? null : { ...phone, ...p }, { on: true, quiet: false, dandroidCall: false, allowed: () => true, ...o }).verdict;
  assert.equal(go({}), "speak");
  assert.equal(go({ inCall: true }), "wait");
  assert.equal(go({}, { dandroidCall: true }), "wait");
  assert.equal(go({ recording: true }), "wait");
  assert.equal(go({ speaking: true }), "wait");
  assert.equal(go({ devices: [] }), "skip");
  assert.equal(go({}, { quiet: true }), "skip");
  assert.equal(go({}, { on: false }), "skip");
  assert.equal(go({}, { allowed: () => false }), "skip");
  assert.equal(go(null), "skip");
  for (const s of ["JBL Flip 6", "MAZDA", "Living Room TV", "Sonos Move", "My VW 1234"]) assert.equal(m.soundsShared(s), true, s);
  for (const s of ["Galaxy Buds2 Pro", "AirPods Pro", "Redmi Buds 5", "WH-1000XM5", "Wired earphones"]) assert.equal(m.soundsShared(s), false, s);

  // An approval names what it wants, never its details.
  const card = m.wordsFor({ type: "approval", cardId: "c", title: "🐭 Main needs your OK", body: "Send an email to Sam\n{\"body\":\"private words\"}" });
  assert.equal(m.sentence(card, false, "Dan"), "Hi Dan, DanDroid here, just letting you know about something that needs your OK. Send an email to Sam.");
  assert.equal(m.sentence(card, true, "Dan"), "I need your OK. Send an email to Sam.");
  assert.equal(m.sentence(card, false, ""), "Hi, DanDroid here, just letting you know about something that needs your OK. Send an email to Sam.");
});
