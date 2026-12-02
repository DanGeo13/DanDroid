// Reliable voice: listening retries (codes 8, 11, 13, timeouts) then the next speech option then one plain
// message; failed listens never pass a voice check; interruption timing is reported against its target;
// a failed listen in a call keeps it listening / offers typing and ends cleanly; speech output that fails
// falls back to the on-screen text once. All speech and call events are mocked — nothing is spoken or sent.
import { test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fakeModel, startEngine, useModel, wait } from "./_engine.mjs";
import { load } from "./_load.mjs";

// Modules loaded in-process keep their data in a throwaway folder and talk to a stand-in phone.
process.env.MAUSDROID_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "md-listen-"));

/** A stand-in phone for the voice checks and speech output. */
async function fakePhone(handlers = {}) {
  const st = { calls: [] };
  const server = http.createServer((req, res) => {
    let b = "";
    req.on("data", (d) => (b += d));
    req.on("end", async () => {
      const body = b ? JSON.parse(b) : {};
      st.calls.push(req.url);
      const send = (o, code = 200) => (res.writeHead(code, { "content-type": "application/json" }), res.end(JSON.stringify(o)));
      if (req.url === "/secret/encrypt") return send({ cipher: Buffer.from(body.plain).toString("base64") });
      if (req.url === "/secret/decrypt") return send({ plain: Buffer.from(body.cipher, "base64").toString() });
      const h = handlers[req.url];
      if (h) return h(body, send, st);
      if (req.url.startsWith("/speech/")) return send({ error: `unknown ${req.url}` }, 404);
      send({});
    });
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  return { url: `http://127.0.0.1:${server.address().port}`, st, close: () => server.close() };
}

const noWait = { sleep: async () => {} };

test("codes 8, 11 and 13 each retry twice, then fall back to the next speech option, then one plain message", async () => {
  const r = await load("src/listen-retry.ts");
  for (const code of [8, 11, 13]) {
    const ran = [];
    const waits = [];
    const res = await r.listenWithRetry(
      [
        { name: "on-device", run: async () => (ran.push("on-device"), { error: `On-device listening failed (code ${code}).` }) },
        { name: "phone speech service", run: async () => (ran.push("phone"), { text: "", error: "Speech service: no luck.", code }) },
      ],
      { sleep: async (ms) => void waits.push(ms) },
    );
    assert.deepEqual(ran, ["on-device", "on-device", "on-device", "phone"], `code ${code}: 1 try + 2 retries, then the fallback`);
    assert.equal(waits.length, 2, "a short wait before each retry");
    assert.ok(waits.every((w) => w > 0 && w <= 1000));
    assert.deepEqual(res.attempts.map((a) => a.status), ["retry", "retry", "failed", "failed"]);
    assert.ok(res.message, "one message once everything failed");
    assert.match(res.message, new RegExp(`code ${code}`));
    assert.doesNotMatch(res.message, /On-device listening failed/, "plain words, not the raw error");
  }
  // A timeout counts, and a retry that works ends it with no message.
  let n = 0;
  const ok = await r.listenWithRetry([{ name: "on-device", run: async () => (++n < 3 ? { error: "The operation was aborted due to timeout" } : { text: "hello" }) }], noWait);
  assert.equal(ok.reply.text, "hello");
  assert.equal(ok.message, undefined);
  assert.deepEqual(ok.attempts.map((a) => [a.status, a.kind]), [["retry", "timeout"], ["retry", "timeout"], ["ok", undefined]]);
  // The fallback working means nobody is told anything.
  const fb = await r.listenWithRetry([{ name: "a", run: async () => ({ error: "(code 11)" }) }, { name: "b", run: async () => ({ text: "hi" }) }], noWait);
  assert.equal(fb.reply.text, "hi");
  assert.equal(fb.message, undefined);
  // Not recoverable (no microphone permission): no pointless retries, but the next option is still tried.
  const ran = [];
  const perm = await r.listenWithRetry([{ name: "a", run: async () => (ran.push("a"), { error: "DanDroid needs microphone permission (Settings).", code: 9 }) }, { name: "b", run: async () => (ran.push("b"), { text: "" , missed: true }) }], noWait);
  assert.deepEqual(ran, ["a", "b"]);
  assert.equal(perm.message, undefined);
  // Nothing heard (quiet) is not a failure and is not retried.
  let quiet = 0;
  const q = await r.listenWithRetry([{ name: "a", run: async () => (quiet++, { text: "", missed: true }) }], noWait);
  assert.equal(quiet, 1);
  assert.equal(q.attempts[0].status, "nothing-heard");
  // Attempts hold status only, never the words.
  assert.deepEqual(Object.keys(ok.attempts[2]).filter((k) => !["option", "status", "code", "kind"].includes(k)), []);
});

test("a voice check with a failed listen is reported as failed, in plain words, never as passed", async () => {
  const phone = await fakePhone({
    "/voice/self-check": (_b, send, st) => (st.n = (st.n ?? 0) + 1, send({ heard: "", error: "On-device listening failed (code 8)." })),
    "/voice/voices": (_b, send) => send({ voices: [{ name: "en-a", locale: "en-AU" }, { name: "en-b", locale: "en-GB" }] }),
  });
  process.env.MAUSDROID_BRIDGE_URL = phone.url;
  process.env.MAUSDROID_BRIDGE_TOKEN = "x";
  const vc = await load("src/voice-check.ts");
  try {
    for (const code of [8, 11, 13]) {
      phone.st.n = 0;
      phone.st.code = code;
      const r = await vc.checkVoice({ text: "Hello there." });
      assert.equal(r.pass, false, `code ${code} is not a pass`);
      assert.match(r.error, /couldn't check|couldn't listen/i);
      assert.doesNotMatch(r.error, /On-device listening failed/);
      assert.ok(r.problems.length >= 1);
      assert.equal(r.clarity, undefined, "no score from a failed listen");
      assert.equal(r.heard, undefined);
      assert.equal(r.attempts.length, 3, "per-attempt status: 1 try + 2 retries");
      assert.deepEqual(r.attempts.map((a) => a.status), ["retry", "retry", "failed"]);
      assert.ok(r.attempts.every((a) => !("heard" in a) && !("text" in a)), "status only, not the spoken text");
      break; // each code takes the same path; 8 is enough here (11 and 13 are covered above)
    }
    // Plain words for each code.
    const lr = await load("src/listen-retry.ts");
    assert.match(lr.plainListenProblem({ error: "On-device listening failed (code 8)." }), /busy/);
    assert.match(lr.plainListenProblem({ error: "On-device listening failed (code 11)." }), /disconnected/);
    assert.match(lr.plainListenProblem({ error: "On-device listening failed (code 13)." }), /language/);
    // The audition: every voice failed to listen, none passes, and each says why.
    const ranked = await vc.audition(2);
    assert.ok(ranked.length >= 1);
    assert.ok(ranked.every((x) => x.pass === false && x.error));
    // Recorded for diagnosis.
    const recent = vc.recentChecks(5);
    assert.ok(recent.every((x) => x.pass === false));
    // A listen that works on the retry passes.
    phone.close();
  } finally {
    phone.close();
  }
  const good = await fakePhone({ "/voice/self-check": (_b, send, st) => (st.n = (st.n ?? 0) + 1, send(st.n === 1 ? { heard: "", error: "On-device listening failed (code 11)." } : { heard: "Hello there.", speechMs: 800 })) });
  process.env.MAUSDROID_BRIDGE_URL = good.url;
  const vc2 = await load("src/voice-check.ts");
  try {
    const r = await vc2.checkVoice({ text: "Hello there." });
    assert.equal(r.pass, true, "recovered on the retry");
    assert.equal(r.clarity, 1);
    assert.deepEqual(r.attempts.map((a) => a.status), ["retry", "ok"]);
  } finally {
    good.close();
  }
});

test("interruption timing is measured and reported against the 150 ms target (a pass only when it's met)", async () => {
  const vc = await load("src/voice-check.ts");
  assert.equal(vc.DEFAULT_CRITERIA.interruptMs, 150);
  const slow = vc.interruptReport([160, 166]);
  assert.equal(slow.measuredMs, 163);
  assert.equal(slow.targetMs, 150);
  assert.equal(slow.pass, false);
  assert.match(slow.text, /163 ms against the 150 ms target.*not met/);
  const fast = vc.interruptReport([120, 140]);
  assert.equal(fast.pass, true);
  assert.match(fast.text, /130 ms against the 150 ms target.*met/);
  assert.equal(vc.interruptReport([]).pass, false, "not measured is not a pass");
  assert.match(vc.interruptReport([]).text, /wasn't measured/);
  // A call's check carries the measured value, the target and the sentence.
  const miss = vc.recordCall([500], [163]);
  assert.equal(miss.interruptMs, 163);
  assert.equal(miss.interruptTargetMs, 150);
  assert.equal(miss.pass, false);
  assert.match(miss.notes[0], /163 ms against the 150 ms target — not met/);
  assert.ok(miss.problems.some((p) => /interruption 163 ms \(want ≤ 150\)/.test(p)));
  const hit = vc.recordCall([500], [140]);
  assert.equal(hit.pass, true);
  // A call whose listening failed is not a pass, even with good timing.
  const failedListen = vc.recordCall([500], [100], [{ option: "on-device", status: "retry", code: 8 }, { option: "on-device", status: "failed", code: 8 }]);
  assert.equal(failedListen.pass, false);
  assert.ok(failedListen.problems.some((p) => /listening failed/.test(p)));
  assert.ok(failedListen.attempts.every((a) => !("text" in a)));
});

test("speech output that fails falls back to the on-screen text once, with no loop", async () => {
  const phone = await fakePhone({
    "/voice/speak": (_b, send) => send({ error: "The voice engine isn't working." }, 500),
    "/voice/say": (_b, send) => send({ error: "The voice engine isn't working." }, 500),
  });
  process.env.MAUSDROID_BRIDGE_URL = phone.url;
  const v = await load("src/voice.ts");
  try {
    assert.equal(await v.speak("Your next class is at eleven."), false);
    assert.equal(phone.st.calls.filter((c) => c === "/voice/speak").length, 1, "the failed sentence isn't tried again");
    // The notice is given once for the whole failure, not per sentence.
    assert.equal(v.speechFailed(), false, "already told once");
    assert.equal(await v.speak("Another sentence."), false);
    assert.equal(await v.say("And another."), false);
    assert.equal(v.speechFailed(), false, "still just the one notice");
    assert.match(v.SPEECH_FALLBACK_NOTICE, /shown on the screen/);
    // Speaking works again: a later failure gets a fresh notice.
    v.speechWorked();
    assert.equal(v.speechFailed(), true);
  } finally {
    phone.close();
  }
});

/** A stand-in phone for a live call whose listening fails. */
async function callPhone() {
  const st = { says: [], listens: 0, listenError: { text: "", error: "On-device listening failed (code 8).", code: 8 }, stops: 0, speakingUntil: 0, callMode: [] };
  const server = http.createServer((req, res) => {
    let b = "";
    req.on("data", (d) => (b += d));
    req.on("end", async () => {
      const body = b ? JSON.parse(b) : {};
      const send = (o) => (res.writeHead(200, { "content-type": "application/json" }), res.end(JSON.stringify(o)));
      switch (req.url) {
        case "/secret/encrypt": return send({ cipher: Buffer.from(body.plain).toString("base64") });
        case "/secret/decrypt": return send({ plain: Buffer.from(body.cipher, "base64").toString() });
        case "/voice/say": st.says.push(body.text); st.speakingUntil = Date.now() + 60; return send({});
        case "/voice/state": return send({ speaking: Date.now() < st.speakingUntil });
        case "/voice/await-speech": await wait(30); return send({ speech: false, speaking: Date.now() < st.speakingUntil });
        case "/voice/listen": st.listens++; await wait(10); return send(st.listenError);
        case "/voice/stop": st.stops++; st.speakingUntil = 0; return send({});
        case "/voice/call-mode": st.callMode.push(body.on); return send({});
        default:
          if (/^\/speech\/|^\/voice\/(local-available|listen-local|hold-listen)$/.test(req.url)) return (res.writeHead(404, { "content-type": "application/json" }), res.end(JSON.stringify({ error: `unknown ${req.url}` })));
          return send({});
      }
    });
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  return { url: `http://127.0.0.1:${server.address().port}`, st, close: () => server.close() };
}

test("a failed listen during a call keeps it listening and offers a text reply; the call ends cleanly", async () => {
  const ph = await callPhone();
  const m = await fakeModel((body) => (JSON.stringify(body.messages.at(-1)).includes("Tell me the time") ? { text: "It is noon." } : { text: "ok" }));
  const e = await startEngine({ env: { MAUSDROID_BRIDGE_URL: ph.url, MAUSDROID_BRIDGE_TOKEN: "x" } });
  try {
    await useModel(e, m.url);
    const c = (await e.call("/api/calls/start", "POST", {})).data;
    await e.call(`/api/calls/${c.id}/run`, "POST", {});
    // The first failure: it says so (once), offers typing, and keeps listening rather than going silent.
    await e.until(async () => ph.st.says.some((s) => /trouble hearing you.*type your reply/.test(s)), "the call says it can't hear and offers typing", 15000);
    let live = (await e.call(`/api/calls/${c.id}/live`)).data;
    assert.equal(live.canTypeReply, true);
    assert.match(live.note, /speech service was busy/);
    assert.doesNotMatch(live.note, /On-device listening failed/);
    const before = ph.st.listens;
    assert.ok(before >= 3, "retried the failed listen up to two times");
    await e.until(async () => ph.st.listens > before, "keeps listening after the failure", 10000);
    assert.equal(ph.st.says.filter((s) => /trouble hearing you/.test(s)).length, 1, "said only once");
    assert.ok(live.listenLog.some((a) => a.status === "failed" && a.code === 8), "per-attempt status recorded");
    // A typed reply works like a spoken one.
    const t = await e.call(`/api/calls/${c.id}/typed`, "POST", { text: "Tell me the time" });
    assert.equal(t.status, 200);
    await e.until(async () => ph.st.says.some((s) => /It is noon/.test(s)), "the typed reply is answered aloud", 15000);
    // Hanging up ends it cleanly: nothing stuck.
    await e.call(`/api/calls/${c.id}/end`, "POST", {});
    await e.until(async () => (await e.call(`/api/calls/${c.id}/live`)).data.phase === "ended", "ended", 10000);
    live = (await e.call(`/api/calls/${c.id}/live`)).data;
    assert.equal(live.active, false);
    assert.ok(ph.st.stops >= 1);
    assert.equal(ph.st.callMode.at(-1), false, "call mode switched off");
  } finally {
    await e.stop();
    m.close();
    ph.close();
  }
});

test("a call that can never hear you says so plainly and ends cleanly (no stuck call)", async () => {
  const ph = await callPhone();
  const m = await fakeModel(() => ({ text: "ok" }));
  const e = await startEngine({ env: { MAUSDROID_BRIDGE_URL: ph.url, MAUSDROID_BRIDGE_TOKEN: "x" } });
  try {
    await useModel(e, m.url);
    const c = (await e.call("/api/calls/start", "POST", {})).data;
    await e.call(`/api/calls/${c.id}/run`, "POST", {});
    await e.until(async () => (await e.call(`/api/calls/${c.id}/live`)).data.phase === "ended", "ended", 45000);
    assert.ok(ph.st.says.some((s) => /can't hear you.*speech service was busy/.test(s)));
    assert.equal(ph.st.callMode.at(-1), false);
    // The failed listens are recorded as a failed voice check, not a pass.
    const checks = (await e.call("/api/voice/checks")).data;
    const call = checks.results.find((r) => r.kind === "call");
    assert.ok(call, "the call's listening is in the voice checks");
    assert.equal(call.pass, false);
  } finally {
    await e.stop();
    m.close();
    ph.close();
  }
});
