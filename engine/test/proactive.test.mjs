// Phase 2 (automations): guard rails (consent, daily limit, quiet hours, AI budget), the decision log, edit-before-approve,
// webhook and new-file triggers, check-ins, and "everything off = unchanged". In-process; every test has a timeout.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { load } from "./_load.mjs";

process.env.MAUSDROID_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "md-wf-proactive-"));
const m = await load("test/_proactive-entry.ts");
m.ensureDefaultBots();
const T = { timeout: 20000 };

const until = async (fn, what, ms = 8000) => {
  const end = Date.now() + ms;
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > end) throw new Error(`timed out: ${what}`);
    await new Promise((r) => setTimeout(r, 25));
  }
};
const hhmm = (d) => `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
/** Quiet hours that cover right now (an hour either side, so they may cross midnight). */
const quietNow = () => m.updateSettings((s) => void (s.quietHours = { start: hhmm(new Date(Date.now() - 3600_000)), end: hhmm(new Date(Date.now() + 3600_000)) }));
const quietOff = () => m.updateSettings((s) => void (s.quietHours = null));
const C = (kind, extra = {}) => ({ source: "workflow", name: "Test", why: "because", proposed: "do a thing", kind, ...extra });

// A webhook workflow: tell me (automatic), then add to the calendar (asks first; editable).
const HOOK = {
  id: "hook-calendar",
  name: "Calendar from a webhook",
  goal: "When my form posts, put it in my calendar",
  trigger: { type: "webhook", match: {} },
  steps: [
    { id: "tell", tool: "notifyUser", inputs: { title: "Form: {{trigger.webhook.title}}", body: "{{trigger.webhook.when}}" } },
    { id: "add", tool: "addCalendarEvent", inputs: { title: "{{trigger.webhook.title}}", start: "{{trigger.webhook.when}}", durationMinutes: 30, location: "Home" }, needsApproval: true },
  ],
  permissions: { notify: true, writeCalendar: true },
};
const FILE = {
  id: "file-receipt",
  name: "Receipts",
  goal: "When I add a receipt, tell me",
  trigger: { type: "file", match: { nameHas: ["receipt"], typeHas: ["pdf"] } },
  steps: [{ id: "tell", tool: "notifyUser", inputs: { title: "Receipt added", body: "{{trigger.fileName}}" } }],
  permissions: { notify: true },
};

test("policy: safe defaults, risky kinds can never be automatic, limits are validated", T, () => {
  assert.equal(m.consentFor("notify"), "auto");
  assert.equal(m.consentFor("send"), "ask");
  assert.equal(m.consentFor("calendar"), "ask");
  assert.equal(m.consentFor("purchase"), "never");
  assert.throws(() => m.savePolicy({ consent: { send: "auto" } }), /can't be automatic/);
  assert.throws(() => m.savePolicy({ consent: { purchase: "auto" } }), /can't be automatic/);
  assert.throws(() => m.savePolicy({ consent: { nope: "ask" } }), /Unknown action/);
  assert.throws(() => m.savePolicy({ dailyActionLimit: 0 }), /between 1 and 500/);
  assert.throws(() => m.savePolicy({ heartbeatMinutes: 1 }), /between 5 and 240/);
  assert.equal(m.policy().dailyActionLimit, 20);
  assert.equal(m.policy().heartbeatMinutes, 15);
});

test("quiet hours: same-day and overnight windows, and when they end", T, () => {
  const at = (h, min = 0) => new Date(2026, 11, 3, h, min);
  const day = { start: "13:00", end: "14:00" };
  assert.equal(m.inQuiet(at(13, 30), day), true);
  assert.equal(m.inQuiet(at(14, 0), day), false, "the end minute is outside");
  const night = { start: "22:00", end: "07:00" };
  assert.equal(m.inQuiet(at(23), night), true);
  assert.equal(m.inQuiet(at(3), night), true);
  assert.equal(m.inQuiet(at(7), night), false);
  assert.equal(m.inQuiet(at(12), night), false);
  assert.equal(m.inQuiet(at(3), null), false);
  assert.equal(m.quietEnd(at(23), night).getTime(), new Date(2026, 11, 4, 7, 0).getTime(), "before midnight → tomorrow 07:00");
  assert.equal(m.quietEnd(at(3), night).getTime(), new Date(2026, 11, 3, 7, 0).getTime(), "after midnight → today 07:00");
  assert.equal(m.quietEnd(at(12), night), null);
});

test("check(): never → block, quiet → defer, ask kinds ask, safe kinds run; every verdict is logged with its reason", T, () => {
  quietOff();
  const before = m.listDecisions(2000).length;
  assert.equal(m.check(C("purchase")).action, "block");
  assert.equal(m.check(C("send")).action, "ask");
  assert.equal(m.check(C("notify", { mustAsk: true })).action, "ask", "a step's own rule to ask wins");
  assert.equal(m.check(C("notify")).action, "run");
  quietNow();
  const v = m.check(C("notify"));
  assert.equal(v.action, "defer");
  assert.ok(v.until.getTime() > Date.now());
  assert.equal(m.check(C("purchase")).action, "block", "never is never, even in quiet hours");
  quietOff();
  const log = m.listDecisions(2000);
  assert.equal(log.length - before, 6, "every check is logged");
  const [d] = log;
  assert.deepEqual([d.outcome, d.why, d.proposed, d.kind], ["blocked-consent", "because", "do a thing", "purchase"]);
  assert.match(d.reason, /never happen automatically/);
  assert.equal(log[1].outcome, "deferred-quiet");
  assert.match(log[1].reason, /Quiet hours: waits until/);
});

test("daily limit and AI budget are enforced in code", T, () => {
  quietOff();
  const used = m.actionsToday(m.dayStart(new Date()));
  m.savePolicy({ dailyActionLimit: used + 1 });
  assert.equal(m.check(C("notify")).action, "run");
  const blocked = m.check(C("notify"));
  assert.equal(blocked.action, "block");
  assert.equal(blocked.decision.outcome, "blocked-limit");
  assert.equal(m.actionsToday(m.dayStart(new Date())), used + 1, "blocked actions don't count");
  m.savePolicy({ dailyActionLimit: 500 });

  m.savePolicy({ dailyTokenBudget: 1000 });
  m.recordUsage({ turnId: "t1", bot: "b", provider: "local", model: "x", tier: "", responseCacheHit: false, savings: {}, flags: [], tokensIn: 900, tokensOut: 50, source: "you" });
  assert.equal(m.check(C("routine-run", { usesAi: true })).action, "run", "your own chats don't count against the automation budget");
  m.recordUsage({ turnId: "t2", bot: "b", provider: "local", model: "x", tier: "", responseCacheHit: false, savings: {}, flags: [], tokensIn: 900, tokensOut: 200, source: "automation" });
  assert.equal(m.automationTokensToday(), 1100);
  const b = m.check(C("routine-run", { usesAi: true }));
  assert.equal(b.action, "block");
  assert.equal(b.decision.outcome, "blocked-budget");
  assert.equal(m.check(C("routine-run")).action, "run", "no-AI runs aren't limited by the AI budget");
  m.savePolicy({ dailyTokenBudget: 200000 });
});

test("guard rails off: workflows behave exactly as before and nothing is logged", T, async () => {
  m.disableAllFeatures();
  quietNow();
  m.saveVersion(FILE);
  m.setEnabled(FILE.id, true);
  const before = m.listDecisions(2000).length;
  assert.deepEqual(await m.handleFile({ id: "f0", name: "receipt.pdf", mime: "application/pdf", size: 10 }), [], "file triggers are off");
  // A flight email in quiet hours runs straight away, as before (quiet hours only affect automations with guard rails on).
  m.overrideToolForTests("addCalendarEvent", async () => ({ added: true }));
  m.saveVersion(JSON.parse(fs.readFileSync(new URL("../../docs/workflows/flight-trip-checklist.json", import.meta.url), "utf8")));
  m.setEnabled("flight-trip-checklist", true);
  const [run] = await m.handleEmail({ id: "off-1", from: "Qantas <x@qantas.com.au>", subject: "Your flight booking confirmation QF1", body: "QF1 (SYD) to (LHR) 14 Jan 2027 06:00 arriving 15 Jan 2027 07:25", receivedAt: new Date().toISOString() });
  assert.equal(run.status, "waiting");
  assert.ok(!run.waitingFor?.startsWith("quiet:"), "not held for quiet hours");
  m.resolveItem(m.pendingItems().find((q) => q.runId === run.id).id, "denied");
  quietOff();
  assert.equal(m.listDecisions(2000).length, before);
});

test("webhook: off by default, secret checked, rate limited; quiet hours hold the run and it resumes later", T, async () => {
  m.disableAllFeatures();
  m.saveVersion(HOOK);
  m.setEnabled(HOOK.id, true);
  const h = m.hookFor(HOOK.id);
  assert.equal(h.path, "/api/hooks/hook-calendar");
  assert.equal(h.secret.length, 48);
  assert.equal(h.on, false);
  assert.equal((await m.handleWebhook(HOOK.id, h.secret, {})).status, 404, "switch off → not found");
  m.setFeature("proactive.codo", true);
  assert.equal((await m.handleWebhook(HOOK.id, "wrong", {})).status, 404, "wrong secret → not found");
  assert.equal((await m.handleWebhook("nope", h.secret, {})).status, 404);
  const rotated = m.hookFor(HOOK.id, true).secret;
  assert.notEqual(rotated, h.secret);
  assert.equal((await m.handleWebhook(HOOK.id, h.secret, {})).status, 404, "an old secret stops working after rotating");

  // Quiet hours: the first automatic step waits until they end.
  quietNow();
  const added = [];
  m.overrideToolForTests("addCalendarEvent", async (i) => (added.push(i), { added: true, summary: `Added "${i.title}"` }));
  const r = await m.handleWebhook(HOOK.id, rotated, { title: "Dentist", when: "2026-12-10T09:00", extra: "x".repeat(5000) });
  assert.equal(r.status, 202);
  let run = m.getRun(r.runId);
  assert.equal(run.status, "waiting");
  assert.match(run.waitingFor, /^quiet:/);
  assert.ok(run.resumeAt);
  assert.equal(m.listDecisions(5)[0].outcome, "deferred-quiet");
  assert.equal(m.listDecisions(5)[0].source, "webhook");

  // After quiet hours: tell runs, then the calendar step asks, with fields you can edit.
  quietOff();
  await m.resumeDeferred(new Date(Date.parse(run.resumeAt) + 1000));
  const q = await until(() => m.pendingItems().find((x) => x.runId === r.runId), "approval waiting");
  assert.deepEqual(q.editable, { title: "Dentist", start: "2026-12-10T09:00", location: "Home" });
  assert.equal(added.length, 0, "nothing added before approval");
  assert.equal(m.listDecisions(5)[0].outcome, "asked");

  // Edit then approve: the edited title is what's added; the decision log records "edited".
  assert.equal(m.resolveItem(q.id, "approved", undefined, { title: "Dentist (Dr Lee)", start: "2026-12-10T09:00", nope: "ignored" }), true);
  run = await until(() => (m.getRun(r.runId).status === "done" ? m.getRun(r.runId) : null), "run done");
  assert.equal(added[0].title, "Dentist (Dr Lee)");
  assert.equal(added[0].start, "2026-12-10T09:00");
  assert.equal(added[0].location, "Home");
  const asked = m.listDecisions(50).find((d) => d.waitingOn === q.id);
  assert.equal(asked.response, "edited");
  assert.ok(asked.respondedAt);

  // Rate limit: 30 calls an hour.
  m.overrideToolForTests("addCalendarEvent", async () => ({ added: false }));
  let last;
  for (let i = 0; i < 30; i++) last = await m.handleWebhook(HOOK.id, rotated, { title: `x${i}`, when: "2026-12-11T09:00" });
  assert.equal(last.status, 429);
  for (const it of m.pendingItems().filter((x) => x.workflowId === HOOK.id)) m.resolveItem(it.id, "denied");
  await until(() => m.listDecisions(200).find((d) => d.response === "rejected"), "a rejection is logged");
});

test("a blocked workflow step stops the run with the reason", T, async () => {
  m.setFeature("proactive.codo", true);
  quietOff();
  m.savePolicy({ consent: { calendar: "never" } });
  const r = await m.handleWebhook(HOOK.id, m.hookFor(HOOK.id).secret, { title: "Never", when: "2026-12-12T09:00" }).catch((e) => ({ status: 0, e }));
  if (r.status === 429) {
    // The previous test used up this hour's calls; check the guard with a direct run instead.
    const run = await m.startRun(HOOK.id, { webhook: { title: "Never", when: "2026-12-12T09:00" } });
    const end = await until(() => (["failed", "done"].includes(m.getRun(run.id).status) ? m.getRun(run.id) : null), "run ended");
    assert.equal(end.status, "failed");
    assert.match(end.error, /never happen automatically/);
  } else {
    const end = await until(() => (["failed", "done"].includes(m.getRun(r.runId).status) ? m.getRun(r.runId) : null), "run ended");
    assert.equal(end.status, "failed");
    assert.match(end.error, /never happen automatically/);
  }
  m.savePolicy({ consent: { calendar: "ask" } });
});

test("new-file trigger: only matching files start the workflow", T, async () => {
  m.setFeature("proactive.codo", true);
  quietOff();
  m.saveVersion(FILE);
  m.setEnabled(FILE.id, true);
  assert.deepEqual(await m.handleFile({ id: "f1", name: "holiday.jpg", mime: "image/jpeg", size: 10 }), []);
  assert.deepEqual(await m.handleFile({ id: "f2", name: "receipt.txt", mime: "text/plain", size: 10 }), [], "both name and type must match");
  const [run] = await m.handleFile({ id: "f3", name: "Bunnings receipt.pdf", mime: "application/pdf", size: 99 });
  const end = await until(() => (m.getRun(run.id).status === "done" ? m.getRun(run.id) : null), "file run done");
  assert.equal(end.status, "done");
  assert.ok(m.listAlerts().some((a) => a.title === "Receipt added" && a.body === "Bunnings receipt.pdf"));
  assert.equal(m.listDecisions(5).find((d) => d.source === "file").outcome, "ran");
});

test("routines: quiet hours hold an automatic start for later; 'ask' asks first; 'never' skips with the reason", T, async () => {
  m.setFeature("proactive.codo", true);
  const bot = m.listBots()[0];
  const r = m.createRoutine({ botId: bot.id, title: "Guarded", prompt: "say hi", schedule: { kind: "daily", time: "03:00" } });
  quietNow();
  const held = m.execute(r, "k1", "schedule", { extra: "carry" });
  assert.equal(held.status, "skipped");
  assert.ok(held.retryAt && Date.parse(held.retryAt) > Date.now(), "comes back when quiet hours end");
  assert.equal(held.extra, "carry");
  assert.match(held.error, /Quiet hours/);
  quietOff();

  m.savePolicy({ consent: { "routine-run": "never" } });
  const never = m.execute(r, "k2", "schedule");
  assert.equal(never.status, "skipped");
  assert.match(never.error, /never happen automatically/);

  m.savePolicy({ consent: { "routine-run": "ask" } });
  const ask = m.execute(r, "k3", "schedule");
  assert.equal(ask.error, "Waiting for your OK.");
  const card = m.pendingCards().find((c) => c.title === 'Run "Guarded" now?');
  assert.ok(card, "an approval card is shown");
  m.settle(card.id, { allow: false });
  await until(() => m.listDecisions(20).some((d) => d.waitingOn === card.id && d.response === "rejected"), "rejection logged");
  m.savePolicy({ consent: { "routine-run": "auto" } });
});

test("check-ins: one summary of new things only, held in quiet hours, and failed routines are offered again with approval", T, async () => {
  m.setFeature("proactive.heartbeats", true);
  const bot = m.listBots()[0];
  const r = m.createRoutine({ botId: bot.id, title: "Morning brief", prompt: "brief", schedule: { kind: "daily", time: "06:00" } });
  let mail = [{ key: "mail:1", kind: "mail", line: "Sam: Dinner Sunday?" }];
  m.setGatherersForTests({
    mail: async () => mail,
    calendar: async () => [{ key: "cal:1", kind: "calendar", line: "3:00 pm Dentist" }],
    failed: async () => [{ key: "run:9", kind: "failed", line: '"Morning brief" failed: timeout', routineId: r.id }],
    stale: async () => [],
  });

  quietNow();
  const held = await m.heartbeat();
  assert.match(held.result, /held for quiet hours/);
  quietOff();

  const sent = await m.heartbeat();
  assert.equal(sent.result, "sent");
  assert.equal(sent.fresh, 3, "held findings are sent once quiet hours end");
  const alert = m.listAlerts().find((a) => a.type === "heartbeat");
  assert.match(alert.title, /^Check-in: 1 unread mail, 1 coming up, 1 didn't work/);
  assert.match(alert.body, /Sam: Dinner Sunday\?/);
  const rerun = await until(() => m.pendingCards().find((c) => c.title === 'Run "Morning brief" again?'), "rerun card");
  assert.ok(rerun, "a failed routine is offered again, never rerun by itself");
  m.settle(rerun.id, { allow: false });
  await until(() => m.listDecisions(30).some((d) => d.waitingOn === rerun.id && d.response === "rejected"), "rerun rejection logged");

  assert.equal((await m.heartbeat()).result, "nothing new", "the same things aren't repeated");
  mail = [...mail, { key: "mail:2", kind: "mail", line: "Bank: Statement ready" }];
  const next = await m.heartbeat();
  assert.equal(next.fresh, 1);
  assert.match(next.summary, /Bank: Statement ready/);
  assert.doesNotMatch(next.summary, /Dinner Sunday/);
  assert.equal(m.heartbeatState().lastResult, "sent");
});

test("Automations overview and MEMORY.md export", T, () => {
  const o = m.automationsOverview();
  assert.equal(o.guardRails.on, true);
  assert.ok(o.guardRails.consent.find((c) => c.kind === "send" && c.canAuto === false));
  assert.ok(o.automations.some((a) => a.kind === "workflow" && a.id === HOOK.id));
  assert.ok(o.automations.some((a) => a.kind === "routine" && a.name === "Guarded"));
  assert.ok(o.decisions.length > 5);
  assert.deepEqual(o.templates.map((t) => t.id), ["eod-review", "weekly-summary"]);
  assert.equal(o.templates[0].added, false, "suggestions are never added by themselves");
  m.addTemplate("eod-review");
  assert.equal(m.automationsOverview().templates[0].added, true);
  m.addFact("people", "Sam is my partner");
  try {
    m.addFact("misc", "My bank password is hunter2");
  } catch {
    /* refused already: fine */
  }
  const md = m.memoryMarkdown();
  assert.match(md, /^# MEMORY\.md/m);
  assert.match(md, /Sam is my partner/);
  assert.doesNotMatch(md, /hunter2/, "secret-looking lines are never exported");
});
