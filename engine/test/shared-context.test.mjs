// One conversation whoever answers: a chat moves between the ChatGPT subscription, an AI with a key,
// back to ChatGPT, and every one of them sees what the others said. Another bot
// sees the chat too (recent chats in its instructions, chat_search for more), unless that's switched off.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import { fakeModel, startEngine } from "./_engine.mjs";
import { build } from "esbuild";

async function fakePhone() {
  const server = http.createServer((req, res) => {
    let b = "";
    req.on("data", (d) => (b += d));
    req.on("end", () => {
      const body = b ? JSON.parse(b) : {};
      const send = (o) => (res.writeHead(200, { "content-type": "application/json" }), res.end(JSON.stringify(o)));
      if (req.url === "/secret/encrypt") return send({ cipher: Buffer.from(body.plain).toString("base64") });
      if (req.url === "/secret/decrypt") return send({ plain: Buffer.from(body.cipher, "base64").toString() });
      return send({});
    });
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  return { url: `http://127.0.0.1:${server.address().port}`, close: () => server.close() };
}

/** Stand-in ChatGPT program (Codex), signed in, that logs every call's arguments. */
function fakePrograms(dir) {
  const subs = path.join(dir, "subs");
  for (const d of ["bin", "lib", "home/chatgpt/.codex"]) fs.mkdirSync(path.join(subs, d), { recursive: true });
  fs.writeFileSync(path.join(subs, "lib", "ld-musl-aarch64.so.1"), "");
  fs.writeFileSync(path.join(subs, "lib", "libstdc++.so.6"), "");
  fs.writeFileSync(path.join(subs, "home/chatgpt/.codex/auth.json"), "{}");
  const log = (name) => path.join(dir, `${name}-calls.log`);
  const record = (name) => `for a in "$@"; do printf '%s\\n' "$a"; done >> "${log(name)}"; printf '===END===\\n' >> "${log(name)}"`;
  fs.writeFileSync(path.join(subs, "bin", "codex"), `#!/bin/sh
${record("codex")}
echo '{"type":"thread.started","thread_id":"t1"}'
echo '{"type":"item.completed","item":{"type":"agent_message","text":"ChatGPT reply number '"$(grep -c ===END=== "${log("codex")}")"'"}}'
echo '{"type":"turn.completed"}'
`, { mode: 0o755 });
  const calls = (name) => (fs.existsSync(log(name)) ? fs.readFileSync(log(name), "utf8").split("===END===\n").filter(Boolean) : []);
  return { calls };
}

const until = async (f, what, ms = 20000) => {
  const end = Date.now() + ms;
  for (;;) {
    const v = await f();
    if (v) return v;
    if (Date.now() > end) throw new Error(`timed out: ${what}`);
    await new Promise((r) => setTimeout(r, 100));
  }
};

test("one conversation across ChatGPT, a key AI and other bots", { timeout: 180000 }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "md-shared-"));
  const progs = fakePrograms(dir);
  let ownReply = () => ({ text: "Key AI reply here" });
  const own = await fakeModel((body, n) => ownReply(body, n));
  const ph = await fakePhone();
  const e = await startEngine({ dir, env: { MAUSDROID_BRIDGE_URL: ph.url, MAUSDROID_BRIDGE_TOKEN: "x" } });
  try {
    const id = (await e.call("/api/endpoints", "POST", { label: "Own", baseUrl: own.url.replace(/\/v1$/, ""), needsKey: false })).data.id;
    await e.call(`/api/settings/providers/${id}`, "PUT", { enabled: true, defaultModel: "fake" });
    await e.call("/api/settings/providers/chatgpt", "PUT", { enabled: true });
    await e.call("/api/settings/general", "PUT", { providerOrder: [id] });
    const [maus, researcher] = (await e.call("/api/state")).data.bots;
    const chat = async (b) => (await e.call(`/api/bots/${b.id}/messages`)).data;
    // A tool-only step can finish with an empty message before the bot replies.
    const finishedReplies = (items) => items.filter((m) => m.role === "assistant" && m.status === "done" && m.text.trim());
    const ask = async (b, text) => {
      const before = finishedReplies(await chat(b)).length;
      await e.call(`/api/bots/${b.id}/messages`, "POST", { text });
      return until(async () => {
        const done = finishedReplies(await chat(b));
        return done.length > before && done.at(-1);
      }, `reply to "${text}"`);
    };
    const use = (b, providerId, model = null) => e.call(`/api/bots/${b.id}`, "PATCH", { providerId, model });

    // 1. ChatGPT subscription first.
    await use(maus, "chatgpt");
    let r = await ask(maus, "My dog's name is Biscuit.");
    assert.equal(r.text, "ChatGPT reply number 1");
    assert.ok(!progs.calls("codex")[0].includes("\nresume\n"), "a new conversation");

    // 2. An AI with a key takes over: it gets the conversation so far, ChatGPT's reply included.
    await use(maus, id, "fake");
    r = await ask(maus, "What's my dog called?");
    assert.equal(r.text, "Key AI reply here");
    let sent = JSON.stringify(own.seen.at(-1).messages);
    assert.match(sent, /Biscuit/, "the key AI sees what was said to ChatGPT");
    assert.match(sent, /ChatGPT reply number 1/, "…and ChatGPT's reply");

    // 4. Back to ChatGPT: it resumes its own conversation and is told only what happened since.
    await use(maus, "chatgpt");
    r = await ask(maus, "Back to you.");
    let call = progs.calls("codex").at(-1);
    assert.match(call, /\nresume\nt1\n/, "ChatGPT's conversation was kept while the key AI answered");
    assert.ok(call.includes("Key AI reply here") && call.includes("What's my dog called?"), "it's caught up on the other AI's turn");
    assert.ok(!call.includes("My dog's name is Biscuit."), "…without repeating what it already has");
    const state = (await e.call("/api/state")).data.bots.find((b) => b.id === maus.id);
    assert.equal(state.cliSession, "t1");

    await use(maus, id, "fake");
    ownReply = () => ({ text: "Biscuit, of course." });
    r = await ask(maus, "quick one: dog's name again?");
    assert.equal(r.text, "Biscuit, of course.");
    sent = JSON.stringify(own.seen.at(-1).messages);
    assert.ok(sent.includes("My dog's name is Biscuit.") && sent.includes("Key AI reply here"), "the key AI sees the whole recent chat");

    // 6. ChatGPT again: it hears about the key AI's turn.
    await use(maus, "chatgpt");
    r = await ask(maus, "thanks, write me a long poem about it");
    call = progs.calls("codex").at(-1);
    assert.ok(call.includes("quick one: dog's name again?") && call.includes("Biscuit, of course."), "the key AI's turn reaches ChatGPT");

    // 7. Another bot knows about this chat, and can search it.
    await use(researcher, id, "fake");
    let searched = "";
    ownReply = (body) => {
      const last = body.messages.at(-1);
      if (last.role === "tool") {
        searched = String(last.content);
        return { text: "Found it." };
      }
      return /search my chats/.test(JSON.stringify(last)) ? { tool: "chat_search", args: { query: "Biscuit" } } : { text: "Key AI reply here" };
    };
    r = await ask(researcher, "what's new?");
    const system = own.seen.at(-1).messages[0];
    assert.equal(system.role, "system");
    assert.match(system.content, /recent chats with their other bots/);
    assert.match(system.content, /With Main[^\n]*Biscuit/, "the other bot sees the person's chat with Main");
    r = await ask(researcher, "search my chats for the dog");
    assert.equal(r.text, "Found it.");
    assert.match(searched, /Main chat · Person: My dog's name is Biscuit\./, "chat_search finds it in Main's chat");

    // 8. Switched off: other bots' chats stay private.
    assert.equal((await e.call("/api/shared-context")).data.acrossBots, true, "on by default");
    await e.call("/api/shared-context", "PUT", { acrossBots: false });
    let privacyResult = "";
    ownReply = (body) => {
      const last = body.messages.at(-1);
      if (last.role === "tool") { privacyResult = String(last.content); return { text: "Checked." }; }
      return { tool: "chat_search", args: { query: "Biscuit", bot: "Main" } };
    };
    await ask(researcher, "Search Main for Biscuit");
    assert.match(privacyResult, /switched off/);
    assert.doesNotMatch(privacyResult, /My dog's name/);
    ownReply = () => ({ text: "ok" });
    await ask(researcher, "hello again");
    assert.doesNotMatch(own.seen.at(-1).messages[0].content, /other bots/);
  } catch (err) {
    console.error(e.log().slice(-4000));
    throw err;
  } finally {
    await e.stop();
    own.close();
    ph.close();
  }
});

test("saved chats survive a restart and search respects cross-bot privacy", { timeout: 60000 }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "md-archived-chat-"));
  const model = await fakeModel((body) => {
    const last = body.messages.at(-1);
    if (last.role === "tool") return { text: String(last.content) };
    const text = JSON.stringify(last);
    if (text.includes("find old detail")) return { tool: "chat_search", args: { query: "Biscuit", bot: "Main" } };
    if (text.includes("read old detail")) {
      const archive = text.match(/msg_[a-f0-9]+/g) ?? [];
      return { tool: "chat_read", args: { bot: "Main", archive: archive[0], message: archive[1] } };
    }
    return { text: "I will remember." };
  });
  let e = await startEngine({ dir });
  try {
    const { useModel } = await import("./_engine.mjs");
    await useModel(e, model.url);
    const [maus, researcher] = (await e.call("/api/state")).data.bots;
    const ask = async (bot, text) => {
      const before = (await e.call(`/api/bots/${bot.id}/messages`)).data.filter((m) => m.role === "assistant" && m.text && m.status === "done").length;
      await e.call(`/api/bots/${bot.id}/messages`, "POST", { text });
      return e.until(async () => {
        const items = (await e.call(`/api/bots/${bot.id}/messages`)).data.filter((m) => m.role === "assistant" && m.text && m.status === "done");
        return items.length > before ? items.at(-1) : null;
      }, "reply");
    };
    await ask(maus, "My dog's name is Biscuit.");
    await e.until(async () => !(await e.call("/api/state")).data.busyBots?.includes(maus.id), "bot stopped");
    const original = (await e.call(`/api/bots/${maus.id}/messages`)).data;
    const archived = await e.call(`/api/bots/${maus.id}/archive`, "POST", {});
    assert.equal(archived.status, 200);
    assert.equal(archived.data.archived, true);
    assert.equal((await e.call(`/api/bots/${maus.id}/messages`)).data.length, 0);
    const list = (await e.call(`/api/bots/${maus.id}/archives`)).data;
    assert.equal(list.length, 1);
    assert.deepEqual((await e.call(`/api/bots/${maus.id}/archives/${list[0].id}`)).data.messages, original);
    await e.stop();
    e = await startEngine({ dir });
    const result = await ask(researcher, "find old detail");
    assert.match(result.text, /My dog's name is Biscuit/);
    assert.match(result.text, new RegExp(`saved ${list[0].id}`));
    const read = await ask(researcher, `read old detail ${list[0].id} ${original[0].id}`);
    assert.match(read.text, /My dog's name is Biscuit/);
    await e.call("/api/shared-context", "PUT", { acrossBots: false });
    assert.match((await ask(researcher, "find old detail")).text, /switched off/);
    assert.match((await ask(researcher, `read old detail ${list[0].id} ${original[0].id}`)).text, /switched off/);
    assert.equal((await e.call(`/api/bots/${maus.id}/archives/${list[0].id}`, "DELETE")).status, 200);
    assert.deepEqual((await e.call(`/api/bots/${maus.id}/archives`)).data, []);
  } finally {
    await e.stop();
    model.close();
  }
});

test("deleting a bot clears only its chat-sync marks", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "chat-sync-"));
  try {
    // Bundle the route and mark helpers together so they share one in-memory store.
    const outfile = path.join(dir, "delete.cjs");
    await build({
      platform: "node", target: "node18", bundle: true, outfile,
      define: {
        "process.env.MAUSDROID_DATA_DIR": JSON.stringify(dir),
        "process.env.MAUSDROID_TOKEN": JSON.stringify("t"),
      },
      stdin: { resolveDir: process.cwd(), contents: `
        export { handle } from "./src/server.ts";
        export { createBot, addMessage } from "./src/bots.ts";
        export { markSeen, hasMark } from "./src/shared-context.ts";
        export { flushAll } from "./src/store.ts";
      ` },
    });
    const { default: engine } = await import(outfile);
    try {
      const keep = engine.createBot({ name: "Keep" });
      const remove = engine.createBot({ name: "Remove" });
      for (const bot of [keep, remove]) {
        engine.addMessage(bot.id, { role: "user", text: "Hello", status: "done" });
        engine.markSeen(bot.id, "api");
        assert.equal(engine.hasMark(bot.id, "api"), true);
      }
      const response = await engine.handle({
        method: "DELETE", path: "/api/bots/" + remove.id, via: "local",
        headers: { authorization: "Bearer t" }, query: new URLSearchParams(), prefix: "",
      });
      assert.equal(response.status, 200);
      assert.equal(engine.hasMark(remove.id, "api"), false);
      assert.equal(engine.hasMark(keep.id, "api"), true);
    } finally {
      engine.flushAll();
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("a note arriving during a turn reaches the next catch-up exactly once", async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "chat-note-"));
  const outfile = path.join(dir, "turn.cjs");
  await build({
    platform: "node", target: "node18", bundle: true, outfile,
    define: { "process.env.MAUSDROID_DATA_DIR": JSON.stringify(dir) },
    stdin: { resolveDir: process.cwd(), contents: `
      export { createBot, addMessage } from "./src/bots.ts";
      export { beginChatTurn, catchUp } from "./src/shared-context.ts";
      export { flushAll } from "./src/store.ts";
    ` },
  });
  const { default: engine } = await import(outfile);
  t.after(() => { engine.flushAll(); fs.rmSync(dir, { recursive: true, force: true }); });
  const { id } = engine.createBot({ name: "Main" });
  engine.addMessage(id, { role: "user", text: "Ask Helper", status: "done" });
  const turn = engine.beginChatTurn(id);
  turn.add(id, { role: "assistant", text: "Okay.", status: "done" });
  engine.addMessage(id, { role: "note", text: "Helper finished", status: "done" });
  turn.mark("api", []);
  turn.mark("api", []); // A tool step and the final save share the same snapshot.
  const next = engine.beginChatTurn(id);
  const catchUp = () => engine.catchUp(id, "api", { fresh: false });
  const text = catchUp();
  assert.equal(text.match(/Helper finished/g)?.length, 1);
  assert.doesNotMatch(text, /Ask Helper|Okay\./);
  next.mark("api", []);
  assert.equal(catchUp(), "");
});
