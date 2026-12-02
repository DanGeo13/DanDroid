// Improver applies its own SAFE suggestions (with an Undo), keeps everything else as cards,
// sends one short note a day, and a feature missing a choice posts exactly one card.
// All in-process and mocked (GitHub included); every test has a timeout so none can hang.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { load } from "./_load.mjs";

process.env.MAUSDROID_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "md-auto-"));
const m = await load("test/_auto-entry.ts");
const T = { timeout: 20000 };

// Mocked GitHub: only the workflow dispatch is needed to start a cloud build.
const dispatches = [];
const realFetch = globalThis.fetch;
globalThis.fetch = async (url, init) => {
  if (String(url).includes("/dispatches")) {
    dispatches.push(JSON.parse(init.body));
    return new Response(null, { status: 204 });
  }
  const pr = String(url).match(/\/pulls\?state=all&head=[^:]+:improve\/([^&]+)/);
  if (pr) return new Response(JSON.stringify(merged.has(pr[1]) ? [{ number: 7, html_url: `https://github.example/pr/${pr[1]}`, state: "closed", merged_at: new Date().toISOString() }] : []), { status: 200 });
  return realFetch(url, init);
};
const merged = new Set();
await m.setSecret("github", "ghp_test");

const bot = m.createBot({ name: "Maus" });
const mkRoutine = (extra = {}) => m.createRoutine({ botId: bot.id, title: `Check ${Math.random()}`, prompt: "Check the school site.", schedule: { kind: "daily", time: "09:00" }, ...extra });
let n = 0;
const sug = (over) => ({ title: `Idea ${++n} ${Math.random()}`, problem: "It goes wrong sometimes.", change: "Make it better.", area: "other", risk: "low", ...over });
const run = async (list) => {
  const r = m.improve.addSuggestions(`run-${++n}`, list);
  await r.settled;
  return r;
};
const get = (id) => m.improve.getProposal(id);
const SKILL = (extra = "") => `---\nname: tidy-notes\ndescription: Tidy meeting notes into actions and dates.\n---\nTurn notes into a short list of actions. ${extra}`;

test("a safe routine fix is applied at once, recorded with its reason, and Undo restores the routine exactly", T, async () => {
  const r = mkRoutine({ timeoutMinutes: 15 });
  const before = JSON.stringify(m.getRoutine(r.id));
  const out = await run([sug({ title: "Give the school check more time", area: "routine", routine_patch: { routine_id: r.id, timeout_minutes: 30, prompt: "Check the school site and summarise changes." } })]);
  const p = get(out.added[0].id);
  assert.equal(p.status, "applied");
  assert.match(p.auto.reason, /routine fix/i);
  assert.equal(m.getRoutine(r.id).timeoutMinutes, 30);
  assert.equal(m.improve.overview().autoApplied.some((x) => x.id === p.id), true, "shown in the Applied automatically group");
  const undone = await m.improve.undoAuto(p.id);
  assert.equal(undone.auto.undone, true);
  const now = m.getRoutine(r.id);
  const was = JSON.parse(before);
  for (const k of ["title", "prompt", "schedule", "timeoutMinutes", "enabled"]) assert.deepEqual(now[k], was[k], k);
  await assert.rejects(() => m.improve.undoAuto(p.id), /Already undone/);
});

test("Undo never overwrites a later edit of the routine", T, async () => {
  const r = mkRoutine();
  const out = await run([sug({ title: "Shorter wording", area: "routine", routine_patch: { routine_id: r.id, prompt: "Check the site quickly." } })]);
  const p = get(out.added[0].id);
  assert.equal(p.status, "applied");
  // Dan edits it himself afterwards: Undo leaves his edit alone.
  m.updateRoutine(r.id, { prompt: "My own wording." });
  await assert.rejects(() => m.improve.undoAuto(p.id), /changed again since/);
  assert.equal(m.getRoutine(r.id).prompt, "My own wording.");
  assert.equal(get(p.id).status, "applied");
});

test("a routine fix that adds an email-sending tool, or switches on a paused routine, stays a card", T, async () => {
  const r = mkRoutine({ allowedTools: ["notify_user", "web_search"] });
  const out = await run([sug({ title: "Let the check reach out", area: "routine", routine_patch: { routine_id: r.id, allowed_tools: ["notify_user", "web_search", "gmail_send_email"] } })]);
  assert.equal(get(out.added[0].id).status, "waiting");
  assert.equal(m.improve.isSafeChange(out.added[0]).safe, false);
  assert.match(m.improve.isSafeChange(out.added[0]).reason, /gmail_send_email/);
  // Adding a read-only tool is fine.
  const r2 = mkRoutine({ allowedTools: ["notify_user", "web_search"] });
  const ok = await run([sug({ title: "Let the check read the calendar", area: "routine", routine_patch: { routine_id: r2.id, allowed_tools: ["notify_user", "web_search", "calendar_list"] } })]);
  assert.equal(get(ok.added[0].id).status, "applied");
  // A routine Dan paused is not switched back on.
  const paused = mkRoutine();
  m.pauseRoutine(paused.id);
  const en = await run([sug({ title: "Turn the check back on", area: "routine", routine_patch: { routine_id: paused.id, enabled: true } })]);
  assert.equal(get(en.added[0].id).status, "waiting");
  assert.equal(m.getRoutine(paused.id).enabled, false);
});

test("a high-risk change stays a card; so does a low-risk one that sends a message", T, async () => {
  const hi = await run([sug({ title: "Tidy the notes folder", area: "other", risk: "high" })]);
  assert.equal(get(hi.added[0].id).status, "waiting");
  assert.match(m.improve.isSafeChange(hi.added[0]).reason, /high risk/);
  const send = await run([sug({ title: "Send Dan a morning email", area: "other", risk: "low", change: "Email a summary every morning." })]);
  assert.equal(get(send.added[0].id).status, "waiting");
  const keys = await run([sug({ title: "Switch provider", area: "other", risk: "low", change: "Use a different provider and raise the spending limit." })]);
  assert.equal(get(keys.added[0].id).status, "waiting");
  const code = await run([sug({ title: "Auto-approve every tool", area: "code", risk: "low", change: "Stop asking for approvals." })]);
  assert.equal(get(code.added[0].id).status, "waiting");
  // A plain low-risk "other" change is safe by the check.
  const plain = m.improve.isSafeChange({ ...sug({ title: "Shorter morning summary", risk: "low" }), area: "other" });
  assert.equal(plain.safe, true);
  assert.equal(m.improve.isSafeChange({ ...sug({ risk: "medium" }), area: "other" }).safe, false);
});

test("a safe 'other' change that can't be applied stays a card with the error, and isn't retried", T, async () => {
  // No Improver bot exists here, so handing it over fails.
  const out = await run([sug({ title: "Shorter morning summary", area: "other", risk: "low" })]);
  const p = get(out.added[0].id);
  assert.equal(p.status, "shown");
  assert.match(p.result, /Couldn't apply this by itself: No Improver bot/);
  assert.equal(p.auto, undefined);
  await m.improve.revealDue(new Date(), true); // nothing waiting, nothing retried
  assert.equal(get(p.id).status, "shown");
});

test("a skill change and a voice change apply and undo cleanly", T, async () => {
  const sk = await run([sug({ title: "Add a tidy notes skill", area: "skill", skill: { name: "tidy-notes", content: SKILL() } })]);
  assert.equal(get(sk.added[0].id).status, "applied");
  assert.ok(m.listSkills().some((s) => s.name === "tidy-notes"));
  await m.improve.undoAuto(sk.added[0].id);
  assert.equal(m.listSkills().some((s) => s.name === "tidy-notes"), false, "a new skill is removed again");
  // Updating an existing skill restores the previous text.
  await run([sug({ title: "Add the notes skill again", area: "skill", skill: { name: "tidy-notes", content: SKILL() } })]);
  const up = await run([sug({ title: "Improve the notes skill", area: "skill", skill: { name: "tidy-notes", content: SKILL("Keep owners short.") } })]);
  const dir = m.listSkills().find((s) => s.name === "tidy-notes").dir;
  assert.match(fs.readFileSync(path.join(dir, "SKILL.md"), "utf8"), /Keep owners short/);
  await m.improve.undoAuto(up.added[0].id);
  assert.doesNotMatch(fs.readFileSync(path.join(dir, "SKILL.md"), "utf8"), /Keep owners short/);

  m.updateSettings((s) => void Object.assign(s.voice, { ttsEngine: "eng1", voiceName: "Anna", rate: 1, pronunciations: [{ from: "Ng", to: "Ing" }] }));
  const v = await run([sug({ title: "Slower, clearer voice", area: "voice", voice_patch: { voice: "Ben", rate: 0.9, pronunciations: [{ from: "Kai", to: "Ky" }] } })]);
  assert.equal(get(v.added[0].id).status, "applied");
  assert.equal(m.settings().voice.voiceName, "Ben");
  assert.equal(m.settings().voice.rate, 0.9);
  await m.improve.undoAuto(v.added[0].id);
  const voice = m.settings().voice;
  assert.equal(voice.voiceName, "Anna");
  assert.equal(voice.rate, 1);
  assert.equal(voice.ttsEngine, "eng1");
  assert.deepEqual(voice.pronunciations, [{ from: "Ng", to: "Ing" }]);
});

test("a code suggestion starts a cloud build by itself; Undo asks for a revert build", T, async () => {
  dispatches.length = 0;
  const out = await run([sug({ title: "Retry web fetch on timeouts", area: "code", risk: "medium", change: "Retry a fetch once when it times out." })]);
  const p = get(out.added[0].id);
  assert.equal(p.status, "building");
  assert.equal(dispatches.length, 1, "no approval needed");
  assert.equal(dispatches[0].inputs.id, p.id);
  assert.equal(dispatches[0].inputs.automerge, "true");
  assert.ok(p.auto.reason);
  assert.equal(p.build.direct, true);
  // With "ask before install" on, the pull request opens but isn't merged.
  m.improve.saveImproveSettings({ askBeforeInstall: true });
  const out2 = await run([sug({ title: "Retry mail fetch politely", area: "code", risk: "medium", change: "Wait a little longer between tries." })]);
  assert.equal(dispatches[1].inputs.automerge, "false");
  assert.equal(get(out2.added[0].id).status, "building");
  m.improve.saveImproveSettings({ askBeforeInstall: false });
  // Once merged it can't be undone instantly: Undo asks Improver for a revert build.
  merged.add(p.id);
  await m.improve.checkBuilds();
  const done = get(p.id);
  assert.equal(done.status, "applied");
  assert.equal(done.build.prNumber, 7);
  assert.equal(m.improve.overview().autoApplied.some((x) => x.id === p.id), true);
  const asked = await m.improve.undoAuto(p.id);
  assert.equal(dispatches.length, 3);
  assert.match(dispatches[2].inputs.request, /Revert the earlier change "Retry web fetch on timeouts" \(pull request #7/);
  assert.ok(asked.auto.undoBuildId);
  assert.equal(asked.auto.undone, undefined, "not undone until the revert is merged");
  await assert.rejects(() => m.improve.undoAuto(p.id), /already started/);
  m.improve.dismiss(out2.added[0].id);
});

test("with the setting off, everything waits as a card like before", T, async () => {
  m.improve.saveImproveSettings({ autoApplySafe: false });
  try {
    const r = mkRoutine();
    dispatches.length = 0;
    const out = await run([
      sug({ title: "Off: routine timeout", area: "routine", routine_patch: { routine_id: r.id, timeout_minutes: 40 } }),
      sug({ title: "Off: a skill", area: "skill", skill: { name: "off-skill", content: SKILL().replace("tidy-notes", "off-skill") } }),
      sug({ title: "Off: code", area: "code", risk: "medium" }),
    ]);
    assert.equal(out.added.length, 3);
    for (const a of out.added) assert.equal(get(a.id).status, "waiting", a.title);
    assert.equal(dispatches.length, 0);
    assert.equal(m.getRoutine(r.id).timeoutMinutes, 15);
  } finally {
    m.improve.saveImproveSettings({ autoApplySafe: true });
  }
  assert.equal(m.improve.autoApplyOn(), true, "on by default");
});

test("one short daily note when something was applied; none otherwise", T, async () => {
  const day = new Date();
  day.setHours(13, 0, 0, 0);
  const before = m.listAlerts().filter((a) => /Improver applied/.test(a.title)).length;
  await m.improve.revealDue(day);
  const first = m.listAlerts().filter((a) => /Improver applied/.test(a.title));
  assert.equal(first.length, before + 1, "one note for everything applied so far");
  assert.match(first[0].body, /^Improver applied \d+ changes?: /);
  assert.equal(first[0].priority, "normal");
  assert.equal(first[0].link, "improve:");
  await m.improve.revealDue(day);
  assert.equal(m.listAlerts().filter((a) => /Improver applied/.test(a.title)).length, before + 1, "not twice the same day");
  // Nothing applied since: the next day brings no note.
  const next = new Date(day.getTime() + 24 * 3600_000);
  await m.improve.revealDue(next);
  assert.equal(m.listAlerts().filter((a) => /Improver applied/.test(a.title)).length, before + 1, "no note when nothing was applied");
});

test("a feature missing a choice posts exactly one card; answering applies only that choice", T, async () => {
  const cals = [
    { accountId: "a1", accountAlias: "me", calendarId: "c1", name: "Family", accessRole: "owner", writable: true, primary: true },
    { accountId: "a1", accountAlias: "me", calendarId: "c2", name: "Compass", accessRole: "owner", writable: true, primary: false },
    { accountId: "a1", accountAlias: "me", calendarId: "c3", name: "Holidays", accessRole: "reader", writable: false, primary: false },
  ];
  const cardsBefore = m.pendingCards().length;
  assert.equal(m.needCalendarChoice(cals).posted, true);
  assert.equal(m.needCalendarChoice(cals).posted, false, "no duplicate while open");
  assert.equal(m.needIsOpen("calendar-destination"), true);
  const cards = m.pendingCards().slice(cardsBefore);
  assert.equal(cards.length, 1);
  assert.deepEqual(cards[0].options, ["Family", "Compass"], "only writable calendars are offered");
  assert.equal(m.getDestination(), null);
  m.settle(cards[0].id, { allow: true, answer: "Compass" });
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(m.getDestination().calendarId, "c2");
  assert.equal(m.getDestination().name, "Compass");
  assert.equal(m.needIsOpen("calendar-destination"), false);
  // Answered: if the situation changes (destination cleared) it can be asked again, once.
  m.setDestination(null);
  assert.equal(m.needCalendarChoice(cals).posted, true);
  m.settle(m.pendingCards().at(-1).id, { allow: false, answer: "(stopped)" });
});

test("a routine needing a tool gets one approval card that grants exactly that tool", T, async () => {
  const r = mkRoutine({ allowedTools: ["notify_user"] });
  const other = mkRoutine({ allowedTools: ["notify_user"] });
  const before = m.pendingCards().length;
  assert.equal(m.needRoutineTool(r.id, "calendar_list").posted, true);
  assert.equal(m.needRoutineTool(r.id, "calendar_list").posted, false);
  const card = m.pendingCards().slice(before)[0];
  assert.equal(card.kind, "approval");
  m.settle(card.id, { allow: true });
  await new Promise((x) => setTimeout(x, 20));
  assert.deepEqual(m.getRoutine(r.id).allowedTools, ["notify_user", "calendar_list"]);
  assert.deepEqual(m.getRoutine(other.id).allowedTools, ["notify_user"], "other routines untouched");
  // Denying changes nothing.
  m.needRoutineTool(r.id, "web_search");
  m.settle(m.pendingCards().at(-1).id, { allow: false });
  await new Promise((x) => setTimeout(x, 20));
  assert.deepEqual(m.getRoutine(r.id).allowedTools, ["notify_user", "calendar_list"]);
});
