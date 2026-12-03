// Phase 8.7: voice timing in the usage ledger. A stand-in phone with the phrase player reports when sound
// starts and how fast an interruption went quiet; every call reply gets one row (numbers only, never words),
// and the voice summary gives median / 90th percentile against the plan's targets.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { fakeModel, startEngine, useModel, wait } from "./_engine.mjs";

async function fakePhone() {
  const st = { heard: [], enqueued: [], current: null, speakingUntil: 0, interrupt: false, interrupted: 0, calls: [] };
  const server = http.createServer((req, res) => {
    let b = "";
    req.on("data", (d) => (b += d));
    req.on("end", async () => {
      const body = b ? JSON.parse(b) : {};
      st.calls.push(req.url);
      const send = (o) => (res.writeHead(200, { "content-type": "application/json" }), res.end(JSON.stringify(o)));
      const speaking = () => Date.now() < st.speakingUntil;
      switch (req.url) {
        case "/secret/encrypt": return send({ cipher: Buffer.from(body.plain).toString("base64") });
        case "/secret/decrypt": return send({ plain: Buffer.from(body.cipher, "base64").toString() });
        case "/speech/enqueue": {
          if (body.flush) st.speakingUntil = 0;
          st.enqueued.push(body);
          st.current = { turn: body.turn, seq: 0 };
          st.speakingUntil = Math.max(Date.now(), st.speakingUntil) + 150 * (body.items?.length ?? 1);
          return send({ queued: body.items?.length ?? 0 });
        }
        case "/speech/state": return send({ speaking: speaking(), current: speaking() ? st.current : null, firstAudioMs: 180, interruptMs: st.interrupted ? 95 : -1 });
        case "/speech/stop": st.speakingUntil = 0; return send({ stopped: st.current, fraction: 0.5 });
        case "/voice/state": return send({ speaking: speaking() });
        case "/voice/local-available": return send({ onDevice: false });
        case "/voice/await-speech": {
          await wait(Math.min(body.maxMs ?? 250, 40));
          if (st.interrupt && speaking()) {
            st.interrupt = false;
            st.interrupted++;
            st.speakingUntil = 0;
            return send({ speech: true, speaking: false });
          }
          return send({ speech: false, speaking: speaking() });
        }
        case "/voice/listen": {
          const next = st.heard.shift();
          await wait(next === undefined ? 400 : 30);
          return send(next === undefined ? { text: "", missed: true } : { text: next });
        }
        default: return send({});
      }
    });
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  return { url: `http://127.0.0.1:${server.address().port}`, st, close: () => server.close() };
}

test("voice timing: each call reply and interruption is in the usage ledger, numbers only", { timeout: 60000 }, async () => {
  const ph = await fakePhone();
  const m = await fakeModel((body) => {
    const last = JSON.stringify(body.messages.at(-1));
    if (!last.includes("phone call")) return { text: "ok" };
    if (last.includes("weather")) return { chunks: ["Well, there are lots of things to say about the weather,", " first", " the", " clouds", " and", " then", " rain."], chunkDelay: 400, onChunk: (i) => i === 1 && (ph.st.interrupt = true) };
    return { chunks: ["Your next class is at 11.", " Then lunch."], chunkDelay: 100 };
  });
  const e = await startEngine({ env: { MAUSDROID_BRIDGE_URL: ph.url, MAUSDROID_BRIDGE_TOKEN: "x" } });
  try {
    await useModel(e, m.url);
    await e.call("/api/calls/settings", "PUT", { userName: "Dan" });
    ph.st.heard.push("What's my next class?", "Tell me about the weather");
    const c = (await e.call("/api/calls/start", "POST", {})).data;
    await e.call(`/api/calls/${c.id}/run`, "POST", {});
    await e.until(async () => ph.st.interrupted === 1, "interrupted", 20000);
    ph.st.heard.push("Never mind, bye");
    await e.until(async () => (await e.call(`/api/calls/${c.id}/live`)).data.phase === "ended", "call ended", 20000);
    await e.until(async () => {
      const v = (await e.call("/api/usage-ledger/voice")).data;
      return v.interrupts >= 1 && v.turns >= 2;
    }, "interrupt row and both replies", 10000);

    const v = (await e.call("/api/usage-ledger/voice?days=7")).data;
    const turns = v.recent.filter((r) => r.event === "turn");
    assert.ok(turns.length >= 2, `a row per reply: ${JSON.stringify(v.recent)}`);
    const first = turns.at(-1); // oldest first in time: the class answer
    assert.equal(first.stt, "phone speech service");
    assert.equal(first.tts, "phrase player");
    assert.ok(first.firstTokenMs >= 0 && first.firstTokenMs < 5000, "heard → AI's first words");
    assert.ok(first.tokenToAudioMs >= 180, "includes the phone's 180 ms to first sound");
    assert.ok(first.turnMs >= first.firstTokenMs + 180 + first.beatMs - 50, "whole turn includes the beat before answering");
    assert.ok(first.silenceMs > 0);
    const intr = v.recent.find((r) => r.event === "interrupt");
    assert.equal(intr.interruptMs, 95);
    const stat = Object.fromEntries(v.stats.map((s) => [s.key, s]));
    assert.equal(stat.interruptMs.median, 95);
    assert.equal(stat.tokenToAudioMs.target, 500);
    assert.equal(stat.onsetToPartialMs.measured, false, "needs the newer app");
    assert.equal(v.byStt[0].name, "phone speech service");

    // Numbers only: nothing said is in the ledger file, and AI-call totals don't count voice rows.
    const file = fs.readFileSync(path.join(e.dir, "usage-ledger.json"), "utf8");
    for (const words of ["next class", "weather", "Never mind", "lunch"]) assert.ok(!file.includes(words), `no "${words}" in the ledger`);
    const led = (await e.call("/api/usage-ledger")).data;
    assert.ok(led.recent.every((r) => r.provider), "AI rows only in the token summary");
    assert.equal(led.calls, led.recent.length < 20 ? led.recent.length : led.calls);
  } finally {
    await e.stop();
    m.close();
    ph.close();
  }
});
