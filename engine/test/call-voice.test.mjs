// Live calls with the phrase player (Phonon through the phone's voice engine):
// delivery cues as playback metadata, the beat before answering, waiting
// out an unfinished thought, hands-free interruption with a microphone
// pre-roll, and "hold on a sec" with per-bot resume by name (side talk
// never reaches the transcript or any AI).
import { test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { fakeModel, startEngine, useModel, wait } from "./_engine.mjs";
import { load } from "./_load.mjs";

test("cues, turn-end, beat, hold and wake words", async () => {
  const s = await load("src/speech-style.ts");
  // Cues become playback items; the spoken words and transcript never contain them.
  assert.deepEqual(s.planPhrase("{faster}Right, let's go. {pause 400}{react mm-hmm} {lower}Then the rest."), [
    { kind: "speech", text: "Right, let's go.", rate: 1.08 },
    { kind: "pause", ms: 400 },
    { kind: "clip", name: "mm-hmm" },
    { kind: "speech", text: "Then the rest.", rate: 1.08, pitch: 0.95 },
  ]);
  assert.deepEqual(s.planPhrase("{slower}{higher}Careful now."), [{ kind: "speech", text: "Careful now.", rate: 0.92, pitch: 1.05 }]);
  assert.deepEqual(s.planPhrase("{rate 9}{pitch 0.1}Clamped."), [{ kind: "speech", text: "Clamped.", rate: 1.25, pitch: 0.85 }]);
  // Each phrase starts normal again.
  assert.deepEqual(s.planPhrase("Plain phrase."), [{ kind: "speech", text: "Plain phrase." }]);
  // Broken or unknown cues: normal speech, cue text never spoken.
  assert.deepEqual(s.planPhrase("{shout}Hello {pause abc}there {react giggle}friend."), [{ kind: "speech", text: "Hello there friend." }]);
  assert.equal(s.stripCues("It's at 3:15 {pause 300} in room 4. {faster}Bring the form"), "It's at 3:15 in room 4. Bring the form");
  assert.equal(s.stripCues("Half a cue {pau"), "Half a cue");
  // Expressive sounds, Sophon-style: {laugh} {chuckle} {sigh} {breath}, and tags other models write.
  assert.deepEqual(s.planPhrase("That's brilliant {laugh} honestly."), [{ kind: "speech", text: "That's brilliant" }, { kind: "clip", name: "laugh" }, { kind: "speech", text: "honestly." }]);
  assert.deepEqual(s.planPhrase("{sigh}Okay, the bad news."), [{ kind: "clip", name: "sigh" }, { kind: "speech", text: "Okay, the bad news." }]);
  assert.deepEqual(s.planPhrase("Well [laughs] that's one way. <sigh> *chuckles*").map((i) => i.kind === "clip" ? i.name : i.kind), ["speech", "laugh", "speech", "sigh", "chuckle"]);
  assert.equal(s.stripCues("Well [laughs] that's one way. {breath}"), "Well that's one way.");
  // Turn-end.
  for (const t of ["The other thing is…", "and then I went to the", "So I was thinking, um", "I need you to,"]) assert.equal(s.turnFinished(t), false, t);
  for (const t of ["What's my next class?", "Book it for Friday.", "Thanks", "no"]) assert.equal(s.turnFinished(t), true, t);
  // The beat: quick for a quick exchange, more room when reflective.
  assert.ok(s.beatMs("yes") >= 200 && s.beatMs("yes") <= 250);
  assert.ok(s.beatMs("what time is it?") >= 200 && s.beatMs("what time is it?") <= 350);
  assert.ok(s.beatMs("why do you think I should change jobs?") > 350);
  // Hold requests.
  for (const t of ["Hold on a sec", "hang on", "Wait a second please", "one moment", "hold on, Maus", "give me a minute"]) assert.ok(s.isHoldRequest(t), t);
  for (const t of ["hold on to the tickets for me", "wait until Friday to book it", "I can't wait for the holidays"]) assert.ok(!s.isHoldRequest(t), t);
  // Wake by the held bot's own name only.
  assert.deepEqual(s.wakeFrom("Maus", "Maus"), { action: "wake" });
  assert.deepEqual(s.wakeFrom("Maus, continue", "Maus"), { action: "continue" });
  assert.deepEqual(s.wakeFrom("hey maus carry on", "Maus"), { action: "continue" });
  assert.deepEqual(s.wakeFrom("Maus, what's on tomorrow?", "Maus"), { action: "ask", question: "what's on tomorrow?" });
  assert.equal(s.wakeFrom("Researcher, continue", "Maus"), null);
  assert.equal(s.wakeFrom("I told Maus about it", "Maus"), null);
  assert.equal(s.wakeFrom("Mausoleum tour", "Maus"), null);
  const cs = await load("src/call-session.ts");
  const ph = [{ seq: 0, text: "First sentence." }, { seq: 1, text: "Then a longer one," }, { seq: 2, text: "which keeps going" }, { seq: 3, text: "to here." }];
  assert.equal(cs.sentenceStart(ph, 2), 1, "continue starts the interrupted sentence again");
  assert.equal(cs.sentenceStart(ph, 0), 0);
  assert.equal(cs.sentenceStart(ph, 3), 1);
});

/** A stand-in phone with the phrase player: 150 ms per item, scripted listening. */
async function newPhone() {
  const st = { enq: [], heard: [], holdHeard: [], listens: [], stops: 0, speakingUntil: 0, current: null, interruptAt: null, interrupted: 0, sayCalls: 0 };
  const server = http.createServer((req, res) => {
    let b = "";
    req.on("data", (d) => (b += d));
    req.on("end", async () => {
      const body = b ? JSON.parse(b) : {};
      const send = (o) => (res.writeHead(200, { "content-type": "application/json" }), res.end(JSON.stringify(o)));
      const speaking = () => Date.now() < st.speakingUntil;
      switch (req.url) {
        case "/secret/encrypt": return send({ cipher: Buffer.from(body.plain).toString("base64") });
        case "/secret/decrypt": return send({ plain: Buffer.from(body.cipher, "base64").toString() });
        case "/speech/enqueue": {
          // The first request of a burst can be slow to arrive (a busy phone): order must still hold.
          if (st.slowFirst && !st.slowDone && body.turn?.startsWith("callturn")) { st.slowDone = true; await wait(150); }
          if (body.flush) st.speakingUntil = 0;
          st.enq.push({ ...body, at: Date.now() });
          st.speakingUntil = Math.max(Date.now(), st.speakingUntil) + 150 * body.items.length;
          const last = body.items.at(-1);
          st.current = body.turn ? { turn: body.turn, seq: last?.seq ?? 0 } : null;
          return send({ queued: body.items.length });
        }
        case "/speech/stop": { st.stops++; const was = speaking() ? st.current : st.lastStopped ?? null; st.speakingUntil = 0; if (was) st.lastStopped = was; return send({ stopped: st.lastStopped ?? null, fraction: st.fraction ?? 1 }); }
        case "/speech/hold": { st.holds = (st.holds ?? 0) + 1; if (speaking()) { st.left = st.speakingUntil - Date.now(); st.speakingUntil = 0; } return send({ stopped: st.left ? st.current : null, fraction: 0.5 }); }
        case "/speech/release": (st.releases ??= []).push(Boolean(body.falseAlarm)); if (st.left) st.speakingUntil = Date.now() + st.left; st.left = 0; return send({});
        case "/speech/clear-stopped": st.lastStopped = null; return send({});
        case "/speech/state": return send({ speaking: speaking(), current: speaking() ? st.current : null, lastStopped: st.lastStopped ?? null, firstAudioMs: 140, ...(st.canHold ? { canHold: true, out: { through: "loudspeaker", volume: 70 } } : {}) });
        case "/speech/warm": return send({});
        case "/voice/say": st.sayCalls++; return send({});
        case "/voice/speak": (st.plainSpeak ??= []).push(body); return send({});
        case "/voice/state": return send({ speaking: speaking() });
        case "/voice/local-available": return send({ onDevice: !st.noLocal });
        case "/voice/await-speech": {
          await wait(30);
          if (st.sound?.(speaking())) { st.sound = null; return send({ speech: true, speaking: speaking() }); }
          if (st.interruptAt && st.interruptAt() && speaking()) {
            st.interruptAt = null;
            st.interrupted++;
            st.lastStopped = st.current; // the phone stops at once and remembers where
            st.speakingUntil = 0;
            return send({ speech: true, speaking: false });
          }
          if (st.tooSoft) return send({ speech: false, speaking: speaking() });
          // Idle with words queued: you've started talking.
          if (!speaking() && st.heard.length && !body.bargeIn) return send({ speech: true, speaking: false });
          return send({ speech: false, speaking: speaking() });
        }
        case "/voice/listen":
        case "/voice/listen-local": {
          if (st.blocked) { st.listens.push({ route: req.url }); return send({ text: "", error: "Your phone is blocking the microphone.", blocked: true }); }
          const next = st.heard.shift();
          st.listens.push({ dictate: body.dictate, route: req.url, preroll: body.prerollMs ?? 0, text: next, service: body.service, backchannel: body.backchannel, engine: body.engine, listenEngine: body.listenEngine });
          await wait(next === undefined ? 300 : 20);
          return send(next === undefined ? { text: "", missed: true } : { text: next });
        }
        case "/voice/hold-listen": {
          st.holdListens = (st.holdListens ?? 0) + 1;
          // Like the phone: on-device only, and only words containing the held bot's name come back.
          await wait(20);
          const next = st.holdHeard.shift();
          if (next === undefined) { await wait(200); return send({ text: "" }); }
          return send({ text: new RegExp(`(^|\\W)${body.name}(\\W|$)`, "i").test(next) ? next : "" });
        }
        case "/local-voice/status": return send({ library: true, listenReady: Boolean(st.ears), models: [], engines: [], download: null });
        case "/voice/level": return send({ level: -40, speaking: speaking() });
        case "/voice/lend-mic": (st.lent ??= []).push(body.ms); return send({});
        default: return send({});
      }
    });
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  return { url: `http://127.0.0.1:${server.address().port}`, st, close: () => server.close() };
}

async function callWith(script, env = {}) {
  const ph = await newPhone();
  const asked = [];
  const m = await fakeModel((body) => {
    const last = JSON.stringify(body.messages.at(-1));
    if (!last.includes("phone call with Dan")) return { text: "ok" };
    asked.push(last);
    return script(last, ph);
  });
  const e = await startEngine({ env: { MAUSDROID_BRIDGE_URL: ph.url, MAUSDROID_BRIDGE_TOKEN: "x", ...env } });
  await useModel(e, m.url);
  await e.call("/api/calls/settings", "PUT", { userName: "Dan" });
  await e.call("/api/settings/voice", "PUT", { ttsEngine: "ai.gradium.phonon.tts", voiceName: "alba", pitch: 1 });
  const done = async () => {
    if (process.env.DEBUG_CALL) {
      const calls = (await e.call("/api/calls")).data;
      const lv = (await e.call("/api/calls")).data;
      console.log("CALLS", JSON.stringify(lv).slice(0, 600));
      console.log("LISTENS", JSON.stringify(ph.st.listens), "\nENQ", JSON.stringify(ph.st.enq.map((q) => [q.turn, q.flush, q.items.map((i) => i.text ?? i.kind)])), "\nINTERRUPTED", ph.st.interrupted, "\nASKED", asked.length, "\nLOG", e.log().slice(-1500));
    }
    await e.stop();
    m.close();
    ph.close();
  };
  return { ph, m, e, asked, done };
}

const live = async (e, id) => (await e.call(`/api/calls/${id}/live`)).data;

test("call: cues are playback-only, beat before speaking, unfinished thoughts wait", async () => {
  const { ph, e, asked, done } = await callWith((last) => {
    if (last.includes("other thing")) return { chunks: ["{faster}Sure thing.", " {pause 300}It's at 3:15", " in room 4.", " {react mm-hmm}"], chunkDelay: 60 };
    return { text: "ok" };
  });
  try {
    ph.st.heard.push("I need the room, and the other thing is…", "when does the exam start?");
    const c = (await e.call("/api/calls/start", "POST", {})).data;
    await e.call(`/api/calls/${c.id}/run`, "POST", {});
    await e.until(async () => ph.st.enq.some((q) => q.turn?.startsWith("callturn") && q.items.some((i) => i.kind === "clip")), "reply queued", 15000);
    // A short thought (8 words) gets no "mm-hmm" while it waits — those are kept for long ones.
    assert.ok(!ph.st.enq.some((q) => q.turn === "nod"));
    const l = await live(e, c.id);
    // The trailing thought was waited for and joined.
    const mine = l.lines.filter((x) => x.who === "you").map((x) => x.text);
    assert.deepEqual(mine, ["I need the room, and the other thing is… when does the exam start?"]);
    assert.equal(asked.length, 1, "one request to the AI, after the thought was finished");
    // Transcript has no cues; the phone got them as items.
    const said = l.lines.filter((x) => x.who === "maus").at(-1).text;
    assert.equal(said, "Sure thing. It's at 3:15 in room 4.");
    const turnItems = ph.st.enq.filter((q) => q.turn?.startsWith("callturn")).flatMap((q) => q.items);
    assert.deepEqual(turnItems.map((i) => i.kind), ["pause", "speech", "pause", "speech", "clip"]);
    assert.equal(turnItems[3].text, "It's at three fifteen in room four.");
    assert.equal(turnItems[3].rate, undefined, "next phrase back to normal speed");
    assert.equal(turnItems[1].rate, 1.08);
    assert.equal(turnItems[1].text, "Sure thing.");
    assert.ok(!turnItems.some((i) => i.kind === "speech" && /[{}]/.test(i.text)));
    // The beat: a short silence in front of the first phrase (prepared meanwhile), within the expected range.
    assert.ok(turnItems[0].ms > 0 && turnItems[0].ms <= 400, `beat ${turnItems[0].ms} ms`);
    // The voice chosen in Settings (Phonon) is used.
    assert.equal(ph.st.enq.at(-1).engine, "ai.gradium.phonon.tts");
    assert.equal(ph.st.sayCalls, 0, "everything goes through the phrase player");
    // Spoken-style rules and cue guide went to the AI with the turn.
    assert.match(asked[0], /natural contractions/);
    assert.match(asked[0], /pause 300/);
  } finally {
    await done();
  }
});

test("call: talking over Maus stops it, keeps your first word, drops the stale reply", async () => {
  const { ph, e, asked, done } = await callWith((last, p) => {
    if (last.includes("book Friday")) return { text: "Fine, Friday then." };
    if (last.includes("weather")) return { chunks: ["Well, the weather is a long story.", " First the clouds.", " Then the wind.", " Then the rain.", " Then more."], chunkDelay: 250, onChunk: (i) => i === 1 && (p.st.interruptAt = () => true) };
    return { text: "Fine, Friday then." };
  });
  try {
    ph.st.heard.push("Tell me about the weather", "Actually, book Friday.");
    const c = (await e.call("/api/calls/start", "POST", {})).data;
    await e.call(`/api/calls/${c.id}/run`, "POST", {});
    await e.until(async () => (await live(e, c.id)).lines.some((x) => x.who === "maus" && /Friday then/.test(x.text)), "answered the new request", 15000);
    assert.equal(ph.st.interrupted, 1);
    const after = ph.st.listens.find((x) => x.text === "Actually, book Friday.");
    assert.equal(after.route, "/voice/listen-local", "on-device listening right after the interruption");
    assert.equal(ph.st.listens[0].route, "/voice/listen-local", "every turn listens on the phone itself when it can (no default speech app, no beeps)");
    assert.equal(after.preroll, 500, "with half a second of pre-roll so the first word is kept");
    // The rest of the weather answer never reached the phone after the interruption.
    const weatherTurn = ph.st.enq.find((q) => q.items.some((i) => /weather is a long story/.test(i.text ?? ""))).turn;
    const lastWeather = ph.st.enq.filter((q) => q.turn === weatherTurn).at(-1).at;
    const reqAt = Date.now();
    assert.ok(!ph.st.enq.some((q) => q.turn === weatherTurn && q.items.some((i) => /Then more/.test(i.text ?? ""))), "stale chunks dropped");
    assert.ok(lastWeather < reqAt);
    assert.ok(ph.st.stops >= 1, "queued audio cleared");
    const l = await live(e, c.id);
    assert.ok(l.lines.find((x) => /weather is a long story/.test(x.text)).interrupted);
    assert.equal(asked.length, 2);
    // Playback-aware: the AI was told what was actually heard, and what wasn't.
    assert.match(asked[1], /They heard: \\"Well, the weather is a long story\./);
    assert.doesNotMatch(asked[1], /They heard: \\"[^\\]*Then more/, "only what was really heard");
  } finally {
    await done();
  }
});

test("call: hold on, side talk stays private, another bot's name doesn't wake it, its name + continue resumes the sentence", async () => {
  const { ph, e, asked, done } = await callWith((last, p) => {
    // Interrupted while the Tuesday sentence (phrase 1) is playing.
    if (last.includes("timetable")) return { chunks: ["Monday is maths.", " Tuesday is a long day,", " with science first", " and then sport.", " Wednesday is short.", " Thursday is sport."], chunkDelay: 200, onChunk: (i) => i === 1 && (p.st.interruptAt = () => p.st.current?.seq === 1) };
    return { text: "ok" };
  });
  try {
    const bots = (await e.call("/api/state")).data.bots;
    assert.ok(bots.length >= 2, "two bots configured");
    ph.st.heard.push("Read me my timetable", "hold on a sec");
    // While on hold: side talk, the other bot's name, then Maus + continue.
    ph.st.holdHeard.push("Yeah I'll be there in five, tell Mum", "Researcher, continue", "", "Main, continue");
    const c = (await e.call("/api/calls/start", "POST", {})).data;
    await e.call(`/api/calls/${c.id}/run`, "POST", {});
    // On hold (it can pass quickly): seen as the phase or as the hold reply.
    await e.until(async () => { const x = await live(e, c.id); return x.phase === "on-hold" || x.lines.some((y) => /take your time/i.test(y.text)); }, "on hold", 15000);
    const askedOnHold = asked.length;
    await e.until(async () => ph.st.enq.some((q) => q.flush && q.items.some((i) => /Tuesday is a long day/.test(i.text ?? "")) && q.turn?.startsWith("callturn")), "resumed", 15000);
    const resumed = ph.st.enq.find((q) => q.flush && q.turn?.startsWith("callturn") && q.items.some((i) => /Tuesday/.test(i.text ?? "")));
    // From the start of the interrupted sentence ("Tuesday is a long day, with science first…"), not "Monday".
    assert.equal(resumed.items[0].text, "Tuesday is a long day, with science first and then sport.");
    assert.ok(!resumed.items.some((i) => /Monday/.test(i.text ?? "")));
    const l = await live(e, c.id);
    const text = JSON.stringify(l.lines);
    assert.ok(!/tell Mum/.test(text), "side talk never in the transcript");
    assert.ok(!/Researcher, continue/.test(text), "another bot's name stays on hold, not shown");
    assert.ok(/Main, continue/.test(text));
    assert.equal(asked.length, askedOnHold, "nothing sent to the AI while on hold or to resume");
    assert.ok(!asked.some((a) => /tell Mum/.test(a)));
  } finally {
    await done();
  }
});

test("call: on hold, the bot's name + a new question starts a new turn and drops the old reply", async () => {
  const { ph, e, asked, done } = await callWith((last, p) => {
    if (last.includes("timetable")) return { chunks: ["Monday is maths.", " Tuesday is science.", " Wednesday is art.", " Thursday is sport."], chunkDelay: 250, onChunk: (i) => i === 1 && (p.st.interruptAt = () => true) };
    if (last.includes("lunch")) return { text: "Lunch is at 12:40." };
    return { text: "ok" };
  });
  try {
    ph.st.heard.push("Read me my timetable", "hang on");
    ph.st.holdHeard.push("Main, when is lunch?");
    const c = (await e.call("/api/calls/start", "POST", {})).data;
    await e.call(`/api/calls/${c.id}/run`, "POST", {});
    await e.until(async () => (await live(e, c.id)).lines.some((x) => /12:40/.test(x.text)), "new answer", 15000);
    assert.ok(asked.at(-1).includes("when is lunch?"));
    assert.ok(!ph.st.enq.some((q) => q.items.some((i) => /Thursday is sport/.test(i.text ?? ""))), "the rest of the old reply was dropped");
  } finally {
    await done();
  }
});

test("call: the name alone wakes it; then 'continue' resumes", async () => {
  const { ph, e, asked, done } = await callWith((last, p) => {
    if (last.includes("timetable")) return { chunks: ["Monday is maths.", " Tuesday is science.", " Wednesday is art."], chunkDelay: 250, onChunk: (i) => i === 1 && (p.st.interruptAt = () => true) };
    return { text: "ok" };
  });
  try {
    ph.st.heard.push("Read me my timetable", "one moment please", "continue");
    ph.st.holdHeard.push("Main");
    const c = (await e.call("/api/calls/start", "POST", {})).data;
    await e.call(`/api/calls/${c.id}/run`, "POST", {});
    await e.until(async () => ph.st.enq.some((q) => q.flush && q.turn?.startsWith("callturn") && q.items.some((i) => /Tuesday is science/.test(i.text ?? ""))), "resumed after wake", 15000);
    assert.ok((await live(e, c.id)).lines.some((x) => x.who === "maus" && x.text === "Yes?"));
    assert.equal(asked.length, 1, "no new AI request for continue");
  } finally {
    await done();
  }
});

test("settings: natural speech switches; read-aloud and voice chats use the phrase player; instructions stay out of the chat", async () => {
  const { ph, e, m, done } = await callWith(() => ({ text: "ok" }));
  try {
    const st0 = (await e.call("/api/settings")).data;
    assert.equal(st0.voice.speech, undefined, "defaults: everything on");
    // Read aloud (Test voice / replies): phrases with cues through the player, in the chosen engine.
    await e.call("/api/voice/speak", "POST", { text: "Hi! {pause 250}This is how your bots sound now. {react mm-hmm}" });
    const q = ph.st.enq.at(-1);
    assert.deepEqual(q.items.map((i) => i.kind), ["speech", "pause", "speech", "clip"]);
    assert.equal(q.engine, "ai.gradium.phonon.tts");
    assert.ok(!q.items.some((i) => /[{}]/.test(i.text ?? "")));
    // Compare voices: the sample plays in the chosen engine, with expressive sounds.
    await e.call("/api/voice/sample", "POST", { engine: "org.example.kokoro" });
    const sample = ph.st.enq.at(-1);
    assert.equal(sample.engine, "org.example.kokoro");
    assert.ok(sample.items.some((i) => i.kind === "clip" && i.name === "chuckle"));
    // Listening sounds off: no clip.
    await e.call("/api/settings/voice", "PUT", { speech: { reactions: false } });
    await e.call("/api/voice/speak", "POST", { text: "Sure. {react mm-hmm}" });
    assert.ok(!ph.st.enq.at(-1).items.some((i) => i.kind === "clip"));
    // Natural delivery off: the plain voice as before, cues never spoken.
    await e.call("/api/settings/voice", "PUT", { speech: { natural: false } });
    const before = ph.st.enq.length;
    await e.call("/api/voice/speak", "POST", { text: "Plain {pause 300}speech." });
    assert.equal(ph.st.enq.length, before);
    assert.equal(ph.st.plainSpeak.at(-1).text, "Plain speech.");
    const saved = (await e.call("/api/settings")).data.voice.speech;
    assert.equal(saved.natural, false);
    assert.equal(saved.reactions, false);
    await e.call("/api/settings/voice", "PUT", { speech: { natural: true, reactions: true, beat: "quick" } });
    assert.equal((await e.call("/api/settings")).data.voice.speech.beat, "quick");
    // A voice chat: the spoken-style guidance goes to the AI, not into your chat bubble.
    const maus = (await e.call("/api/state")).data.bots.find((b) => b.name === "Main");
    await e.call(`/api/bots/${maus.id}/voice`, "POST", { text: "what's on today" });
    const msgs = (await e.call(`/api/bots/${maus.id}/messages`)).data;
    const mine = msgs.filter((m) => m.role === "user").at(-1);
    assert.equal(mine.text, "what's on today", "nothing extra shown in the chat");
    const sent = await e.until(async () => m.seen.find((b) => JSON.stringify(b.messages.at(-1)).includes("what's on today")), "sent to the AI");
    assert.match(JSON.stringify(sent.messages.at(-1)), /natural contractions/, "the AI gets the spoken-style guidance");
  } finally {
    await done();
  }
});

test("call: with voice hold off, 'hold on' is just a question", async () => {
  const { ph, e, asked, done } = await callWith((last) => (last.includes("hold on") ? { text: "Sure, I'm here." } : { text: "ok" }));
  try {
    await e.call("/api/settings/voice", "PUT", { speech: { holdByVoice: false }, recognizer: "com.google.android.googlequicksearchbox/com.google.android.voicesearch.serviceapi.GoogleRecognitionService" });
    ph.st.noLocal = true; // a phone without on-device recognition
    ph.st.heard.push("hold on a sec");
    const c = (await e.call("/api/calls/start", "POST", {})).data;
    await e.call(`/api/calls/${c.id}/run`, "POST", {});
    await e.until(async () => asked.length === 1, "asked the AI", 15000);
    assert.notEqual((await live(e, c.id)).phase, "on-hold");
    // The speech service chosen in Settings is the one asked to listen (not the phone's default, e.g. Grok).
    assert.equal(ph.st.listens[0].route, "/voice/listen");
    assert.match(ph.st.listens[0].service, /^com\.google\.android\.googlequicksearchbox\//);
  } finally {
    await done();
  }
});

test("methodology: interruption intent, what was heard, patience, corrections, early start", async () => {
  const s = await load("src/speech-style.ts");
  for (const t of ["yeah", "Mm-hmm.", "uh huh", "go on", "right, okay", "yep yep"]) assert.equal(s.interruptionKind(t), "backchannel", t);
  for (const t of ["Wait, wait, wait.", "stop", "no no", "hang on"]) assert.equal(s.interruptionKind(t), "yield", t);
  for (const t of ["cancel that", "Never mind.", "forget it"]) assert.equal(s.interruptionKind(t), "cancel", t);
  for (const t of ["Under $300, please", "Actually, no, make it Friday."]) assert.equal(s.interruptionKind(t), "content", t);
  assert.ok(!s.isHoldRequest("Wait, wait, wait."), "wait wait means stop and listen, not hold");
  assert.ok(s.isHoldRequest("hang on a sec"));
  assert.equal(s.turnFinished("Actually, no, make it Friday."), true);
  assert.equal(s.turnFinished("Can you organise my"), false);
  assert.equal(s.turnFinished("I was thinking, umm..."), false);
  const ph = [{ seq: 0, text: "The best card is the 4070." }, { seq: 1, text: "It costs about eight hundred dollars and runs cool." }];
  assert.deepEqual(s.heardText(ph, { seq: 1, fraction: 0.5 }), { heard: "The best card is the 4070. It costs about eight hundred", unheard: "dollars and runs cool." });
  assert.deepEqual([s.silenceFor("quick"), s.silenceFor("normal"), s.silenceFor("relaxed")], [450, 700, 1000]);
  assert.equal(s.toolWords("composio__GOOGLECALENDAR_EVENTS_LIST"), "checking your calendar");
  const c = new s.SpeechChunker();
  assert.deepEqual(c.push("So the main thing to remember about"), []);
  // The first words before any punctuation; the last word waits until it's complete (more letters may follow).
  assert.equal(c.early(), "So the main thing to remember");
});

test("call: 'yeah' while it talks carries on (no new AI request); 'wait, wait' stops and listens", async () => {
  const { ph, e, asked, done } = await callWith((last, p) => {
    if (last.includes("timetable")) return { chunks: ["Monday is maths.", " Tuesday is science.", " Wednesday is art.", " Thursday is sport."], chunkDelay: 220, onChunk: (i) => i === 1 && (p.st.interruptAt = () => p.st.current?.seq === 1) };
    if (last.includes("Friday")) return { text: "Friday is a free day." };
    return { text: "ok" };
  });
  try {
    ph.st.heard.push("Read me my timetable", "yeah");
    const c = (await e.call("/api/calls/start", "POST", {})).data;
    await e.call(`/api/calls/${c.id}/run`, "POST", {});
    await e.until(async () => ph.st.enq.some((q) => q.flush && q.turn?.startsWith("callturn") && q.items.some((i) => /Tuesday is science/.test(i.text ?? ""))), "carried on after 'yeah'", 15000);
    assert.equal(asked.length, 1, "a backchannel isn't a new request");
    assert.ok(!(await live(e, c.id)).lines.some((x) => x.who === "you" && x.text === "yeah"), "not added as a request");
    // "Wait, wait, wait": stop and listen (no hold, no AI); what they say next gets the context.
    ph.st.interruptAt = () => true;
    ph.st.heard.push("Wait, wait, wait.", "What about Friday?");
    await e.until(async () => asked.length === 2, "next request", 15000);
    assert.notEqual((await live(e, c.id)).phase, "on-hold");
    assert.match(asked[1], /What about Friday\?/);
    assert.match(asked[1], /You were interrupted mid-reply/);
  } finally {
    await done();
  }
});

test("call: a slow job says 'let me check', keeps working when you talk, gives progress, and 'cancel that' stops it", async () => {
  const { ph, e, asked, done } = await callWith((last) => {
    if (last.includes("monitor")) return { text: "The best monitor is the Dell.", delay: 6000 };
    if (last.includes("GPU")) return { text: "The best one under $300 is the 4060.", delay: 4500 };
    if (last.includes("$300")) return { text: "Got it, under $300." };
    return { text: "ok" };
  }, { MAUSDROID_CALL_PROGRESS_MS: "1500" });
  try {
    ph.st.heard.push("Find me a good GPU");
    const c = (await e.call("/api/calls/start", "POST", {})).data;
    await e.call(`/api/calls/${c.id}/run`, "POST", {});
    await e.until(async () => (await live(e, c.id)).lines.some((x) => x.who === "maus" && /check|look|On it/i.test(x.text)), "acknowledged quickly", 8000);
    await e.until(async () => (await live(e, c.id)).lines.some((x) => x.who === "maus" && /^Still /.test(x.text)), "a progress update", 8000);
    // You talk while it works: the job isn't cancelled; your words go with the context.
    ph.st.interruptAt = () => true;
    ph.st.speakingUntil = Date.now() + 2000;
    ph.st.heard.push("Under $300, please");
    await e.until(async () => asked.length === 2, "your update was passed on", 15000);
    assert.match(asked[1], /still working in the background on: \\"Find me a good GPU\\"/);
    await e.until(async () => (await live(e, c.id)).lines.some((x) => /4060/.test(x.text)), "the job's answer still came", 15000);
    // "Cancel that" while a job runs: it's stopped and its answer never comes.
    ph.st.heard.push("And a monitor too");
    await e.until(async () => asked.length === 3, "monitor job", 15000);
    await e.until(async () => (await live(e, c.id)).lines.filter((x) => x.who === "maus" && /check|look|On it/i.test(x.text)).length >= 2, "acknowledged", 8000);
    ph.st.interruptAt = () => true;
    ph.st.speakingUntil = Date.now() + 2000;
    ph.st.heard.push("cancel that");
    await e.until(async () => (await live(e, c.id)).lines.some((x) => x.text === "Okay, I've stopped that."), "stopped", 15000);
    await wait(6500);
    assert.ok(!(await live(e, c.id)).lines.some((x) => /Dell/.test(x.text)), "the cancelled job's answer never came");
    assert.equal(asked.length, 3, "cancel isn't sent to the AI");
  } finally {
    await done();
  }
});

test("speech reaches the phone in order even when a request is slow; emotional tone cues; human style for every bot; call any bot", async () => {
  const s = await load("src/speech-style.ts");
  assert.deepEqual(s.planPhrase("{excited}We got it!"), [{ kind: "speech", text: "We got it!", rate: 1.1, pitch: 1.07 }]);
  assert.deepEqual(s.planPhrase("{gentle}I'm sorry, that's hard."), [{ kind: "speech", text: "I'm sorry, that's hard.", rate: 0.93, pitch: 0.97 }]);
  assert.match(s.HUMAN_STYLE, /silently check your first instinct/);
  const { ph, e, m, done } = await callWith((last) => (last.includes("long one") ? { chunks: ["One two three four five six seven", " eight. Then nine.", " And ten."], chunkDelay: 5 } : { text: "ok" }));
  try {
    ph.st.slowFirst = true;
    ph.st.heard.push("give me a long one");
    const c = (await e.call("/api/calls/start", "POST", {})).data;
    await e.call(`/api/calls/${c.id}/run`, "POST", {});
    await e.until(async () => ph.st.enq.some((q) => q.items.some((i) => /ten/.test(i.text ?? ""))), "all spoken", 15000);
    const said = ph.st.enq.filter((q) => q.turn?.startsWith("callturn")).flatMap((q) => q.items.filter((i) => i.kind === "speech").map((i) => i.text)).join(" ");
    assert.match(said, /^One two three four five six seven eight\. Then nine\. And ten\.$|^One two three four five six seven eight\. Then nine\.\s+And ten\.$/, `in order: ${said}`);
    await e.call(`/api/calls/${c.id}/end`, "POST", {});
    // Every bot gets the human style in its instructions.
    const bots = (await e.call("/api/state")).data.bots;
    const researcher = bots.find((b) => b.name !== "Main" && !b.hidden);
    await e.call(`/api/bots/${researcher.id}/messages`, "POST", { text: "hello there" });
    const req = await e.until(async () => m.seen.find((b) => JSON.stringify(b.messages).includes("hello there")), "researcher asked");
    assert.match(JSON.stringify(req), /silently check your first instinct/);
    // Calls with any bot, from its chat.
    const c2 = (await e.call("/api/calls/start", "POST", { botId: researcher.id })).data;
    assert.equal(c2.botId, researcher.id);
    await e.call(`/api/calls/${c2.id}/end`, "POST", {});
  } finally {
    await done();
  }
});

test("protoVoice / talk-normal / sustained-presence: tool preamble, micro-ack, backchannels while you talk, written rules", async () => {
  const s = await load("src/speech-style.ts");
  assert.match(s.HUMAN_STYLE, /Don't restate their question/);
  assert.match(s.HUMAN_STYLE, /Don't end with offer menus/);
  assert.match(s.HUMAN_STYLE, /Don't loop on "I'm here"/);
  assert.match(s.HUMAN_STYLE, /crisis support/);
  const { ph, e, asked, done } = await callWith((last) => (last.includes("slow one") ? { text: "Here it is.", delay: 1500 } : last.includes("quick one") ? { text: "Done." } : { text: "ok" }));
  try {
    ph.st.heard.push("give me a slow one");
    const c = (await e.call("/api/calls/start", "POST", {})).data;
    await e.call(`/api/calls/${c.id}/run`, "POST", {});
    await e.until(async () => (await live(e, c.id)).lines.some((x) => /Here it is/.test(x.text)), "slow answer", 15000);
    // A tiny "mm" while it worked out the answer (it hadn't started speaking yet).
    assert.ok(ph.st.enq.some((q) => q.turn?.startsWith("micro:") && q.items[0].kind === "clip"));
    // The AI is asked to say a few words before any tool.
    assert.match(asked[0], /Before using any tool, first say one short line/);
    // Listening asks the phone for an occasional "mm-hmm" while you talk at length.
    assert.equal(ph.st.listens[0].backchannel, true);
    // A quick answer: no micro-ack.
    const before = ph.st.enq.filter((q) => q.turn?.startsWith("micro:")).length;
    ph.st.heard.push("give me a quick one");
    await e.until(async () => (await live(e, c.id)).lines.some((x) => x.text === "Done."), "quick answer", 15000);
    await wait(900);
    assert.equal(ph.st.enq.filter((q) => q.turn?.startsWith("micro:")).length, before, "fast replies never hear it");
  } finally {
    await done();
  }
});

test("listening sounds are rationed (one per reply, one every 25 s); pronunciations are spoken, never shown", async () => {
  const s = await load("src/speech-style.ts");
  assert.equal(s.pronounce("How did Odette's show go, Dan?", [{ from: "Odette", to: "Oh-DET" }]), "How did Oh-DET's show go, Dan?");
  assert.equal(s.pronounce("Odetteville stays", [{ from: "Odette", to: "Oh-DET" }]), "Odetteville stays", "whole words only");
  const { ph, e, done } = await callWith((last) => {
    if (last.includes("first one")) return { text: "Oh nice. {react mm-hmm} Yeah {react uh-huh} that's great." };
    if (last.includes("second one")) return { text: "Sure {react mm-hmm} thing, Odette." };
    return { text: "ok" };
  });
  try {
    await e.call("/api/settings/voice", "PUT", { pronunciations: [{ from: "Odette", to: "Oh-DET" }] });
    ph.st.heard.push("first one", "second one");
    const c = (await e.call("/api/calls/start", "POST", {})).data;
    await e.call(`/api/calls/${c.id}/run`, "POST", {});
    await e.until(async () => ph.st.enq.some((q) => q.items.some((i) => /Oh-DET/.test(i.text ?? ""))), "second reply", 15000);
    const replyItems = (word) => ph.st.enq.filter((q) => q.turn?.startsWith("callturn") && q.items.some((i) => (i.text ?? "").includes(word))).flatMap((q) => q.items);
    const firstClips = ph.st.enq.filter((q) => q.turn?.startsWith("callturn")).slice(0, 3).flatMap((q) => q.items).filter((i) => i.kind === "clip");
    assert.ok(firstClips.length <= 1, `at most one listening sound in a reply (${firstClips.length})`);
    assert.equal(replyItems("Oh-DET").filter((i) => i.kind === "clip").length, 0, "none again within 25 s");
    // Pronunciation: spoken as written in Settings, the transcript keeps the real name.
    const l = await live(e, c.id);
    assert.ok(l.lines.some((x) => /Odette/.test(x.text)));
    assert.ok(!l.lines.some((x) => /Oh-DET/.test(x.text)));
  } finally {
    await done();
  }
});

test("typographic punctuation never reaches the voice (the cause of the garbled words)", async () => {
  const s = await load("src/speech-style.ts");
  const said = "Oh, good to hear, Dan. How did Odette\u2019s show go? I\u2019d keep Odette\u2019s iPad a surprise for now \u2014 if you\u2019re unsure, she\u2019d say \u201cyes\u201d\u2026 Pages 3\u20135.";
  const plain = s.plainForSpeech(said);
  assert.equal(plain, "Oh, good to hear, Dan. How did Odette's show go? I'd keep Odette's iPad a surprise for now, if you're unsure, she'd say \"yes\"... Pages 3 to 5.");
  assert.ok(!/[\u2018-\u201F\u2026\u2013\u2014]/.test(plain));
  const items = s.planPhrase("I\u2019d say Odette\u2019s show \u2014 brilliant.");
  assert.equal(items[0].text, "I'd say Odette's show, brilliant.");
  // Through the app: read-aloud sends only plain text to the phone; the chat keeps the original.
  const { ph, e, done } = await callWith(() => ({ text: "ok" }));
  try {
    await e.call("/api/voice/speak", "POST", { text: "How did Odette\u2019s show go? You\u2019re right." });
    const sent = ph.st.enq.at(-1).items.filter((i) => i.kind === "speech").map((i) => i.text).join(" ");
    assert.equal(sent, "How did Odette's show go? You're right.");
  } finally {
    await done();
  }
});

test("call: quick recognizer give-ups don't end the call; a later question is heard; talking over the goodbye keeps it going", async () => {
  // Older app (no on-device listening): each listen gives up fast with nothing, like Android's recognizer on silence.
  const { ph, e, asked, done } = await callWith((last) => ({ text: /Friday/.test(last) ? "Friday is sport." : "ok" }), { MAUSDROID_CALL_QUIET_MS: "3000" });
  try {
    ph.st.noLocal = true;
    const c = (await e.call("/api/calls/start", "POST", {})).data;
    await e.call(`/api/calls/${c.id}/run`, "POST", {});
    await e.until(async () => ph.st.listens.length >= 4, "several quick empty listens");
    let l = await live(e, c.id);
    assert.notEqual(l.phase, "ended", "three quick give-ups no longer hang up");
    assert.ok(!l.lines.some((x) => /still there|let you go/i.test(x.text)));
    ph.st.heard.push("One more question, what's on Friday?");
    await e.until(async () => asked.some((a) => /Friday/.test(a)), "the later question reached the bot");
    await e.until(async () => (await live(e, c.id)).lines.some((x) => /Friday is sport/.test(x.text)), "answered");
    // Real quiet: "Are you still there?", then the goodbye — and talking over it keeps the call going.
    await e.until(async () => (await live(e, c.id)).lines.some((x) => /still there/i.test(x.text)), "still there?", 10000);
    await e.until(async () => (await live(e, c.id)).lines.some((x) => /let you go/i.test(x.text)), "goodbye starts", 10000);
    ph.st.interruptAt = () => true;
    ph.st.heard.push("Wait, one more thing, what about Monday?");
    await e.until(async () => asked.some((a) => /Monday/.test(a)), "kept going after talking over the goodbye", 10000);
    l = await live(e, c.id);
    assert.notEqual(l.phase, "ended");
  } finally {
    await done();
  }
});

test("call: with on-device listening, silence never starts the recognizer; quiet ends politely; heard-but-unclear asks again once", async () => {
  const { ph, e, done } = await callWith(() => ({ text: "ok" }), { MAUSDROID_CALL_QUIET_MS: "1500" });
  try {
    const c = (await e.call("/api/calls/start", "POST", {})).data;
    await e.call(`/api/calls/${c.id}/run`, "POST", {});
    await e.until(async () => (await live(e, c.id)).phase === "listening", "listening");
    await new Promise((r) => setTimeout(r, 800));
    assert.equal(ph.st.listens.length, 0, "waits for your voice before starting the recognizer");
    // You speak but it can't make out words: asked to repeat (once), not counted as you going away.
    ph.st.heard.push(undefined);
    await e.until(async () => (await live(e, c.id)).lines.some((x) => /didn't catch that/i.test(x.text)), "asks again");
    assert.equal(ph.st.listens[0].preroll, 1500, "a long pre-roll keeps the start of your question");
    await e.until(async () => (await live(e, c.id)).phase === "ended", "ended after real quiet", 15000);
    const lines = (await live(e, c.id)).lines.map((x) => x.text).join(" | ");
    assert.match(lines, /still there\?.*let you go/i);
    assert.equal((lines.match(/didn't catch that/gi) ?? []).length, 1);
  } finally {
    await done();
  }
});

test("call: a voice too soft for the microphone check is still heard, and quiet isn't taken for a fault", async () => {
  const { ph, e, asked, done } = await callWith((last) => ({ text: /Friday/.test(last) ? "Friday is sport." : "ok" }), { MAUSDROID_CALL_CHECK_MS: "400" });
  try {
    ph.st.tooSoft = true;
    const c = (await e.call("/api/calls/start", "POST", {})).data;
    await e.call(`/api/calls/${c.id}/run`, "POST", {});
    await e.until(async () => ph.st.listens.length >= 2, "the recognizer has a go by itself");
    assert.ok(!(await live(e, c.id)).lines.some((x) => /trouble hearing|didn't catch/i.test(x.text)), "nothing said is normal");
    ph.st.heard.push("What's on Friday?");
    await e.until(async () => asked.some((a) => /Friday/.test(a)), "heard");
  } finally {
    await done();
  }
});

test("reading a reply out stops when you're about to talk; phrases carry a moving pace", async () => {
  const { ph, e, done } = await callWith(() => ({ text: "ok" }));
  try {
    await e.call("/api/voice/speak", "POST", { text: "I had a look at the kettles for you this morning, and the one you liked is back in the shop." });
    const said = ph.st.enq.flatMap((q) => q.items).filter((i) => i.kind === "speech");
    assert.ok(said.length && said.every((i) => i.pace?.length > 3 && new Set(i.pace.map((x) => x[1])).size > 3), JSON.stringify(said));
    ph.st.speakingUntil = Date.now() + 5000;
    assert.equal((await e.call("/api/voice/hush", "POST", {})).data.ok, true);
    // A podcast (another turn) isn't touched.
    ph.st.speakingUntil = Date.now() + 5000;
    ph.st.current = { turn: "podcast", seq: 0 };
    assert.equal((await e.call("/api/voice/hush", "POST", {})).data.ok, false);
    await e.call("/api/settings/voice", "PUT", { speech: { paceVariety: "even" } });
    ph.st.enq.length = 0;
    await e.call("/api/voice/speak", "POST", { text: "One steady speed for this whole sentence, please and thank you." });
    assert.ok(ph.st.enq.flatMap((q) => q.items).every((i) => i.pace === undefined));
  } finally {
    await done();
  }
});

test("call: Natural Conversation on — fuller phrases, pauses between them, reply length by kind, laughs only on Expressive", async () => {
  const { ph, e, asked, done } = await callWith((last) => {
    if (last.includes("beach")) return { chunks: ["{laugh} Sure.", " {warm}It's sunny and about twenty-four degrees.", " Light winds.", " No rain until Friday, so it's good beach weather.", "\n\nSeparately,", " your dentist moved to Thursday at 10."], chunkDelay: 40 };
    return { text: "ok" };
  });
  try {
    await e.call("/api/settings/voice", "PUT", { speech: { naturalConversation: true, expressiveness: "balanced", responseLength: "adaptive", breaths: false } }); // (breaths sit inside the pauses measured here)
    assert.equal((await e.call("/api/settings")).data.voice.speech.naturalConversation, true);
    ph.st.heard.push("What's the weather like for the beach tomorrow?");
    const c = (await e.call("/api/calls/start", "POST", {})).data;
    await e.call(`/api/calls/${c.id}/run`, "POST", {});
    await e.until(async () => ph.st.enq.filter((q) => q.turn?.startsWith("callturn")).flatMap((q) => q.items).some((i) => /Thursday/.test(i.text ?? "")), "reply queued", 15000);
    const items = ph.st.enq.filter((q) => q.turn?.startsWith("callturn")).flatMap((q) => q.items);
    // Fuller phrases: the short sentences were joined, not spoken one by one (one queue entry per phrase).
    const phrases = ph.st.enq.filter((q) => q.turn?.startsWith("callturn")).map((q) => q.items.filter((i) => i.kind === "speech").map((i) => i.text).join(" "));
    assert.ok(phrases.length <= 3, JSON.stringify(phrases));
    assert.ok(phrases[0].split(/\s+/).length >= 8, phrases[0]);
    assert.ok(items.some((i) => i.kind === "speech" && i.rate === 0.97 && /sunny/.test(i.text)), "warm tone");
    // Laugh dropped on Balanced; warm tone applied (as speed/pitch only).
    assert.ok(!items.some((i) => i.kind === "clip" && i.name === "laugh"));
    // Pauses between phrases (beyond the beat at the front), a longer one for the new topic.
    const pauses = items.slice(1).filter((i) => i.kind === "pause").map((i) => i.ms);
    assert.ok(pauses.length >= 1, JSON.stringify(items));
    // About 500 ms: the breaths aren't all the same length (pace.ts), but a new topic is always longer than a sentence.
    assert.ok(pauses.some((p) => p >= 400 && p <= 625), `topic pause in ${JSON.stringify(pauses)}`);
    // The AI was asked with spoken style v2 and the question hint, not the fixed wording.
    assert.match(asked[0], /Never invent a fact/);
    assert.match(asked[0], /one to three short sentences/);
    assert.match(asked[0], /no laughing/);
    // Transcript is the words only.
    const said = (await live(e, c.id)).lines.filter((x) => x.who === "maus").at(-1).text;
    assert.ok(!/[{}]/.test(said) && /Thursday at 10/.test(said), said);
  } finally {
    await done();
  }
});

test("call: DanDroid's own recognizer is fed from the call microphone, so the start of what you say is kept", async () => {
  const { ph, e, done } = await callWith(() => ({ text: "Sure, done." }));
  try {
    await e.call("/api/settings/voice", "PUT", { listenEngine: "local" });
    ph.st.heard.push("Remind me to call the plumber");
    const c = (await e.call("/api/calls/start", "POST", {})).data;
    await e.call(`/api/calls/${c.id}/run`, "POST", {});
    await e.until(async () => (await live(e, c.id)).lines.some((x) => x.who === "maus" && /Sure, done/.test(x.text)), "answered", 15000);
    const first = ph.st.listens.find((x) => x.text === "Remind me to call the plumber");
    // Not the old path (a second microphone opened after your voice was detected, losing your first words).
    assert.equal(first.route, "/voice/listen-local");
    assert.equal(first.engine, "moonshine");
    assert.ok(first.preroll >= 500, `pre-roll ${first.preroll} ms`);
    assert.ok(!ph.st.listens.some((x) => x.route === "/voice/listen" && x.listenEngine === "local"));
  } finally {
    await done();
  }
});

test("dictating during a held call: the call lets go of the microphone, then takes it back", async () => {
  const { ph, e, done } = await callWith(() => ({ text: "ok" }));
  try {
    ph.st.heard.push("Hold on a sec");
    const c = (await e.call("/api/calls/start", "POST", {})).data;
    await e.call(`/api/calls/${c.id}/run`, "POST", {});
    await e.until(async () => (ph.st.holdListens ?? 0) >= 1, "on hold");
    await e.call("/api/voice/hush", "POST", {});
    assert.equal(ph.st.lent.at(-1), 45000, "the phone is told to keep it free");
    await wait(500); // the listen already under way ends
    const before = ph.st.holdListens;
    await wait(700);
    assert.equal(ph.st.holdListens, before, "the held call doesn't listen meanwhile");
    await e.call("/api/voice/mic-back", "POST", {});
    assert.equal(ph.st.lent.at(-1), 0);
    await e.until(async () => ph.st.holdListens > before, "listens for its name again");
    assert.equal((await live(e, c.id)).phase, "on-hold");
  } finally {
    await done();
  }
});

test("weather on a call: said straight away without the AI, unless the place isn't really a place", async () => {
  const days = Array.from({ length: 10 }, (_, k) => new Date(Date.now() + (k - 1) * 86_400_000).toISOString().slice(0, 10));
  const fill = (v) => days.map(() => v);
  const wx = http.createServer((req, res) => {
    res.writeHead(200, { "content-type": "application/json" });
    const name = new URL(req.url, "http://x").searchParams.get("name") ?? "";
    // Like the real place search, it finds some town for "the beach" too.
    if (req.url.startsWith("/v1/search")) return res.end(JSON.stringify(/parramatta|beach/i.test(name) ? { results: [{ name, admin1: "New South Wales", country_code: "AU", latitude: -33.81, longitude: 151 }] } : {}));
    res.end(JSON.stringify({ daily: { time: days, weather_code: fill(61), temperature_2m_max: fill(27.4), temperature_2m_min: fill(17.2), precipitation_probability_max: fill(70), precipitation_sum: fill(4.2), wind_speed_10m_max: fill(22), uv_index_max: fill(9) } }));
  });
  await new Promise((r) => wx.listen(0, "127.0.0.1", r));
  const url = `http://127.0.0.1:${wx.address().port}`;
  const { ph, e, asked, done } = await callWith(() => ({ text: "From the AI." }), { MAUSDROID_OPEN_METEO: url, MAUSDROID_OPEN_METEO_GEO: url });
  const said = () => ph.st.enq.flatMap((q) => q.items).map((i) => i.text ?? "").join(" ");
  try {
    ph.st.heard.push("What's the weather in Parramatta tomorrow?");
    const c = (await e.call("/api/calls/start", "POST", {})).data;
    await e.call(`/api/calls/${c.id}/run`, "POST", {});
    await e.until(async () => /seventeen to twenty-seven degrees/.test(said()), "the forecast, out loud");
    assert.equal(asked.length, 0, "no AI needed");
    assert.ok(!/Open-Meteo/.test(said()), "the credit isn't read out");
    ph.st.heard.push("What's the weather like for the beach tomorrow?");
    await e.until(async () => /From the AI/.test(said()), "the AI works out which beach");
    ph.st.heard.push("What's the weather in Nowhereville tomorrow?");
    await e.until(async () => asked.length === 2, "a place that isn't found goes to the AI");
  } finally {
    await done();
    wx.close();
  }
});

test("own ears: straight to listening, a soft voice is heard, no speech service or spoken fuss", async () => {
  const { ph, e, asked, done } = await callWith((last) => ({ text: /Friday/.test(last) ? "Friday is sport." : "ok" }));
  try {
    ph.st.ears = true;
    ph.st.tooSoft = true; // the loudness check never notices you
    const c = (await e.call("/api/calls/start", "POST", {})).data;
    await e.call(`/api/calls/${c.id}/run`, "POST", {});
    await e.until(async () => ph.st.listens.length >= 3, "listening, quietly");
    assert.equal(ph.st.enq.filter((q) => q.items.some((i) => i.kind === "speech")).length, 0, "nothing said until you've spoken");
    ph.st.heard.push("What's on Friday?");
    await e.until(async () => (await live(e, c.id)).lines.some((x) => x.who === "maus" && /sport/.test(x.text)), "answered");
    assert.ok(asked.some((a) => /Friday/.test(a)));
    assert.ok(ph.st.listens.every((x) => x.route === "/voice/listen-local" && x.engine === "moonshine"), "never the phone's speech service");
  } finally {
    await done();
  }
});

test("own ears: a cough doesn't lose the reply; it carries on", async () => {
  const { ph, e, done } = await callWith(() => ({ chunks: ["The first thing is the kettle.", " The second thing is the toaster.", " And the third thing is the fridge."], chunkDelay: 30 }));
  try {
    ph.st.ears = true;
    ph.st.heard.push("What should I buy?");
    const c = (await e.call("/api/calls/start", "POST", {})).data;
    ph.st.interruptAt = () => ph.st.enq.some((q) => q.turn?.startsWith("callturn"));
    await e.call(`/api/calls/${c.id}/run`, "POST", {});
    await e.until(async () => ph.st.interrupted === 1, "a noise stops it");
    const before = ph.st.enq.length;
    await e.until(async () => ph.st.enq.slice(before).some((q) => q.flush && q.turn?.startsWith("callturn")), "it picks the reply up again");
    assert.equal((await live(e, c.id)).lines.filter((x) => x.who === "you").length, 1);
  } finally {
    await done();
  }
});

/** A phone that can go quiet without losing the reply. `sound` says when something is heard. */
async function holdingCall(script) {
  const t = await callWith(script);
  t.ph.st.ears = t.ph.st.canHold = true;
  t.start = async () => {
    const c = (await t.e.call("/api/calls/start", "POST", {})).data;
    await t.e.call(`/api/calls/${c.id}/run`, "POST", {});
    return c;
  };
  t.replies = () => t.ph.st.enq.filter((q) => q.turn?.startsWith("callturn"));
  return t;
}
const THREE = { chunks: ["The first thing is the kettle.", " The second thing is the toaster.", " And the third thing is the fridge."], chunkDelay: 30 };

test("a noise before the voice has started, or during it, never costs the reply: it isn't stopped or made again", async () => {
  for (const during of [false, true]) {
    const t = await holdingCall(() => THREE);
    const { ph, e, asked } = t;
    try {
      ph.st.heard.push("What should I buy?");
      ph.st.sound = (speaking) => (during ? speaking : asked.length > 0);
      const c = await t.start();
      await e.until(async () => ph.st.releases?.length, "it carries on");
      await e.until(async () => /fridge/.test((await live(e, c.id)).lines.at(-1).text), "the whole reply");
      await wait(400);
      assert.equal(ph.st.stops, 0, "never stopped");
      const said = t.replies().flatMap((q) => q.items.filter((i) => i.kind === "speech").map((i) => i.text));
      assert.equal(said.filter((x) => /kettle/.test(x)).length, 1, "made once");
      assert.equal(asked.length, 1, "the AI is asked once");
      assert.ok(!(await live(e, c.id)).lines.some((x) => x.interrupted));
    } finally {
      await t.done();
    }
  }
});

test("an app that can't go quiet: a noise while it thinks still doesn't cost the reply", async () => {
  const { ph, e, asked, done } = await callWith(() => THREE);
  try {
    ph.st.ears = true;
    ph.st.heard.push("What should I buy?");
    ph.st.sound = () => asked.length > 0;
    const c = (await e.call("/api/calls/start", "POST", {})).data;
    await e.call(`/api/calls/${c.id}/run`, "POST", {});
    await e.until(async () => ph.st.enq.some((q) => q.items.some((i) => /kettle/.test(i.text ?? ""))), "said out loud, not only shown");
  } finally {
    await done();
  }
});

test("its own voice in the microphone isn't you; you talking over it is", async () => {
  const t = await holdingCall((last) => (/Never mind the fridge/.test(last) ? { text: "Okay, no fridge." } : THREE));
  const { ph, e, asked } = t;
  try {
    ph.st.heard.push("What should I buy?");
    ph.st.sound = (speaking) => speaking && ph.st.heard.push("first thing is the kettle");
    const c = await t.start();
    await e.until(async () => ph.st.releases?.includes(true), "a false alarm");
    assert.equal(asked.length, 1);
    assert.equal((await live(e, c.id)).lines.filter((x) => x.who === "you").length, 1);
    ph.st.speakingUntil = Date.now() + 5000;
    ph.st.sound = (speaking) => speaking && ph.st.heard.push("Never mind the fridge, what about lamps?");
    await e.until(async () => asked.length === 2, "your question gets through");
    assert.ok(ph.st.stops >= 1, "and the old reply ends");
    await e.until(async () => (await live(e, c.id)).lines.some((x) => /no fridge/.test(x.text)), "answered");
  } finally {
    await t.done();
  }
});

test("'Are you speaking?' while it thinks doesn't start the answer again; Settings can show how the reply went", async () => {
  const t = await holdingCall(async () => (await wait(1500), { text: "Tuesday is library day." }));
  const { ph, e, asked } = t;
  try {
    ph.st.heard.push("What's on Tuesday?");
    ph.st.sound = () => asked.length > 0 && ph.st.heard.push("Are you speaking?");
    const c = await t.start();
    await e.until(async () => (await live(e, c.id)).lines.some((x) => x.text === "Are you speaking?"), "shown");
    await e.until(async () => (await live(e, c.id)).lines.some((x) => /library/.test(x.text)), "the first answer arrives");
    assert.equal(asked.length, 1);
    const r = await e.until(async () => { const x = (await e.call("/api/voice/last-reply")).data.reply; return x?.through && x; }, "how it went");
    assert.equal(r.played, true);
    assert.equal(r.through, "loudspeaker");
    assert.equal(r.volume, 70);
    assert.ok(r.aiMs >= 1000, String(r.aiMs));
  } finally {
    await t.done();
  }
});

test("echoes and nudges are told from real requests", async () => {
  const cs = await load("src/call-session.ts");
  const said = "Yes, Dan, I'm speaking now. I've sent you a notification in case you still can't hear me.";
  for (const x of ["I'm speaking now I've sent you a notification", "in case you still can't hear me"]) assert.ok(cs.isEcho(x, said), x);
  for (const x of ["Are you speaking?", "I can't hear you", "yes", "what notification have you sent me", "send you a photo"]) assert.ok(!cs.isEcho(x, said), x);
  for (const x of ["Are you speaking?", "Hello?", "Hey, are you there?", "I can’t hear you.", "I cannot hear you", "hello, can you hear me?"]) assert.ok(cs.isNudge(x), x);
  for (const x of ["Hello, what's on Friday?", "I can't hear you, call Sam instead", "Are you speaking at assembly?", "stop", "no"]) assert.ok(!cs.isNudge(x), x);
});

test("own ears: a blocked microphone is shown, not spoken, and the call recovers", async () => {
  const { ph, e, done } = await callWith(() => ({ text: "Hello there." }));
  try {
    ph.st.ears = ph.st.blocked = true;
    const c = (await e.call("/api/calls/start", "POST", {})).data;
    await e.call(`/api/calls/${c.id}/run`, "POST", {});
    await e.until(async () => (await live(e, c.id)).blocked, "shown");
    assert.ok(ph.st.listens.every((x) => x.route === "/voice/listen-local"), "no second recognizer: it would hear nothing either");
    assert.equal(ph.st.enq.filter((q) => q.items.some((i) => i.kind === "speech")).length, 0);
    ph.st.blocked = false;
    ph.st.heard.push("Hello");
    await e.until(async () => (await live(e, c.id)).lines.some((x) => x.who === "maus"), "it hears you once there's sound");
    assert.equal((await live(e, c.id)).blocked, false);
  } finally {
    await done();
  }
});

test("mute lets go of the microphone; unmute takes it back; dictation uses DanDroid's own microphone", async () => {
  const { ph, e, done } = await callWith(() => ({ text: "ok" }));
  try {
    assert.deepEqual((await e.call("/api/voice/listen", "POST", { ownOnly: true })).data, { unavailable: true });
    ph.st.ears = true;
    ph.st.heard.push("Buy some milk");
    assert.equal((await e.call("/api/voice/listen", "POST", { ownOnly: true })).data.text, "Buy some milk");
    assert.equal(ph.st.listens.at(-1).dictate, true);
    const c = (await e.call("/api/calls/start", "POST", {})).data;
    await e.call(`/api/calls/${c.id}/run`, "POST", {});
    await e.until(async () => ph.st.listens.length >= 3, "listening");
    assert.equal((await e.call(`/api/calls/${c.id}/mute`, "POST", { on: true })).data.muted, true);
    await wait(500);
    const n = ph.st.listens.length;
    await wait(600);
    assert.equal(ph.st.listens.length, n, "not listening while muted");
    await e.call(`/api/calls/${c.id}/mute`, "POST", { on: false });
    await e.until(async () => ph.st.listens.length > n, "listening again");
  } finally {
    await done();
  }
});

test("call: a reply that starts and then goes quiet still gets an update, and one 'let me check' is enough", async () => {
  const { ph, e, done } = await callWith((last) => (last.includes("kettle") ? { chunks: ["I found a few of them. ", "The best one is the Breville."], chunkDelay: 4500 } : { text: "ok" }), { MAUSDROID_CALL_PROGRESS_MS: "3000" });
  try {
    ph.st.heard.push("Tell me about the kettle");
    const c = (await e.call("/api/calls/start", "POST", {})).data;
    await e.call(`/api/calls/${c.id}/run`, "POST", {});
    const mine = async () => (await live(e, c.id)).lines.filter((x) => x.who === "maus").map((x) => x.text);
    await e.until(async () => (await mine()).some((x) => /^Still /.test(x)), "an update after it went quiet", 9000);
    await e.until(async () => (await mine()).some((x) => /Breville/.test(x)), "the rest of the answer", 9000);
  } finally {
    await done();
  }
});
