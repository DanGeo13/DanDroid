// Natural Conversation (Stage B) evaluation: 30+ scripted scenarios for how a turn is read,
// how the reply is asked for, how it's cut into phrases for the voice, the pauses between
// them, and tones. All simulated in Node (no phone, no model): these check behaviour, not
// how it sounds. With the setting off, calls must behave exactly as before.
import { test } from "node:test";
import assert from "node:assert/strict";
import { load } from "./_load.mjs";

const n = await load("src/natural-speech.ts");
const s = await load("src/speech-style.ts");

// ---- How a turn is read: [what they said, the bot's last line, expected kind] ----
const KINDS = [
  ["Yeah, exactly", "So you'd rather go on Saturday?", "answer"],
  ["No", "Do you want me to book it?", "answer"],
  ["Probably the blue one", "Which one did you like?", "answer"],
  ["Okay thanks", "", "acknowledgement"],
  ["Cheers mate", "", "acknowledgement"],
  ["Cool", "It's booked for 3 pm.", "acknowledgement"],
  ["What's the weather like tomorrow?", "", "question"],
  ["How long does it take to drive to Parramatta", "", "question"],
  ["Remind me to call Mum at six", "", "instruction"],
  ["Send Sarah a message saying I'm running late", "", "instruction"],
  ["No, I said Thursday not Tuesday", "", "correction"],
  ["That's wrong, it's at 4", "", "correction"],
  ["Actually it's the other way round", "", "correction"],
  ["What do you mean?", "", "clarification"],
  ["Sorry, what?", "", "clarification"],
  ["I don't get it", "", "clarification"],
  ["I'm really stressed about work at the moment", "", "emotional"],
  ["My dog passed away last night", "", "emotional"],
  ["I've been wondering whether I should change jobs, part of me wants to stay", "", "reflective"],
  ["Stop", "", "stop"],
  ["Wait, wait", "", "stop"],
  ["Go on", "", "continue"],
  ["Tell me more", "", "continue"],
  ["Just got back from the beach", "", "casual"],
];

test(`conversation kinds (${KINDS.length} scenarios)`, () => {
  const wrong = KINDS.filter(([t, last, want]) => n.conversationKind(t, last) !== want).map(([t, last, want]) => `${JSON.stringify(t)} → ${n.conversationKind(t, last)} (want ${want})`);
  assert.deepEqual(wrong, []);
  // "Yeah, exactly" with no question before it is just agreement, not an answer.
  assert.equal(n.conversationKind("Yeah, exactly", "It's going to rain all weekend."), "acknowledgement");
});

test("reply length follows the kind of turn and the setting", () => {
  const ack = n.replyGuide("acknowledgement", "adaptive", false);
  assert.match(ack, /few words/);
  assert.match(n.replyGuide("question", "adaptive", false), /one to three short sentences/);
  assert.match(n.replyGuide("question", "brief", false), /two short sentences at most/);
  assert.match(n.replyGuide("question", "detailed", false), /five or six sentences/);
  assert.doesNotMatch(n.replyGuide("acknowledgement", "detailed", false), /five or six/);
  assert.match(n.replyGuide("answer", "adaptive", false), /don't ask it again/);
  // A tone suggestion only goes with the phrase player (cues).
  assert.match(n.replyGuide("emotional", "adaptive", true), /gentle or reassuring/);
  assert.doesNotMatch(n.replyGuide("emotional", "adaptive", false), /gentle/);
});

test("with the setting off, the call instruction is exactly the old one", () => {
  const old = (name, note, player) => `(Said aloud during a phone call with ${name || "you"}. Reply like natural spoken conversation: start with the answer in a short first sentence, one to three short sentences in all.${note ? `\n${note}` : ""}\n${s.TOOL_PREAMBLE}\n${s.SPOKEN_STYLE}${player ? `\n${s.CUE_GUIDE}` : ""})`;
  for (const [name, note, player] of [["Dan", "", true], ["", "They said hi.", false], ["Dan", "x", false]]) assert.equal(n.callInstruction(name, note, player), old(name, note, player));
});

test("with it on: spoken style v2, kind hint, cue guide by expressiveness", () => {
  const base = { responseLength: "adaptive", expressiveness: "balanced", emotionalDelivery: true, naturalPauses: true };
  const on = n.callInstruction("Dan", "", true, { ...base, kind: "acknowledgement" });
  assert.match(on, /Never invent a fact/);
  assert.match(on, /re-explain/);
  assert.match(on, /few words at most/);
  assert.doesNotMatch(on, /one to three short sentences in all/);
  assert.match(on, /\{curious\}/);
  assert.match(on, /no laughing/);
  assert.match(n.callInstruction("Dan", "", true, { ...base, expressiveness: "expressive", kind: "casual" }), /\{laugh\} or \{chuckle\} only when/);
  assert.doesNotMatch(n.callInstruction("Dan", "", true, { ...base, emotionalDelivery: false, kind: "casual" }), /\{curious\}/);
  // No phrase player: no cue guide at all.
  assert.doesNotMatch(n.callInstruction("Dan", "", false, { ...base, kind: "question" }), /delivery cues/);
});

// ---- Phrases for Kokoro ----
/** Streams text in small deltas, as a model would, and returns what's spoken. */
function stream(text, size = 3) {
  const c = new n.NaturalChunker();
  const out = [];
  for (let i = 0; i < text.length; i += size) out.push(...c.push(text.slice(i, i + size)));
  out.push(...c.flush());
  return out;
}
const words = (p) => p.text.split(/\s+/).length;

test("first phrase is a full clause of about 8+ words, not a 4-word fragment", () => {
  const out = stream("Yes, I can do that for you this afternoon, and I'll send the details by email once it's booked.");
  assert.ok(words(out[0]) >= 8, out[0].text);
  assert.equal(out[0].after, "clause");
  assert.equal(out.map((p) => p.text).join(" "), "Yes, I can do that for you this afternoon, and I'll send the details by email once it's booked.");
});

test("short sentences are joined into fuller phrases (up to about 32 words)", () => {
  const out = stream("Sure. It's sunny. About twenty-four degrees. Light winds. No rain until Friday. Good beach weather, honestly. Take a hat though.");
  assert.ok(out.length <= 3, JSON.stringify(out));
  for (const p of out) assert.ok(words(p) <= 32);
  assert.ok(out.every((p, i) => i === out.length - 1 || words(p) >= 8));
});

test("a long reply is still spoken in several phrases, none over the cap", () => {
  const sentence = "This is a reasonably long sentence about the calendar for next week. ";
  const out = stream(sentence.repeat(8));
  assert.ok(out.length >= 3);
  for (const p of out) assert.ok(words(p) <= 32, String(words(p)));
});

test("abbreviations don't end a sentence", () => {
  const out = stream("Bring something warm e.g. a jumper because Dr. Lee said it gets cold up there at night.");
  assert.equal(out.length, 1);
});

test("a paragraph break is a new topic with its own longer pause", () => {
  const out = stream("Your first meeting is at nine with the design team about the launch plan.\n\nSeparately, the plumber confirmed for Thursday morning.");
  assert.equal(out[0].after, "topic");
  assert.equal(n.pauseAfter(out[0].after, "normal"), 500);
});

test("a delivery cue is never split across phrases", () => {
  const out = stream("{warm}That's lovely news, I'm really glad the interview went well. {pause 300}When do you start?", 2);
  for (const p of out) assert.equal((p.text.match(/\{/g) ?? []).length, (p.text.match(/\}/g) ?? []).length, p.text);
});

test("early fallback: speech starts even if the first clause is slow to finish", () => {
  const c = new n.NaturalChunker();
  assert.deepEqual(c.push("Okay so the thing with the"), []);
  const e = c.early();
  assert.equal(e.length, 1);
  assert.match(e[0].text, /^Okay so the thing with/);
  // Only once.
  assert.deepEqual(c.early(), []);
});

test("early fallback says a short finished sentence straight away", () => {
  const c = new n.NaturalChunker();
  assert.deepEqual(c.push("Let me check. "), []);
  assert.deepEqual(c.early().map((p) => p.text), ["Let me check."]);
});

test("idle: finished sentences waiting to be joined are said when the stream pauses", () => {
  const c = new n.NaturalChunker();
  c.push("Right, I've found the booking for Saturday at the Italian place in town. ");
  c.push("It's at seven. ");
  const idle = c.idle();
  assert.deepEqual(idle.map((p) => p.text), ["It's at seven."]);
});

test("one-word replies and empty pieces", () => {
  assert.deepEqual(stream("Done.").map((p) => p.text), ["Done."]);
  assert.deepEqual(stream("   ..."), []);
});

test("pauses by break and pace", () => {
  assert.equal(n.pauseAfter("sentence", "normal"), 300);
  assert.equal(n.pauseAfter("clause", "normal"), 120);
  assert.equal(n.pauseAfter("topic", "relaxed"), 650);
  assert.equal(n.pauseAfter("sentence", "quick"), 225);
  assert.equal(n.pauseAfter("none", "normal"), 0);
});

test("shorthand is said in words; the transcript keeps the original", () => {
  assert.equal(n.speakShorthand("Bring snacks, e.g. fruit & nuts, about 50% of the bag."), "Bring snacks, for example, fruit and nuts, about 50 percent of the bag.");
  assert.equal(n.speakShorthand("Pens, paper etc."), "Pens, paper and so on");
  assert.equal(n.speakShorthand("Parramatta vs Penrith"), "Parramatta versus Penrith");
});

// ---- Tones (post-processing: speed and pitch only) ----
const opts = (expressiveness, emotionalDelivery = true) => n.naturalHooks({ expressiveness, emotionalDelivery });

test("tones scale with expressiveness", () => {
  assert.deepEqual(s.planPhrase("{curious}Oh really?", opts("balanced")), [{ kind: "speech", text: "Oh really?", rate: 1.03, pitch: 1.04 }]);
  assert.deepEqual(s.planPhrase("{curious}Oh really?", opts("subtle")), [{ kind: "speech", text: "Oh really?", rate: 1.02, pitch: 1.02 }]);
  assert.deepEqual(s.planPhrase("{excited}We won!", opts("expressive")), [{ kind: "speech", text: "We won!", rate: 1.14, pitch: 1.1 }]);
  assert.deepEqual(s.planPhrase("{gentle}I'm sorry.", opts("balanced")), [{ kind: "speech", text: "I'm sorry.", rate: 0.93, pitch: 0.97 }]);
});

test("emotional delivery off: tones are ignored, pace cues still work", () => {
  assert.deepEqual(s.planPhrase("{reassuring}It'll be fine.", opts("balanced", false)), [{ kind: "speech", text: "It'll be fine." }]);
  assert.deepEqual(s.planPhrase("{slower}It'll be fine.", opts("balanced", false)), [{ kind: "speech", text: "It'll be fine.", rate: 0.92 }]);
});

test("laughs and chuckles only on Expressive; sighs any time", () => {
  assert.deepEqual(s.planPhrase("{laugh} That's brilliant.", opts("balanced")), [{ kind: "speech", text: "That's brilliant." }]);
  assert.deepEqual(s.planPhrase("{laugh} That's brilliant.", opts("expressive")), [{ kind: "clip", name: "laugh" }, { kind: "speech", text: "That's brilliant." }]);
  assert.deepEqual(s.planPhrase("[sighs] Long day.", opts("subtle")), [{ kind: "clip", name: "sigh" }, { kind: "speech", text: "Long day." }]);
});

test("without hooks planPhrase ignores new tone names, and says shorthand in words", () => {
  assert.deepEqual(s.planPhrase("{curious}Oh really? {laugh}"), [{ kind: "speech", text: "Oh really?" }, { kind: "clip", name: "laugh" }]);
  assert.deepEqual(s.planPhrase("{warm}Hi there."), [{ kind: "speech", text: "Hi there.", rate: 0.97, pitch: 0.98 }]);
  assert.deepEqual(s.planPhrase("e.g. this & that"), [{ kind: "speech", text: "for example, this and that" }]);
});
