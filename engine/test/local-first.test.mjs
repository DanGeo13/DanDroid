// Phone model first: the on-phone model answers by default; the bot's own AI takes over for big jobs, when asked,
// when the phone model passes it on or fails, and when the setting is off. The escalation word never shows.
import { test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { fakeModel, startEngine } from "./_engine.mjs";
import { load } from "./_load.mjs";

async function fakePhone(state = { ready: true }) {
  const server = http.createServer((req, res) => {
    let b = "";
    req.on("data", (d) => (b += d));
    req.on("end", () => {
      const body = b ? JSON.parse(b) : {};
      const send = (o) => (res.writeHead(200, { "content-type": "application/json" }), res.end(JSON.stringify(o)));
      if (req.url === "/secret/encrypt") return send({ cipher: Buffer.from(body.plain).toString("base64") });
      if (req.url === "/secret/decrypt") return send({ plain: Buffer.from(body.cipher, "base64").toString() });
      if (req.url === "/local-model/status") return send({ available: true, state: state.ready ? "ready" : "loading", model: "Phone-Q4.gguf", models: [{ name: "Phone-Q4.gguf", size: 1 }], download: null, downloadError: null });
      if (req.url === "/local-model/start") return send({ ok: true });
      return send({});
    });
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  return { url: `http://127.0.0.1:${server.address().port}`, state, close: () => server.close() };
}

const until = async (f, ms = 15000) => {
  const end = Date.now() + ms;
  for (;;) {
    const v = await f();
    if (v) return v;
    if (Date.now() > end) throw new Error("timed out");
    await new Promise((r) => setTimeout(r, 100));
  }
};

test("phone model first: answers simple things on the phone, passes the rest to the bot's own AI", { timeout: 120000 }, async () => {
  let phoneReply = { text: "Hi! All good here." };
  const phone = await fakeModel(() => phoneReply);
  const own = await fakeModel(() => ({ text: "Own AI answer." }));
  const ph = await fakePhone();
  const e = await startEngine({ env: { MAUSDROID_BRIDGE_URL: ph.url, MAUSDROID_BRIDGE_TOKEN: "x", MAUSDROID_PHONE_MODEL_URL: phone.url.replace(/^http:\/\//, "").replace(/\/v1$/, "") } });
  try {
    // The bot's own AI: a stand-in service. The phone model: the "Local" provider pointed at the stand-in phone model.
    const id = (await e.call("/api/endpoints", "POST", { label: "Own", baseUrl: own.url.replace(/\/v1$/, ""), needsKey: false })).data.id;
    await e.call(`/api/settings/providers/${id}`, "PUT", { enabled: true, defaultModel: "fake" });
    await e.call("/api/settings/general", "PUT", { providerOrder: [id] });
    await e.call("/api/local-model/start", "POST", { name: "Phone-Q4.gguf" });
    await e.call("/api/settings/providers/local", "PUT", { enabled: true, baseUrl: phone.url, defaultModel: "Phone-Q4" });
    const bot = (await e.call("/api/state")).data.bots[0];
    await e.call(`/api/bots/${bot.id}`, "PATCH", { providerId: id, model: "fake" });
    const chat = async () => (await e.call(`/api/bots/${bot.id}/messages`)).data;
    const ask = async (text, from) => {
      const before = (await chat()).filter((m) => m.role === "assistant" && m.status === "done").length;
      await e.call(`/api/bots/${bot.id}/messages`, "POST", { text });
      return until(async () => {
        const done = (await chat()).filter((m) => m.role === "assistant" && m.status === "done");
        return done.length > before && done.at(-1);
      });
    };

    // Off by default since engine 0.17.86 (online AI answers straight away); switched on here.
    assert.equal((await e.call("/api/local-first")).data.on, false, "off by default");
    await e.call("/api/local-first", "PUT", { on: true });
    assert.equal((await e.call("/api/local-first")).data.on, true);

    // 1. A simple message: the phone model answers; the bot's own AI isn't asked.
    let r = await ask("hey, how's it going?");
    assert.equal(r.text, "Hi! All good here.");
    assert.equal(own.seen.length, 0);
    const req = phone.seen.at(-1);
    assert.ok(!req.tools?.length, "the phone model gets no tools");
    assert.match(JSON.stringify(req.messages[0]), /ESCALATE/, "it's told how to pass a request on");

    // 2. The phone model passes it on: the own AI answers and the word never shows.
    phoneReply = { chunks: ["ESCAL", "ATE"] };
    r = await ask("what's the capital of Australia?");
    assert.equal(r.text, "Own AI answer.");
    assert.equal(own.seen.length, 1);
    assert.ok(!(await chat()).some((m) => /ESCALATE/.test(m.text ?? "")), "no trace of the escalation word");
    // The own AI saw the conversation, including the turn the phone model answered.
    assert.match(JSON.stringify(own.seen.at(-1).messages), /All good here/);

    // 3. A big job goes straight to the own AI.
    phoneReply = { text: "phone" };
    const phoneCalls = phone.seen.length;
    r = await ask("write me a detailed report on the school's literacy results");
    assert.equal(r.text, "Own AI answer.");
    assert.equal(phone.seen.length, phoneCalls, "phone model not asked");

    // 4. "That's wrong" goes to the own AI.
    r = await ask("that's wrong, check it again");
    assert.equal(r.text, "Own AI answer.");
    assert.equal(phone.seen.length, phoneCalls);

    // 5. The phone model fails: the own AI answers.
    phoneReply = { status: 500, error: "boom" };
    r = await ask("tell me a joke");
    assert.equal(r.text, "Own AI answer.");

    // 6. The phone model isn't loaded: the own AI answers without trying it.
    phoneReply = { text: "phone" };
    ph.state.ready = false;
    await new Promise((res) => setTimeout(res, 10_500)); // the readiness check is cached for 10 s
    const n6 = phone.seen.length;
    r = await ask("another one please");
    assert.equal(r.text, "Own AI answer.");
    assert.equal(phone.seen.length, n6);
    ph.state.ready = true;

    // 7. Switched off: everything goes to the own AI, as before.
    await e.call("/api/local-first", "PUT", { on: false });
    await new Promise((res) => setTimeout(res, 10_500));
    const n7 = phone.seen.length;
    r = await ask("hi again");
    assert.equal(r.text, "Own AI answer.");
    assert.equal(phone.seen.length, n7);

    const st = (await e.call("/api/local-first")).data;
    assert.equal(st.on, false);
    assert.ok(st.recent.length >= 4);
    assert.ok(!JSON.stringify(st).includes("capital of Australia"), "the log keeps reasons, never words");
  } finally {
    await e.stop();
    phone.close();
    own.close();
    ph.close();
  }
});

test("the runner's address: 8740, or a nearby port when another app holds 8740", async () => {
  const lm = await load("src/local-model.ts");
  assert.equal(lm.baseUrlFor(), "http://127.0.0.1:8740/v1");
  assert.equal(lm.baseUrlFor(8743), "http://127.0.0.1:8743/v1");
  for (const u of ["http://127.0.0.1:8740/v1", "http://127.0.0.1:8755/v1", "http://127.0.0.1:8760/v1"]) assert.ok(lm.isRunnerUrl(u), u);
  // Someone's own local server (Ollama, LM Studio) is never treated as the phone's runner.
  for (const u of ["http://127.0.0.1:11434/v1", "http://192.168.1.5:8740/v1", "http://127.0.0.1:8761/v1", undefined]) assert.ok(!lm.isRunnerUrl(u), String(u));
});
