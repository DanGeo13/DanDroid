// Task code, helpers, settings DanDroid changes by chat, and the "What I did" log.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { load } from "./_load.mjs";

process.env.MAUSDROID_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "md-tc-"));
const m = await load("test/_taskcode-entry.ts");
const readme = fs.readFileSync(new URL("../../docs/TASK-CODE.md", import.meta.url), "utf8");

/** Stand-in helpers: canned answers, and a record of what the code did. */
function fakeHelpers({ html = '<span class="price">$12.50</span>', json = { daily: { precipitation_probability_max: [80] } }, busy = { busy: true, event: "Dentist" }, file = "name,amount\na,10\nb,2.5\nc,x", parts = { hm: "07:00", wd: 2, ymd: "2026-01-20" }, emails = [], msgs = [], phone = [], events = [] } = {}) {
  const did = { notes: [], state: null, tasks: [], searches: [] };
  const h = {
    fetchText: async () => html,
    fetchJson: async () => json,
    calendarList: async () => ({ calendars: [], problems: [] }),
    calendarBusy: async () => busy,
    readFile: async () => file,
    describeFile: async () => null,
    now: async () => new Date().toISOString(),
    localParts: async () => parts,
    fmtLong: async () => "Tuesday",
    notify: async (t, b) => (did.notes.push(`${t}: ${b}`), true),
    loadState: async () => did.state,
    saveState: async (v) => ((did.state = JSON.parse(JSON.stringify(v))), true),
    emailSearch: async (q) => (did.searches.push(q), { messages: typeof emails === "function" ? emails(q) : emails, problems: [] }),
    messages: async (o = {}) => msgs.filter((x) => !o.needsReply || x.needsReply),
    phoneNotifications: async () => phone,
    calendarEvents: async (from, to, name) => ({ events: events.filter((e) => !name || e.calendar.toLowerCase().includes(name.toLowerCase())), problems: [] }),
    suggestTask: async (t, why) => (did.tasks.push(`${t} | ${why}`), "suggested"),
  };
  return { h, did };
}

test("every worked example runs in the real sandbox and returns a plain sentence", async () => {
  assert.equal(m.EXAMPLES.length, 12);
  for (const e of m.EXAMPLES) {
    const { h } = fakeHelpers();
    const out = await m.runSandboxed(m.exampleBody(e), h);
    assert.ok(typeof out === "string" && out.length > 5 && out.length < 300, `${e.id}: ${out}`);
    assert.equal(m.scriptProblem(m.exampleSource(e)), null, `${e.id} passes the same checks as saved code`);
  }
});

test("examples follow the rules: notify once, remember, and throw a plain reason on bad data", async () => {
  const watch = m.EXAMPLES.find((e) => e.id === "page-watch");
  const { h, did } = fakeHelpers();
  assert.match(await m.runSandboxed(m.exampleBody(watch), h), /Started watching/);
  assert.match(await m.runSandboxed(m.exampleBody(watch), h), /No change/);
  assert.equal(did.notes.length, 0);
  const changed = { ...h, fetchText: async () => '<span class="price">$9.99</span>' };
  assert.match(await m.runSandboxed(m.exampleBody(watch), changed), /changed from \$12\.50 to \$9\.99/);
  assert.equal(did.notes.length, 1);
  await assert.rejects(m.runSandboxed(m.exampleBody(watch), { ...h, fetchText: async () => "<p>new layout</p>" }), /couldn't find the price/);

  const rain = m.EXAMPLES.find((e) => e.id === "threshold-alert");
  const r = fakeHelpers();
  await m.runSandboxed(m.exampleBody(rain), r.h);
  await m.runSandboxed(m.exampleBody(rain), r.h);
  assert.equal(r.did.notes.length, 1, "told once a day, not every run");
  await assert.rejects(m.runSandboxed(m.exampleBody(rain), fakeHelpers({ json: {} }).h), /didn't include/);

  const sum = m.EXAMPLES.find((e) => e.id === "file-digest");
  assert.match(await m.runSandboxed(m.exampleBody(sum), fakeHelpers().h), /3 rows, total \$12\.50 \(1 row without a number/);
});

const ex = (id) => m.EXAMPLES.find((e) => e.id === id);
const run = (id, h) => m.runSandboxed(m.exampleBody(ex(id)), h);
const hoursAgo = (h) => new Date(Date.now() - h * 3600_000).toISOString();

test("deadline watch: warns 3 days before and on the day, once each, and reads the common date formats", async () => {
  const emails = [
    { id: "e1", from: "billing@power.example", subject: "Your invoice", text: "Amount $120.00, payment due by 23 January 2026.", at: hoursAgo(48) },
    { id: "e2", from: "council@town.example", subject: "Notice", text: "Objections must be received by January 22, 2026.", at: hoursAgo(30) },
    { id: "e3", from: "shop@example.com", subject: "Order", text: "Due on 20/01/2026 at the counter.", at: hoursAgo(5) },
    { id: "e4", from: "far@example.com", subject: "Later", text: "Payment due 30 March 2026.", at: hoursAgo(5) },
  ];
  const { h, did } = fakeHelpers({ emails, parts: { hm: "08:00", wd: 2, ymd: "2026-01-20" } });
  assert.match(await run("deadline-watch", h), /Warned about 3 due dates/);
  assert.match(did.notes[0], /TODAY/);
  assert.match(did.notes[0], /in 3 days \(2026-01-23\)/);
  assert.match(did.notes[0], /in 2 days \(2026-01-22\)/);
  assert.doesNotMatch(did.notes[0], /Later/, "a date months away isn't mentioned yet");
  assert.match(await run("deadline-watch", h), /nothing due/, "the same warning isn't repeated");
  assert.equal(did.notes.length, 1);
  const dayOf = { ...h, localParts: async () => ({ hm: "08:00", wd: 5, ymd: "2026-01-23" }) };
  await run("deadline-watch", dayOf);
  assert.match(did.notes[1], /Your invoice: due TODAY/, "one more warning on the day itself");
  await assert.rejects(run("deadline-watch", { ...h, emailSearch: async () => ({ messages: [], problems: ["not connected"] }) }), /couldn't search email/);
});

test("reply watch: says once when the answer or a bounce arrives, and stops after its end date", async () => {
  const none = fakeHelpers({ parts: { hm: "09:00", wd: 1, ymd: "2026-12-14" } });
  assert.match(await run("reply-watch", none.h), /No answer .* yet/);
  assert.equal(none.did.notes.length, 0);
  const answered = fakeHelpers({ parts: { hm: "09:00", wd: 1, ymd: "2026-12-14" }, emails: (q) => (q.startsWith("from:support") ? [{ id: "a1", from: "support@shop.example", subject: "Re: refund", text: "We've processed it.", at: hoursAgo(1) }] : []) });
  assert.match(await run("reply-watch", answered.h), /answered; told the person/);
  assert.match(await run("reply-watch", answered.h), /Already told/);
  assert.equal(answered.did.notes.length, 1);
  const bounced = fakeHelpers({ parts: { hm: "09:00", wd: 1, ymd: "2026-12-14" }, emails: (q) => (q.includes("mailer-daemon") ? [{ id: "b1", from: "mailer-daemon@mail.example", subject: "Undeliverable", text: "", at: hoursAgo(1) }] : []) });
  assert.match(await run("reply-watch", bounced.h), /bounce/);
  const after = fakeHelpers({ parts: { hm: "09:00", wd: 5, ymd: "2027-01-01" } });
  assert.match(await run("reply-watch", after.h), /watch ended/);
  assert.equal(after.did.searches.length, 0, "no searching after the end date");
});

test("waiting on you: only chosen people, only after the wait, one nudge per message, plus a task", async () => {
  const msgs = [
    { id: "m1", service: "whatsapp", sender: "Alex Example", text: "Can you do Thursday?", at: hoursAgo(8), needsReply: true },
    { id: "m2", service: "sms", sender: "Sam Sample", text: "Call me", at: hoursAgo(1), needsReply: true },
    { id: "m3", service: "gmail", sender: "Newsletter", text: "Sale", at: hoursAgo(20), needsReply: true },
  ];
  const { h, did } = fakeHelpers({ msgs });
  assert.match(await run("waiting-on-you", h), /Nudged about 1 waiting message/);
  assert.match(did.notes[0], /Alex Example is waiting/);
  assert.deepEqual(did.tasks, ["Answer Alex Example | Their whatsapp message has waited more than 6 hours."]);
  assert.match(await run("waiting-on-you", h), /No message/);
  assert.equal(did.notes.length, 1);
});

test("security notice, failed automation and missed call: each told once, with the right task", async () => {
  const sec = fakeHelpers({ emails: [{ id: "s1", from: "alerts@service.example", subject: "Security incident: rotate your keys", text: "", at: hoursAgo(2) }] });
  assert.match(await run("security-notice", sec.h), /Flagged 1/);
  assert.match(sec.did.tasks[0], /^Check security notice: Security incident/);
  assert.match(await run("security-notice", sec.h), /No new security notices/);
  assert.equal(sec.did.notes.length, 1);

  const fail = fakeHelpers({ emails: [{ id: "f1", from: "ci@code.example", subject: "Release workflow failed", text: "", at: hoursAgo(1) }] });
  assert.match(await run("automation-failure", fail.h), /one is a release/);
  assert.match(fail.did.notes[0], /don't approve it yet/);
  assert.match(await run("automation-failure", fail.h), /No new/);
  const script = fakeHelpers({ emails: [{ id: "f2", from: "scripts@cloud.example", subject: "Summary of failures for your script", text: "", at: hoursAgo(1) }] });
  await run("automation-failure", script.h);
  assert.match(script.did.notes[0], /^An automation failed/);

  const phone = [{ id: "p1", app: "Phone", title: "Missed call", text: "Missed call from Alex Example", conversation: "", at: hoursAgo(1) }, { id: "p2", app: "Phone", title: "Ongoing call", text: "", conversation: "", at: hoursAgo(1) }];
  const msgs = [{ id: "m1", service: "sms", sender: "Alex Example", text: "Tried to call you about Friday", at: hoursAgo(1), needsReply: true }];
  const call = fakeHelpers({ phone, msgs });
  assert.match(await run("missed-call", call.h), /Followed up 1 missed call/);
  assert.match(call.did.notes[0], /Alex Example called and messaged \(sms\): Tried to call you/);
  assert.equal(call.did.tasks[0], "Call back Alex Example | Missed call; they also sent a sms message.");
  assert.match(await run("missed-call", call.h), /No new missed calls/);
});

test("timetable check: lists timetable entries missing from the calendar and changes nothing", async () => {
  const day = "2026-01-20";
  const t = (hm) => new Date(`${day}T${hm}:00`).toISOString();
  const events = [
    { calendar: "School Timetable", title: "Year 9 Science", start: t("09:00"), end: t("10:00"), allDay: false, location: "" },
    { calendar: "School Timetable", title: "Year 11 Maths", start: t("11:00"), end: t("12:00"), allDay: false, location: "" },
    { calendar: "Main", title: "Year 9 Science", start: t("09:00"), end: t("10:00"), allDay: false, location: "" },
  ];
  const { h, did } = fakeHelpers({ events });
  assert.match(await run("timetable-check", h), /1 of 2 timetable entries aren't on the calendar/);
  assert.match(did.notes[0], /11:00 Year 11 Maths/);
  assert.match(did.notes[0], /Nothing was changed/);
  const weekend = fakeHelpers({ events, parts: { hm: "07:00", wd: 6, ymd: "2026-01-24" } });
  assert.match(await run("timetable-check", weekend.h), /Weekend/);
});

test("one-time codes are never kept or shown to scripts; scripts can suggest tasks but only a few", async () => {
  for (const t of ["Your code is 482913", "482913 is your verification code", "Use 7731 to sign in", "Your PIN is 4421"]) assert.ok(m.looksLikeCode(t), t);
  for (const t of ["Missed call from 0412 345 678", "Your order 12345 has shipped", "Payment due 23 January 2026", "New sign-in to your account from Chrome"]) assert.ok(!m.looksLikeCode(t), t);
  m.addIncoming([
    { key: "otp", pkg: "com.bank.example", app: "Bank", title: "Bank", text: "Your code is 482913", postedAt: Date.now() },
    { key: "call", pkg: "com.phone.example", app: "Phone", title: "Missed call", text: "Missed call from Alex Example", postedAt: Date.now() },
  ]);
  const bot = m.createBot({ name: "Watcher" });
  const h = m.makeHelpers({ id: "rW", botId: bot.id, title: "Call follow-up" });
  const notes = await h.phoneNotifications(2);
  assert.deepEqual(notes.map((n) => n.title), ["Missed call"], "the code notification was never stored");
  await assert.rejects(h.phoneNotifications(0), /1 to 72/);
  await assert.rejects(h.calendarEvents("2026-01-01", "2026-03-01"), /at most 31 days/);
  assert.equal(await h.suggestTask("Call back Alex Example", "Missed call."), "suggested");
  assert.equal(await h.suggestTask("Call back Alex Example", "Missed call."), "already on the list");
  const todo = m.todoGroups().suggested.find((x) => x.title === "Call back Alex Example");
  assert.equal(todo.kind, "task", "it waits in Tasks → Suggested for the person to accept or dismiss");
  assert.equal(todo.by, "Call follow-up");
  await h.suggestTask("Two", "x");
  await assert.rejects(h.suggestTask("Four", "x"), /at most 3 tasks/);
});

test("watching for a reply is plain code, not judgement; drafting a reply still needs the AI", () => {
  const r = (title, prompt) => ({ title, prompt, schedule: { kind: "daily" } });
  assert.equal(m.neverScripted(r("Vendor answer", "Watch for a reply from support until 31 December and tell me once.")), null);
  assert.equal(m.neverScripted(r("Waiting", "Tell me if Alex hasn't replied in 6 hours.")), null);
  assert.match(m.neverScripted(r("Replies", "Draft a reply to each new email.")), /judgement/);
});

test("the right examples are picked for a routine", () => {
  assert.equal(m.pickExamples("Tell me if rain is over 60% tomorrow")[0].id, "threshold-alert");
  assert.equal(m.pickExamples("Watch the price of the bike on this page")[0].id, "page-watch");
  assert.ok(m.pickExamples("anything at all").length >= 1, "always an example to copy");
  assert.equal(m.pickExamples("Warn me before the invoice due date")[0].id, "deadline-watch");
  assert.equal(m.pickExamples("Tell me once when I hear back from the shop, until Friday")[0].id, "reply-watch");
  assert.equal(m.pickExamples("Follow up missed calls")[0].id, "missed-call");
  assert.equal(m.pickExamples("Compare the school timetable with my calendar and list what's missing")[0].id, "timetable-check");
  assert.equal(m.pickExamples("Security breach emails: rotate keys")[0].id, "security-notice");
});

test("the README's rules are the rules DanDroid uses, word for word", () => {
  const section = readme.split("## The rules")[1].split("\n## ")[0];
  const lines = section.split("\n").filter((l) => l.startsWith("- ")).map((l) => l.slice(2));
  assert.deepEqual(lines, m.TASK_CODE_RULES);
  for (const e of m.EXAMPLES) assert.ok(readme.includes(e.title), `README lists ${e.title}`);
});

test("saved code is one arrow function; older saved bodies still run", async () => {
  assert.match(m.asBody("async ({ notify }) => { return 'x'; }"), /^return await \(async/);
  assert.equal(m.asBody('return "old";'), 'return "old";');
  assert.equal(await m.runSandboxed(m.asBody("async ({ now }) => { await now(); return 'ran'; }"), fakeHelpers().h), "ran");
});

test("saved state: kept per routine, small, and never secret-looking", async () => {
  const bot = m.createBot({ name: "State bot" });
  const a = m.makeHelpers({ id: "rA", botId: bot.id, title: "A" });
  const b = m.makeHelpers({ id: "rB", botId: bot.id, title: "B" });
  assert.equal(await a.loadState(), null);
  await a.saveState({ price: 3 });
  assert.deepEqual(await a.loadState(), { price: 3 });
  assert.equal(await b.loadState(), null);
  await assert.rejects(a.saveState({ big: "x".repeat(5000) }), /under 4000/);
  await assert.rejects(a.saveState({ note: "password: hunter2hunter2" }), /key or password/);
});

test("helpers: start for one job, never looser than the starter, no helpers of helpers, a limit, and they close", () => {
  const main = m.createBot({ name: "Starter", approvalMode: "auto" });
  const { bot } = m.startHelper({ byBot: main.id, name: "Finder", job: "Find three dentists near work", closeWhen: "chat" });
  assert.ok(bot.helper);
  assert.equal(bot.approvalMode, "ask-risky", "a helper never runs without asking when its starter would");
  assert.throws(() => m.startHelper({ byBot: bot.id, name: "Sub", job: "x" }), /can't start helpers/);
  assert.throws(() => m.startHelper({ byBot: main.id, name: "Finder", job: "x" }), /already a bot called/);
  assert.throws(() => m.startHelper({ byBot: main.id, name: "Late", job: "x", closeWhen: "date", days: 90 }), /1 to 30/);
  // Closes when the main chat moves on, and tells the starter.
  m.chatChanged(main.id);
  assert.equal(m.getBot(bot.id), undefined);
  assert.match(m.messages(main.id).at(-1).text, /Helper Finder closed/);
  // Dated helpers close when their time is up.
  const dated = m.startHelper({ byBot: main.id, name: "Weekly", job: "Check prices", closeWhen: "date", days: 2 }).bot;
  assert.equal(m.sweepHelpers(new Date(Date.now() + 86_400_000)), 0);
  assert.ok(m.getBot(dated.id));
  // Limit.
  const more = [1, 2, 3].map((i) => m.startHelper({ byBot: main.id, name: `H${i}`, job: "x", closeWhen: "date", days: 5 }).bot);
  assert.throws(() => m.startHelper({ byBot: main.id, name: "H5", job: "x" }), new RegExp(`already ${m.MAX_HELPERS} helpers`));
  for (const h of more) m.closeHelper(h.id, "test");
  m.closeHelper(dated.id, "test");
  assert.equal(m.helperList().length, 0);
});

test("settings by chat: DanDroid changes them, checks the value, flags loosening, and logs how to undo", async () => {
  const names = m.listSelfSettings().map((s) => s.name);
  for (const n of ["quiet_hours", "read_replies", "daily_action_limit", "local_only"]) assert.ok(names.includes(n), n);
  const r = m.changeSelfSetting("quiet_hours", "22:00-06:30", "Main");
  assert.equal(r.after, "22:00-06:30");
  assert.throws(() => m.changeSelfSetting("quiet_hours", "late"), /./);
  assert.throws(() => m.changeSelfSetting("no_such", "1"), /no setting called/);
  const limit = m.listSelfSettings().find((s) => s.name === "daily_action_limit").value;
  assert.ok(m.loosening("daily_action_limit", String(limit + 50)), "raising a safety limit needs an OK");
  assert.equal(m.loosening("daily_action_limit", String(Math.max(1, limit - 1))), null, "tightening doesn't");
  const log = await m.processLog(1);
  const entry = log.entries.find((e) => /Quiet hours/.test(e.what));
  assert.match(entry.detail, /off → 22:00-06:30 \(to undo/);
});

test("What I did: who started it, secrets hidden, routine runs not counted twice, and a shareable report", async () => {
  m.logAction({ who: "you", by: "Main", what: "Sign in, the code is 123456", why: "password: abc12345", tools: ["Browser"], outcome: "failed" });
  const at = new Date(Date.now() - 1000).toISOString(), end = new Date().toISOString();
  m.logTask({ title: "Weather", source: "routine:abc", botName: "Main", helper: false, status: "completed", at, endedAt: end, steps: [] });
  m.logTask({ title: "Find a plumber", source: "you", botName: "Main", helper: false, status: "completed", at, endedAt: end, steps: [{ stage: "act", capability: "web", source: "Web search", summary: "" }] });
  const { entries, counts, failures } = await m.processLog(1);
  assert.ok(!entries.some((e) => e.what === "Weather"), "routine runs are logged by the scheduler, not twice");
  assert.ok(entries.some((e) => e.what === "Find a plumber" && e.who === "you" && e.tools.includes("Web search")));
  const secret = entries.find((e) => e.what.startsWith("Sign in"));
  assert.doesNotMatch(JSON.stringify(secret), /123456|abc12345/);
  assert.ok(counts.you >= 2 && failures >= 1);
  const report = await m.processLogReport(1, "0.0.0");
  assert.match(report, /# What DanDroid did/);
  assert.match(report, /Find a plumber/);
});

test("time estimates only for longer jobs with enough history", () => {
  assert.equal(m.estimate(["calendar"], 0), null);
  const t0 = Date.now();
  for (const mins of [3, 4, 5]) m.logTask({ title: "Plan", source: "you", botName: "Main", helper: false, status: "completed", at: new Date(t0 - mins * 60000).toISOString(), endedAt: new Date(t0).toISOString(), steps: [{ stage: "act", capability: "calendar", summary: "" }] });
  const e = m.estimate(["calendar"], 60_000);
  assert.equal(e.typicalMs, 4 * 60000);
  assert.equal(e.leftMs, 3 * 60000);
  assert.equal(m.estimate(["calendar"], 10 * 60000).leftMs, 0, "never a negative countdown");
  assert.equal(m.estimate(["web"], 0), null, "short jobs (the plumber search took a second) get no estimate");
});

test("earlier chats: listed newest first with a title, and reopening keeps the current chat", () => {
  const bot = m.createBot({ name: "Chatty" });
  m.addMessage(bot.id, { role: "user", text: "What's on **Friday**?" });
  m.addMessage(bot.id, { role: "assistant", text: "Soccer at 9." });
  const first = m.archiveChat(bot.id);
  m.addMessage(bot.id, { role: "user", text: "Second chat" });
  const list = m.chatList(bot.id);
  assert.equal(list[0].title, "What's on Friday?");
  m.reopenChat(bot.id, first.id);
  assert.equal(m.messages(bot.id)[0].text, "What's on **Friday**?");
  assert.equal(m.history(bot.id).length, 2, "the AI remembers the reopened chat");
  assert.deepEqual(m.chatList(bot.id).map((c) => c.title), ["Second chat"], "the chat you left is saved, not lost");
  const h = m.historyFrom([{ role: "assistant", text: "hi" }, { role: "user", text: "a" }, { role: "user", text: "b" }, { role: "assistant", text: "x", status: "error" }]);
  assert.equal(h.length, 1);
  assert.equal(h[0].content[0].text, "a\n\nb");
});

test("a routine with an end date pauses itself (not deleted) once the date passes, and says so", async () => {
  const bot = m.createBot({ name: "Ender" });
  const r = m.createRoutine({ botId: bot.id, title: "Price watch", prompt: "check", schedule: { kind: "alert", alert: { source: "Shop" } }, endsAt: new Date(Date.now() + 2 * 86_400_000).toISOString() });
  m.tick(new Date(Date.now() + 86_400_000));
  assert.equal(m.getRoutine(r.id).enabled, true, "still running before its end date");
  m.tick(new Date(Date.now() + 3 * 86_400_000));
  assert.equal(m.getRoutine(r.id).enabled, false);
  const log = await m.processLog(1);
  assert.ok(log.entries.some((e) => e.what === 'Stopped "Price watch" on its end date'));
});

test("phone-only requests always fit the phone model's memory, even with a huge playbook and a long chat", () => {
  const long = (n, w) => Array.from({ length: n }, (_, i) => `${w} ${i} `.repeat(20)).join("\n");
  const history = Array.from({ length: 40 }, (_, i) => ({ role: i % 2 ? "assistant" : "user", content: [{ type: "text", text: `turn ${i} ` + "words ".repeat(200) }] }));
  for (const ctx of [4096, 8192]) {
    const fit = m.fitLocalRequest({ persona: "You are Main.", name: "Main", playbook: long(400, "rule"), core: long(50, "fact"), clock: "It is Saturday.", history, prompt: "What should I cook tonight?", ctx });
    const chars = fit.system.length + JSON.stringify(fit.history.map((x) => x.content)).length + fit.prompt.length;
    assert.ok(chars / 3 + fit.maxTokens <= ctx, `ctx ${ctx}: about ${Math.round(chars / 3)} tokens plus ${fit.maxTokens} for the reply`);
    assert.ok(fit.system.includes(m.LOCAL_ONLY_RULES), "it's told it's the only AI and has no tools");
    assert.match(fit.system, /shortened for the phone's AI/, "the playbook was clipped, not dropped silently");
    assert.ok(fit.history.length > 0 && fit.history[0].role === "user", "recent chat still fits, starting with the person");
    assert.equal(fit.history.at(-1).content[0].text.slice(0, 7), "turn 39", "the newest turns are kept");
    assert.equal(fit.prompt, "What should I cook tonight?");
  }
  const huge = m.fitLocalRequest({ persona: "", name: "Main", playbook: "", core: "", clock: "", history: [], prompt: "x".repeat(60_000), ctx: 4096 });
  assert.match(huge.prompt, /too long for the phone's AI/);
});

test("the phone's AI: routine runs stay out of its memory, written-out tool calls are never shown, days read right", () => {
  const bot = m.createBot({ name: "Phoney" });
  m.addMessage(bot.id, { role: "user", text: "hi", source: "you" });
  m.addMessage(bot.id, { role: "assistant", text: "Hello!" });
  m.addMessage(bot.id, { role: "user", text: "In connected work Gmail only, find messages from notifications… (This is your routine)", source: "routine: File new notifications" });
  m.addMessage(bot.id, { role: "assistant", text: "Filed 3 messages." });
  m.addMessage(bot.id, { role: "user", text: "what is the weather tomorrow", source: "you" });
  const h = m.phoneHistory(bot.id, 1);
  assert.deepEqual(h.map((x) => x.content.at(-1).text), ["hi", "Hello!"], "the routine and its answer are left out; the new question is sent separately");
  assert.equal(m.stripToolMarkup("<tool_call>\n<function=dandroid_gateway>\n<parameter=action>\nroutine_run_now\n</parameter>\n</function>\n</tool_call>"), "");
  assert.equal(m.stripToolMarkup("Sure. <tool_call><function=x>"), "Sure.");
  const sat = new Date("2026-12-12T02:00:00Z");
  assert.notEqual(m.dayFor("tomorrow", sat), m.dayFor("today", sat));
  assert.match(m.dayFor("monday", sat), /^\d{4}-\d{2}-\d{2}$/);
  assert.throws(() => m.dayFor("someday", sat), /today, tomorrow/);
  assert.equal(m.describeCode(61), "showers");
});

test("quick answers: clear everyday requests are answered by plain code; anything else goes to the AI", () => {
  const q = m.quickRequest;
  assert.deepEqual(q("What is the weather tomorrow?"), { kind: "weather", day: "tomorrow" });
  assert.deepEqual(q("what's the weather tomorrow"), { kind: "weather", day: "tomorrow" });
  assert.deepEqual(q("Will it rain in Parramatta on Friday?"), { kind: "weather", day: "friday", place: "parramatta" });
  assert.deepEqual(q("weather in Bondi Beach"), { kind: "weather", day: "today", place: "bondi beach" });
  assert.deepEqual(q("Hey Main, what's the forecast for tomorrow"), { kind: "weather", day: "tomorrow" });
  assert.deepEqual(q("What time is it?"), { kind: "clock" });
  assert.deepEqual(q("what's on today"), { kind: "calendar", day: "today" });
  assert.deepEqual(q("What do I have on tomorrow?"), { kind: "calendar", day: "tomorrow" });
  assert.deepEqual(q("show my tasks"), { kind: "tasks" });
  assert.deepEqual(q("Please add buy milk to my tasks"), { kind: "add-task", title: "buy milk" });
  // Weather warnings are a plain-code check (weather_warnings), not a forecast.
  assert.deepEqual(q("Check the weather warnings"), { kind: "check", tool: "weather_warnings" });
  for (const t of ["Tell me if it rains tomorrow", "Every morning send me the weather", "Remind me to take an umbrella", "Why is it so hot", "I love sunny days", "Write a poem about rain", "What's the best umbrella to buy on a website that ships fast and is cheap and good quality?"])
    assert.equal(q(t), null, t);
});
