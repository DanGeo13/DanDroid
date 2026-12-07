// Decision Stage D: Reply Desk asks the Decision model for a second opinion when its word rules are only guessing.
// Off by default; Advisory only shows the opinion; Assisted/Proactive can move a soft card; firm rules never change.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { load } from "./_load.mjs";

process.env.MAUSDROID_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "md-dec-reply-"));
const m = await load("test/_reply-decision-entry.ts");

let n = 0;
const msg = (title, text, extra = {}) => {
  n++;
  return m.fromNotification({ key: `0|com.whatsapp|${n}`, pkg: "com.whatsapp", app: "WhatsApp", title: `${title} ${n}`, text, conversation: `${title} ${n}`, postedAt: new Date(Date.now() - 1000 + n).toISOString(), ...extra });
};
const asked = [];
let opinion = () => "yes";
m.setReplyDeciderForTests(async (it) => (asked.push(it.text), { key: opinion(it) }), 500);
const settle = () => new Promise((r) => setTimeout(r, 100));
const remindersFor = (it) => m.listAlerts().filter((a) => a.link === `replydesk:${it.id}`);

test("off by default: nothing asked, cards as before", { timeout: 20000 }, async () => {
  const it = await msg("Alex", "Saw the game last night");
  await settle();
  assert.equal(asked.length, 0);
  assert.equal(m.getItem(it.id).reason, "no clear question or request");
  assert.equal(m.getItem(it.id).secondOpinion, undefined);
});

test("Advisory: the opinion is shown, the card isn't changed", { timeout: 20000 }, async () => {
  m.setFeature("decisions.replyDesk", true);
  m.saveDecisionPrefs({ mode: "advisory" });
  opinion = () => "yes";
  const it = await msg("Jo", "The plumber is coming at 4 and I won't be home");
  await settle();
  const cur = m.getItem(it.id);
  assert.deepEqual({ key: cur.secondOpinion.key, applied: cur.secondOpinion.applied }, { key: "yes", applied: false });
  assert.equal(cur.attention, 0);
  assert.equal(cur.reason, "no clear question or request");
  assert.equal(remindersFor(it).length, 0, "no reminder: Advisory doesn't change anything");
});

test("Assisted: a soft 'nothing clear' can move up (and reminds); a soft question can move down (no reminder)", { timeout: 20000 }, async () => {
  m.saveDecisionPrefs({ mode: "assisted" });
  opinion = () => "yes";
  const up = await msg("Jo", "The plumber is coming at 4 and I won't be home");
  // The reminder waits for the answer.
  await new Promise((r) => setTimeout(r, 300));
  let cur = m.getItem(up.id);
  assert.equal(cur.attention, 1);
  assert.equal(cur.reason, "the Decision model thinks it needs a reply");
  assert.equal(cur.secondOpinion.applied, true);
  assert.equal(remindersFor(up).length, 1);

  opinion = () => "no";
  const down = await msg("Pat", "Lol did you see that?");
  await new Promise((r) => setTimeout(r, 300));
  cur = m.getItem(down.id);
  assert.equal(cur.attention, 0);
  assert.equal(cur.reason, "the Decision model thinks no reply is needed");
  assert.equal(remindersFor(down).length, 0, "moved down before the reminder");
});

test("firm rules are never asked about or changed", { timeout: 20000 }, async () => {
  opinion = () => "no";
  const before = asked.length;
  const urgent = await msg("Sam", "Can you call me right now? It's urgent");
  const thanks = await msg("Kim", "Thanks!");
  await settle();
  assert.equal(asked.length, before, "urgent and acknowledgements aren't sent to the model");
  assert.equal(m.getItem(urgent.id).attention, 2);
  assert.equal(m.getItem(thanks.id).attention, 0);
});

test("no answer, unsure, errors or too slow: the card stays as the word rules left it, and still reminds", { timeout: 20000 }, async () => {
  let last;
  for (const decider of [async () => ({ key: "no", fallback: "no-model" }), async () => { throw new Error("crash"); }, () => new Promise((r) => setTimeout(() => r({ key: "no" }), 2000))]) {
    m.setReplyDeciderForTests(decider, 300);
    const it = await msg("Lee", "Are you free for lunch Thursday?");
    last = it;
    await new Promise((r) => setTimeout(r, 500));
    const cur = m.getItem(it.id);
    assert.equal(cur.attention, 1);
    assert.equal(cur.reason, "asks a question");
    assert.equal(cur.secondOpinion, undefined);
    assert.equal(remindersFor(it).length, 1);
  }
  // The slow one's answer ("no") arrives after the limit and doesn't change the card.
  await new Promise((r) => setTimeout(r, 2000));
  assert.equal(m.getItem(last.id).attention, 1);
  assert.equal(m.getItem(last.id).secondOpinion, undefined);
});

test("Disabled mode: nothing asked even with the switch on", { timeout: 20000 }, async () => {
  m.saveDecisionPrefs({ mode: "disabled" });
  m.setReplyDeciderForTests(async (it) => (asked.push(it.text), { key: "no" }), 500);
  const before = asked.length;
  const it = await msg("Lee", "Are you free Friday?");
  await settle();
  assert.equal(asked.length, before);
  assert.equal(m.getItem(it.id).attention, 1);
});
