// On-phone voice (Phase 8): downloading the recognizer and voices through the phone bridge, switching listening
// and speaking to them (off by default), the choice reaching the phone's /voice/listen, and any bot managing it.
import { test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { fakeModel, startEngine } from "./_engine.mjs";

const LABELS = { "silero-vad": "vad", "moonshine-tiny-en": "stt", "parakeet-en": "stt", "piper-amy": "tts", "kitten-nano-en": "tts", "kokoro-en": "tts", "kokoro-warm": "tts" };
const ENGINE = { "kokoro-warm": "dandroid-warm", "kokoro-en": "dandroid-kokoro", "kitten-nano-en": "dandroid-kitten", "piper-amy": "dandroid-piper" };

/** A stand-in phone: the local-voice and voice bridge endpoints, recording what it was asked. */
async function fakePhone() {
  const st = { calls: [], installed: new Set(), listens: [], spoken: [] };
  const server = http.createServer((req, res) => {
    let b = "";
    req.on("data", (d) => (b += d));
    req.on("end", () => {
      const body = b ? JSON.parse(b) : {};
      const send = (o, code = 200) => (res.writeHead(code, { "content-type": "application/json" }), res.end(JSON.stringify(o)));
      if (req.url === "/secret/encrypt") return send({ cipher: Buffer.from(body.plain).toString("base64") });
      if (req.url === "/secret/decrypt") return send({ plain: Buffer.from(body.cipher, "base64").toString() });
      if (req.url.startsWith("/local-voice/")) st.calls.push([req.url, body]);
      if (req.url === "/local-voice/status")
        return send({
          library: true,
          bigEarsFit: Boolean(st.big),
          listenReady: (st.installed.has("moonshine-tiny-en") || st.installed.has("parakeet-en")) && st.installed.has("silero-vad"),
          models: Object.entries(LABELS).map(([id, kind]) => ({ id, kind, label: id, bytes: 1e8, installed: st.installed.has(id), downloading: false })),
          engines: Object.entries(ENGINE).filter(([id]) => st.installed.has(id)).map(([, name]) => ({ name, label: name })),
          download: null,
          freeBytes: 5e10,
        });
      if (req.url === "/local-voice/download") return st.installed.add(body.id), body.id === "moonshine-tiny-en" && st.installed.add("silero-vad"), send({ ok: true });
      if (req.url === "/local-voice/import") return send({ ok: true, loading: body.uris.map(() => "x"), skipped: [], needsVoiceDetection: false });
      if (req.url === "/local-voice/delete") return st.installed.delete(body.id), send({ ok: true });
      if (req.url === "/speech/enqueue") return st.spoken.push(body), send({ ok: true });
      if (req.url === "/voice/listen-local") return st.listens.push({ ...body, listenEngine: "local" }), send({ text: "hello there", by: "local" });
      if (req.url === "/voice/listen") return st.listens.push(body), send({ text: "hello there", by: body.listenEngine === "local" ? "local" : "phone" });
      return send({});
    });
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  return { url: `http://127.0.0.1:${server.address().port}`, st, close: () => server.close() };
}

test("local voice: off by default, download, switch listening and voice, the choice reaches the phone, delete switches back", { timeout: 60000 }, async () => {
  const ph = await fakePhone();
  const e = await startEngine({ env: { MAUSDROID_BRIDGE_URL: ph.url, MAUSDROID_BRIDGE_TOKEN: "x" } });
  try {
    const st0 = (await e.call("/api/local-voice")).data;
    assert.equal(st0.available, true);
    assert.equal(st0.listenEngine, "phone", "the phone's own recognizer by default");
    assert.equal(st0.voiceEngine, "");
    await e.call("/api/voice/listen", "POST", { soft: true });
    assert.equal(ph.st.listens.at(-1).listenEngine, "phone");

    // Download speech recognition (brings the voice detector) and Kokoro.
    assert.equal((await e.call("/api/local-voice/download", "POST", { id: "listen" })).status, 200);
    assert.equal((await e.call("/api/local-voice/download", "POST", { id: "dandroid-kokoro" })).status, 200);
    assert.deepEqual(ph.st.calls.filter(([u]) => u === "/local-voice/download").map(([, b]) => b.id), ["moonshine-tiny-en", "kokoro-en"]);
    assert.equal((await e.call("/api/local-voice/download", "POST", { id: "evil/../x" })).status, 400);
    const st1 = (await e.call("/api/local-voice")).data;
    assert.equal(st1.listenReady, true);
    assert.ok(st1.engines.some((x) => x.name === "dandroid-kokoro"));

    // Switch on: listening goes to the on-phone recognizer, replies to Kokoro.
    await e.call("/api/settings/voice", "PUT", { listenEngine: "local", ttsEngine: "dandroid-kokoro", voiceName: "bf_emma" });
    await e.call("/api/voice/listen", "POST", { soft: true });
    assert.equal(ph.st.listens.at(-1).listenEngine, "local");
    const v = (await e.call("/api/settings")).data.voice;
    assert.equal(v.ttsEngine, "dandroid-kokoro");
    assert.equal(v.voiceName, "bf_emma");

    // Deleting a model in use switches that part back to the phone's own.
    await e.call("/api/local-voice/delete", "POST", { id: "moonshine-tiny-en" });
    await e.call("/api/local-voice/delete", "POST", { id: "kokoro-en" });
    const v2 = (await e.call("/api/settings")).data.voice;
    assert.equal(v2.listenEngine, "phone");
    assert.equal(v2.ttsEngine ?? "", "");
  } finally {
    await e.stop();
    ph.close();
  }
});

test("local voice: any bot can download it and switch it on from chat", { timeout: 60000 }, async () => {
  const ph = await fakePhone();
  const queue = [];
  const model = await fakeModel((body) => (["tool", "user"].includes(body.messages.at(-1).role) ? queue.shift() ?? { text: "Done." } : { text: "Done." }));
  const e = await startEngine({ env: { MAUSDROID_BRIDGE_URL: ph.url, MAUSDROID_BRIDGE_TOKEN: "x" } });
  try {
    await e.call("/api/settings/providers/cloud", "PUT", { kind: "openai", label: "Cloud", baseUrl: model.url, defaultModel: "fake", enabled: true });
    await e.call("/api/settings/general", "PUT", { defaultProvider: "cloud" });
    const bot = (await e.call("/api/state")).data.bots.find((b) => b.name === "Researcher");
    await e.call(`/api/bots/${bot.id}`, "PATCH", { approvalMode: "auto" });
    queue.push(
      { tool: "local_voice", args: { action: "use_voice", voice: "kitten" } },
      { tool: "local_voice", args: { action: "download", id: "kitten" } },
      { tool: "local_voice", args: { action: "download", id: "listen" } },
      { tool: "local_voice", args: { action: "use_voice", voice: "kitten", voice_name: "expr-voice-2-f" } },
      { tool: "local_voice", args: { action: "use_listen" } },
      { text: "All set." },
    );
    await e.call(`/api/bots/${bot.id}/messages`, "POST", { text: "use the offline voice and recognizer" });
    await e.until(async () => (await e.call("/api/settings")).data.voice.listenEngine === "local", "switched on from chat");
    const v = (await e.call("/api/settings")).data.voice;
    assert.equal(v.ttsEngine, "dandroid-kitten");
    assert.equal(v.voiceName, "expr-voice-2-f");
    // The first try (before downloading) explained what to do instead of switching to a voice that isn't there.
    const tools = model.seen.flatMap((s) => s.messages).filter((m) => m.role === "tool").map((m) => String(m.content));
    assert.ok(tools.some((t) => /isn't downloaded yet/.test(t)), tools.join("\n"));
  } finally {
    await e.stop();
    model.close();
    ph.close();
  }
});

test("local voice: files picked on the phone are passed to the app to load; only phone file-picker links", { timeout: 60000 }, async () => {
  const ph = await fakePhone();
  const e = await startEngine({ env: { MAUSDROID_BRIDGE_URL: ph.url, MAUSDROID_BRIDGE_TOKEN: "x" } });
  try {
    const uris = ["content://com.android.providers.downloads.documents/document/1", "content://com.android.providers.downloads.documents/document/2"];
    const r = await e.call("/api/local-voice/import", "POST", { uris });
    assert.equal(r.status, 200);
    assert.deepEqual(ph.st.calls.find(([u]) => u === "/local-voice/import")[1], { uris });
    assert.equal((await e.call("/api/local-voice/import", "POST", { uris: ["file:///sdcard/x"] })).status, 400);
    assert.equal((await e.call("/api/local-voice/import", "POST", { uris: [] })).status, 400);
    assert.equal(ph.st.calls.filter(([u]) => u === "/local-voice/import").length, 1, "bad picks never reach the phone");
  } finally {
    await e.stop();
    ph.close();
  }
});

test("DanDroid Warm: downloaded only when asked, then used at its comfortable pace", { timeout: 60000 }, async () => {
  const ph = await fakePhone();
  const e = await startEngine({ env: { MAUSDROID_BRIDGE_URL: ph.url, MAUSDROID_BRIDGE_TOKEN: "x" } });
  try {
    assert.ok(!ph.st.installed.has("kokoro-warm"));
    await e.call("/api/local-voice/download", "POST", { id: "kokoro-warm" });
    assert.ok(ph.st.installed.has("kokoro-warm"));
    await e.call("/api/settings/voice", "PUT", { ttsEngine: "dandroid-warm", voiceName: "soft" });
    await e.call("/api/voice/speak", "POST", { text: "It's $12.50/kg." });
    const said = ph.st.spoken.at(-1);
    assert.deepEqual([said.engine, said.voice, said.rate, said.items[0].text], ["dandroid-warm", "soft", 0.92, "It's twelve dollars fifty a kilo."]);
  } finally {
    await e.stop?.();
    ph.close();
  }
});

test("own ears: offered until they're here, one yes fetches and uses them, even if the phone's listener was chosen before", { timeout: 60000 }, async () => {
  const ph = await fakePhone();
  const e = await startEngine({ env: { MAUSDROID_BRIDGE_URL: ph.url, MAUSDROID_BRIDGE_TOKEN: "x" } });
  try {
    await e.call("/api/settings/voice", "PUT", { listenEngine: "phone" });
    const before = (await e.call("/api/voice/ears")).data;
    assert.deepEqual([before.ready, before.canGet], [false, true]);
    await e.call("/api/voice/ears", "POST", {});
    assert.deepEqual(ph.st.calls.filter(([u]) => u === "/local-voice/download").map(([, b]) => b.id), ["moonshine-tiny-en"]);
    const after = (await e.call("/api/voice/ears")).data;
    assert.deepEqual([after.ready, after.canGet], [true, false]);
  } finally {
    await e.stop();
    ph.close();
  }
});

test("a phone with the memory for it is offered the accurate listener; the small one keeps working meanwhile", { timeout: 60000 }, async () => {
  const ph = await fakePhone();
  const e = await startEngine({ env: { MAUSDROID_BRIDGE_URL: ph.url, MAUSDROID_BRIDGE_TOKEN: "x" } });
  try {
    for (const id of ["moonshine-tiny-en", "silero-vad"]) ph.st.installed.add(id);
    assert.equal((await e.call("/api/voice/ears")).data.better, false, "not on a phone too small for it");
    ph.st.big = true;
    const ears = (await e.call("/api/voice/ears")).data;
    assert.deepEqual([ears.ready, ears.better, ears.bytes], [true, true, 1e8]);
    const asked = () => ph.st.calls.filter(([u]) => u === "/local-voice/download").map(([, b]) => b.id);
    await e.call("/api/voice/ears", "POST", {});
    assert.deepEqual(asked(), [], "never fetched without a yes to it");
    await e.call("/api/voice/ears", "POST", { better: true });
    assert.deepEqual(asked(), ["parakeet-en"]);
    assert.equal((await e.call("/api/voice/ears")).data.better, false);
    await e.call("/api/local-voice/delete", "POST", { id: "moonshine-tiny-en" });
    assert.equal((await e.call("/api/local-voice")).data.listenEngine, "local", "the other one carries on");
  } finally {
    await e.stop();
    ph.close();
  }
});
