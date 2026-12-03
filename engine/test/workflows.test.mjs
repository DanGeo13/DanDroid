// Workflows: authored once (one AI call, cached), validated against the tool allow-list, approved, compiled to
// a JS module, then run with NO AI. Risky steps wait in the Approval Queue; sign-in uses the person's saved login
// on a visible screen and DanDroid never sees credentials. In-process; every test has a timeout.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { load } from "./_load.mjs";

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "md-wf-"));
const bridge = { calls: [], signedIn: true };
const server = http.createServer((req, res) => {
  let body = "";
  req.on("data", (c) => (body += c));
  req.on("end", () => {
    const send = (o) => (res.writeHead(200, { "content-type": "application/json" }), res.end(JSON.stringify(o)));
    bridge.calls.push({ url: req.url, body: body ? JSON.parse(body) : null });
    if (req.url === "/browser/open") {
      const want = JSON.parse(body).url;
      if (!bridge.signedIn) return send({ url: "https://www.woolworths.com.au/shop/securelogin", title: "Log in", text: "Log in\nEmail\nPassword\nForgot your password?", tab: "t1" });
      return send({ url: want, title: "My orders", text: "My orders\nOrder 123456789 Out for delivery\nArriving today 4pm - 6pm\nTotal $82.10\nVerification code: 482913\nHelp", tab: "t1" });
    }
    send({});
  });
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
process.env.MAUSDROID_DATA_DIR = dataDir;
process.env.MAUSDROID_BRIDGE_URL = `http://127.0.0.1:${server.address().port}`;
process.env.MAUSDROID_BRIDGE_TOKEN = "x";
const m = await load("test/_wf-entry.ts");
m.ensureDefaultBots();
const T = { timeout: 20000 };
after(() => {
  server.closeAllConnections?.();
  server.close();
});

const FLIGHT = JSON.parse(fs.readFileSync(new URL("../../docs/workflows/flight-trip-checklist.json", import.meta.url), "utf8"));
const WOOLIES = JSON.parse(fs.readFileSync(new URL("../../docs/workflows/woolworths-order.json", import.meta.url), "utf8"));
const clone = (o) => JSON.parse(JSON.stringify(o));
const until = async (fn, what, ms = 8000) => {
  const end = Date.now() + ms;
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > end) throw new Error(`timed out: ${what}`);
    await new Promise((r) => setTimeout(r, 25));
  }
};
const pendingFor = (runId) => m.pendingItems().find((q) => q.runId === runId);

// A fake AI for authoring: answers with the example JSON and counts calls.
let aiCalls = 0;
let aiAnswer = "";
m.setCallerForTests(async () => {
  aiCalls++;
  return aiAnswer;
});

test("the allow-list: every tool has a permission entry; the risky ones are never automatic; purchases are blocked", T, () => {
  for (const name of Object.keys(m.TOOLS)) assert.ok(m.PERMISSIONS[name], name);
  assert.equal(m.PERMISSIONS.sendEmail.autoApprove, false);
  assert.equal(m.PERMISSIONS.openLoggedInSite.risk, "high");
  assert.equal(m.PERMISSIONS.openLoggedInSite.requiresUserConfirm, true);
  assert.deepEqual(m.PERMISSIONS.openLoggedInSite.forbidden, ["readPassword", "readOTP", "logCredentials", "sendCredentialsToLLM"]);
  assert.equal(m.PERMISSIONS.purchase.maxAmount, 0);
  assert.equal(m.decide("purchase", { amount: 1 }, {}).action, "deny");
  assert.equal(m.decide("readCalendar", {}, {}).action, "run");
  assert.equal(m.decide("draftEmail", {}, {}).action, "run");
  assert.equal(m.decide("sendEmail", {}, {}).action, "ask");
  assert.equal(m.decide("fetch", {}, {}).action, "deny");
});

test("validator: both examples pass; invented tools, code, passwords, bad templates and missing approvals fail", T, () => {
  assert.deepEqual(m.validateWorkflow(FLIGHT).errors, []);
  assert.deepEqual(m.validateWorkflow(WOOLIES).errors, []);
  const bad = (mutate, re) => {
    const w = clone(FLIGHT);
    mutate(w);
    const v = m.validateWorkflow(w);
    assert.equal(v.ok, false);
    assert.ok(v.errors.some((e) => re.test(e)), `${re}: ${v.errors.join(" | ")}`);
  };
  bad((w) => (w.steps[0].tool = "fetchUrl"), /isn't an allowed tool/);
  bad((w) => (w.steps[0].inputs.text = "eval(trigger.body)"), /can't do/);
  bad((w) => (w.steps[0].inputs.password = "x"), /no input "password"|credential/);
  bad((w) => (w.steps[2].inputs.vars.password = "hunter2"), /credential/);
  bad((w) => (w.steps[0].inputs.text = "{{tell.output}}"), /isn't an earlier step/);
  bad((w) => (w.steps[0].inputs.text = "{{flight.output}}"), /isn't an earlier step/);
  bad((w) => (w.steps[0].inputs.text = "{{constructor.prototype}}"), /isn't a valid reference/);
  bad((w) => delete w.steps[5].needsApproval, /must have "needsApproval": true/);
  bad((w) => delete w.permissions.writeCalendar, /needs the "writeCalendar" permission/);
  bad((w) => (w.trigger = { type: "schedule", match: { kind: "daily", time: "07:00", conditions: "only if it rains" } }), /plain-language conditions/);
  bad((w) => (w.extra = 1), /Unknown field/);
  const wl = (mutate, re) => {
    const w = clone(WOOLIES);
    mutate(w);
    const v = m.validateWorkflow(w);
    assert.ok(!v.ok && v.errors.some((e) => re.test(e)), `${re}: ${v.errors.join(" | ")}`);
  };
  wl((w) => delete w.steps[0].credentialHandling, /chrome-native-autofill-only/);
  wl((w) => (w.steps[0].needsApproval = false), /needsApproval/);
  wl((w) => (w.steps[0].inputs.url = "http://www.woolworths.com.au/login"), /https/);
  wl((w) => (w.steps[0].inputs.url = "{{trigger.url}}"), /written out/);
  wl((w) => w.steps.splice(0, 1), /earlier openLoggedInSite/);
  wl((w) => (w.steps[1].inputs.url = "https://www.coles.com.au/orders"), /same site/);
  wl((w) => (w.steps[0].inputs.purpose = "readPassword then logCredentials"), /can't do/);
});

test("authoring: ONE AI call writes the JSON, a repeat is free (cache), the preview is plain words; nothing runs before approval", T, async () => {
  aiAnswer = "Here you go:\n```json\n" + JSON.stringify({ workflow: FLIGHT, proposedTools: [{ name: "convertCurrency", purpose: "Convert a price to AUD" }] }) + "\n```";
  const d = await m.draftWorkflow("When I get a flight email, build a trip checklist");
  assert.equal(aiCalls, 1);
  assert.deepEqual(d.errors, []);
  assert.match(d.preview.sentence, /^This will: When an email arrives from .*"qantas".* → Pull out the flight details → Check your calendar for clashes/);
  assert.match(d.preview.sentence, /Add it to your calendar \(asks you first\)/);
  assert.equal(m.listProposedTools()[0].name, "convertCurrency");
  assert.equal(m.listProposedTools()[0].status, "pending", "a proposed tool is never created by itself");
  assert.equal(m.listWorkflows().length, 0, "nothing saved before approval");
  const again = await m.draftWorkflow("When I get a flight email, build a trip checklist");
  assert.equal(aiCalls, 1, "the same goal reuses the cached answer");
  assert.equal(again.cached, true);
  m.discardDraft(again.id);
  // The prompt carries only the rules, tools, relevant facts and the goal.
  m.addFact("travel", "I always fly Qantas from Sydney");
  m.addFact("diet", "Sam is vegetarian");
  const p = m.buildAuthoringPrompt("flight email checklist", m.relevantFacts("flight email checklist Qantas"));
  assert.match(p.user, /I always fly Qantas/);
  assert.doesNotMatch(p.user, /vegetarian/, "unrelated facts are left out");
  assert.match(p.system, /credentialHandling": "chrome-native-autofill-only"/);
  // A bad answer is shown with its reasons and can't be approved.
  aiAnswer = JSON.stringify({ workflow: { ...FLIGHT, id: "bad-one", steps: [{ id: "x", tool: "eval", inputs: {} }] } });
  const badDraft = await m.draftWorkflow("do something with code");
  assert.ok(badDraft.errors.length);
  assert.throws(() => m.approveDraft(badDraft.id), /didn't pass the checks/);
  // Approve: codegen writes the module.
  const saved = m.approveDraft(d.id);
  assert.equal(saved.record.activeVersion, 1);
  assert.match(saved.code, /^import \{ addCalendarEvent, buildChecklist, checkCalendarConflict, extractFlight, notifyUser, saveList \} from '\.\.\/tools\/index\.js';$/m);
  assert.match(saved.code, /export async function run\(ctx\) \{/);
  assert.doesNotMatch(saved.code, /fetch|eval|require|process|fs\./);
  assert.ok(fs.existsSync(path.join(dataDir, "workflows", "flight-trip-checklist@v1.js")));
  assert.equal(m.generate({ ...FLIGHT, version: 1 }), saved.code, "codegen is deterministic");
  for (const f of ["flight-trip-checklist", "woolworths-order"]) {
    const j = JSON.parse(fs.readFileSync(new URL(`../../docs/workflows/${f}.json`, import.meta.url), "utf8"));
    assert.equal(fs.readFileSync(new URL(`../../docs/workflows/${f}@v1.js`, import.meta.url), "utf8"), m.generate({ ...j, version: 1 }), `docs example ${f} matches codegen`);
  }
});

test("example a: a flight email runs the workflow with no AI; adding to the calendar waits for Approve; the run is summarised", T, async () => {
  const calls = [];
  m.overrideToolForTests("checkCalendarConflict", async (i) => (calls.push(["clash", i]), { conflict: true, conflictEvent: "Staff meeting", summary: "Clashes with Staff meeting" }));
  m.overrideToolForTests("addCalendarEvent", async (i) => (calls.push(["add", i]), { added: true, summary: `Added "${i.title}" to your calendar` }));
  const before = aiCalls;
  const [run] = await m.handleEmail({
    id: "msg-1",
    from: "Qantas <noreply@qantas.com.au>",
    subject: "Your flight booking confirmation QF401",
    body: "Booking reference: ABC123\nQF401 Sydney (SYD) to Melbourne (MEL)\nDeparts Fri 12 Dec 2026 07:30\nArrives Fri 12 Dec 2026 09:05",
    receivedAt: new Date().toISOString(),
  });
  assert.equal(aiCalls, before, "running needs no AI");
  assert.equal(run.status, "waiting", run.error);
  assert.deepEqual(calls[0], ["clash", { start: "2026-12-12T07:30", end: "2026-12-12T09:05" }]);
  const list = m.listLists()[0];
  assert.equal(list.title, "Trip: QF401 to MEL");
  assert.ok(list.items.includes("Booking reference: ABC123"));
  assert.ok(list.items.includes("Sort out the calendar clash: Staff meeting"));
  assert.ok(list.items.some((s) => /Check in online for QF401/.test(s)));
  assert.ok(m.listAlerts().some((a) => a.title === "Trip: QF401 to MEL" && /Passport/.test(a.body)));
  assert.equal(calls.filter((c) => c[0] === "add").length, 0, "nothing added before approval");
  const q = pendingFor(run.id);
  assert.match(q.title, /add "Flight QF401 SYD to MEL" to your calendar\?/);
  assert.ok(m.pendingCards().some((c) => c.title === q.title), "shown as a card");
  m.resolveItem(q.id, "approved");
  const done = await until(() => (m.getRun(run.id).status === "done" ? m.getRun(run.id) : null), "run done");
  assert.deepEqual(calls.find((c) => c[0] === "add")[1], { title: "Flight QF401 SYD to MEL", start: "2026-12-12T07:30", durationMinutes: 120, location: "SYD airport" });
  assert.deepEqual(done.outputs, {}, "step details are dropped once the run ends");
  assert.match(done.summary, /Trip checklist from flight emails — QF401 SYD→MEL departing 2026-12-12 07:30/);
  assert.ok(m.listSummaries().some((s) => s.text === done.summary));
  const audit = m.listAudit().filter((a) => a.runId === run.id);
  assert.deepEqual(audit.map((a) => a.step).reverse(), ["flight", "clash", "checklist", "save", "tell", "addFlight"]);
  assert.equal(audit.find((a) => a.step === "addFlight").approvedBy, "person");
  assert.equal(audit.find((a) => a.step === "flight").approvedBy, "auto");
  // The same email again does nothing; an unrelated email does nothing.
  assert.deepEqual(await m.handleEmail({ id: "msg-1", from: "qantas", subject: "flight", body: "" }), []);
  assert.deepEqual(await m.handleEmail({ id: "msg-2", from: "Mum", subject: "Dinner Sunday?", body: "" }), []);
});

test("example a, denied: Deny stops the run and nothing is added", T, async () => {
  let added = 0;
  m.overrideToolForTests("addCalendarEvent", async () => (added++, { added: true }));
  const [run] = await m.handleEmail({ id: "msg-3", from: "Jetstar <x@jetstar.com>", subject: "Your itinerary JQ501", body: "JQ501 (SYD) to (OOL) 14 Jan 2027 06:00 arriving 14 Jan 2027 07:25", receivedAt: new Date().toISOString() });
  m.resolveItem(pendingFor(run.id).id, "denied");
  const end = await until(() => (m.getRun(run.id).status === "denied" ? m.getRun(run.id) : null), "denied");
  assert.equal(added, 0);
  assert.match(end.summary, /denied/);
  assert.equal(m.listAudit().find((a) => a.runId === run.id && a.step === "addFlight").approvedBy, "denied");
});

test("example b: Woolworths order — approve sign-in, sign in with the saved login on screen, then the order is read; no credentials anywhere", T, async () => {
  aiAnswer = JSON.stringify({ workflow: WOOLIES, proposedTools: [] });
  const d = await m.draftWorkflow("Check my Woolworths order");
  assert.match(d.preview.sentence, /Open woolworths\.com\.au so you can sign in with your saved login \(DanDroid never sees your password\) \(asks you first\)/);
  m.approveDraft(d.id);
  bridge.calls.length = 0;
  bridge.signedIn = true;
  const r = await m.runGoalText("check my woolworths order please");
  assert.equal(r.ran, "woolworths-order");
  const run = await until(() => m.listRuns().find((x) => x.workflowId === "woolworths-order" && x.status === "waiting"), "waiting for approval");
  const ask = pendingFor(run.id);
  assert.equal(ask.kind, "approve");
  assert.match(ask.title, /sign in to woolworths\.com\.au\?/);
  assert.match(ask.detail, /never sees your password/);
  assert.equal(bridge.calls.filter((c) => c.url === "/login/show").length, 0, "nothing opens before approval");
  m.resolveItem(ask.id, "approved");
  const confirm = await until(() => (pendingFor(run.id)?.kind === "confirm" ? pendingFor(run.id) : null), "sign-in confirm");
  const shown = bridge.calls.find((c) => c.url === "/login/show");
  assert.equal(shown.body.url, "https://www.woolworths.com.au/shop/securelogin", "the visible sign-in screen opened (Google Password Manager fills it)");
  assert.deepEqual(confirm.options, ["Signed in", "Cancel"]);
  m.resolveItem(confirm.id, "answered", "Signed in");
  const done = await until(() => (["done", "failed"].includes(m.getRun(run.id).status) ? m.getRun(run.id) : null), "run done");
  assert.equal(done.status, "done", done.error);
  assert.match(done.summary, /Signed in to woolworths\.com\.au; Order 123456789 Out for delivery/);
  const alert = m.listAlerts().find((a) => a.title === "Your Woolworths order");
  assert.match(alert.body, /Out for delivery/);
  assert.doesNotMatch(alert.body, /482913/, "codes on the page are masked");
  // Audit for the sign-in step: only site, workflow, approval and result.
  const loginAudit = m.listAudit().find((a) => a.runId === run.id && a.tool === "openLoggedInSite");
  assert.equal(loginAudit.input, '{"site":"woolworths.com.au"}');
  assert.equal(loginAudit.output, '{"workflowId":"woolworths-order","userApproved":true,"loginSucceeded":true}');
  // Nothing stored anywhere looks like a credential.
  m.flushAll();
  const stored = fs.readdirSync(dataDir, { recursive: true }).filter((f) => /\.(json|js)$/.test(String(f))).map((f) => fs.readFileSync(path.join(dataDir, String(f)), "utf8")).join("\n");
  assert.doesNotMatch(stored, /482913|hunter2/);
});

test("example b: sign-in not finished -> the run stops before reading; Deny -> the site never opens", T, async () => {
  bridge.signedIn = false;
  const r1 = await m.startRun("woolworths-order", { manual: true });
  m.resolveItem(pendingFor(r1.id).id, "approved");
  const c = await until(() => (pendingFor(r1.id)?.kind === "confirm" ? pendingFor(r1.id) : null), "confirm");
  m.resolveItem(c.id, "answered", "Signed in");
  const end = await until(() => (m.getRun(r1.id).status === "failed" ? m.getRun(r1.id) : null), "failed");
  assert.match(end.error, /Not signed in to woolworths\.com\.au/);
  assert.ok(!m.listAudit().some((a) => a.runId === r1.id && a.tool === "readOrderPage"));
  bridge.calls.length = 0;
  const r2 = await m.startRun("woolworths-order", { manual: true });
  m.resolveItem(pendingFor(r2.id).id, "denied");
  await until(() => m.getRun(r2.id).status === "denied", "denied");
  assert.equal(bridge.calls.filter((x) => x.url === "/login/show").length, 0);
  bridge.signedIn = true;
});

test("a changed module is refused; a goal with no workflow asks instead of calling an AI; changes become v2 with a diff", T, async () => {
  const file = path.join(dataDir, "workflows", "woolworths-order@v1.js");
  const orig = fs.readFileSync(file, "utf8");
  // Fresh name so the module cache doesn't hide the change.
  aiAnswer = JSON.stringify({ workflow: { ...WOOLIES, id: "tamper-check", name: "Tamper check" } });
  m.approveDraft((await m.draftWorkflow("tamper check goal")).id);
  const tf = path.join(dataDir, "workflows", "tamper-check@v1.js");
  fs.writeFileSync(tf, fs.readFileSync(tf, "utf8").replace("readOrderPage(input, ctx)", "notifyUser(input, ctx)"));
  const bad = await m.startRun("tamper-check", {});
  assert.equal(bad.status, "failed");
  assert.match(bad.error, /changed after it was approved/);
  assert.equal(fs.readFileSync(file, "utf8"), orig);

  const before = aiCalls;
  const r = await m.runGoalText("book me a haircut");
  assert.equal(r.asked, true);
  assert.equal(aiCalls, before, "no AI call for an unmatched goal");
  assert.ok(m.pendingCards().some((c) => c.title === "No workflow for this. Want me to create one?"));

  const v2 = clone(WOOLIES);
  v2.steps[2].inputs.title = "Woolies order update";
  aiAnswer = JSON.stringify({ workflow: v2 });
  const d = await m.draftChange("woolworths-order", "call the notification Woolies order update");
  assert.deepEqual(d.diff, { added: [], removed: [], changed: ["tell"], triggerChanged: false });
  m.approveDraft(d.id);
  assert.equal(m.getWorkflow("woolworths-order").activeVersion, 2);
  assert.ok(fs.existsSync(path.join(dataDir, "workflows", "woolworths-order@v2.js")));
  assert.ok(fs.existsSync(file), "v1 is kept");
});

test("memory: facts are searched locally and can be forgotten; the flight extractor reads common formats", T, () => {
  const f = m.addFact("stores", "Woolworths Parramatta");
  assert.ok(m.search("woolworths").some((x) => x.id === f.id));
  assert.equal(m.forget(f.id), true);
  assert.ok(!m.search("woolworths parramatta").some((x) => x.id === f.id));
  assert.throws(() => m.addFact("Not A Category!", "x"));
  assert.deepEqual(m.findDateTimes("Departs Dec 5, 2026 7:15 PM, arrives 2026-12-06T06:40"), ["2026-12-05T19:15", "2026-12-06T06:40"]);
  const v = m.extractFlightInfo("Virgin Australia VA 812 SYD → BNE 3rd January 2027 at 6:00 am. PNR: XY7Z9Q");
  assert.equal(v.flightNumber, "VA812");
  assert.equal(v.from, "SYD");
  assert.equal(v.to, "BNE");
  assert.equal(v.departAt, "2027-01-03T06:00");
  assert.equal(v.bookingRef, "XY7Z9Q");
  assert.equal(m.extractFlightInfo("Lunch on Friday?").found, false);
});
