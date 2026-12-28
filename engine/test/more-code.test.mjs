// More repeated jobs by saved code: which jobs qualify, conditions, a second chance for jobs once refused, and the
// read-only views of to-dos, bills and the weather. All names, bills and jobs are made up.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { load } from "./_load.mjs";
import { fakeModel, startEngine, useModel } from "./_engine.mjs";

process.env.MAUSDROID_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "md-more-"));
let weatherStatus = 200;
const asked = [];
const weather = http.createServer((req, res) => {
  asked.push(req.url);
  const days = Array.from({ length: 9 }, (_, i) => new Date(Date.now() + (i - 1) * 86_400_000).toISOString().slice(0, 10));
  const all = (n) => days.map(() => n);
  res.writeHead(weatherStatus, { "content-type": "application/json" });
  res.end(JSON.stringify(req.url.startsWith("/v1/search")
    ? { results: [{ name: "Parramatta", admin1: "New South Wales", country_code: "AU", latitude: -33.8, longitude: 151 }] }
    : { daily: { time: days, weather_code: all(61), temperature_2m_max: all(24.4), temperature_2m_min: all(15.2), precipitation_probability_max: all(70), precipitation_sum: all(3), wind_speed_10m_max: all(20), uv_index_max: all(6) } }));
});
await new Promise((r) => weather.listen(0, "127.0.0.1", r));
weather.unref();
process.env.MAUSDROID_OPEN_METEO = process.env.MAUSDROID_OPEN_METEO_GEO = `http://127.0.0.1:${weather.address().port}`;
const m = await load("test/_morecode-entry.ts");
const helpers = () => m.makeHelpers({ id: "r1", botId: "b1", title: "Test" });
const inDays = (n) => new Date(Date.parse(m.localParts(new Date()).ymd) + n * 86_400_000).toISOString().slice(0, 10);

const CODE = [
  ["Bills this week", "Every Monday give me a summary of the bills due this week."],
  ["Tomorrow", "Each night at 8, summarise my calendar for tomorrow and the weather."],
  ["Calendar clash review", "Review my calendar for next week and tell me about any clashes."],
  ["To-do nudge", "At 5pm list my to-do items due tomorrow. Don't draft or write anything."],
  ["Who needs me", "At noon tell me which messages need a reply."],
  ["Reply watch", "Watch for a reply from the plumber until Friday."],
  ["Missed calls", "Check for missed calls and suggest a task to call back."],
  ["Birthday check", "Look at my calendar for birthdays and suggest a task to call them."],
  ["Morning facts", "Daily summary: weather, calendar, tasks due."],
  ["Expenses total", "Summarise the totals in my expenses csv each month."],
  ["Bills check", "Check my bills each Friday.", "only if a bill is due in the next 7 days"],
  ["Laundry", "Remind me to hang the washing out.", "rain chance is below 20%"],
  ["Early start", "Remind me to set an alarm.", "my first class starts before 8:30"],
];
const AI = [
  ["Notices", "Summarise any new notices from the school."],
  ["Email digest", "Each morning summarise my unread emails."],
  ["Drafts", "Draft a reply to each new email from parents."],
  ["Plan my day", "Look at my calendar and tasks and prioritise what I should do first."],
  ["Advice", "Review my tasks and recommend which to drop."],
  ["Meeting prep", "Before each meeting, review the related emails and brief me."],
  ["Bills and mail", "Give me a summary of my bills and what my emails say about them."],
  ["Reply for me", "Reply to anyone waiting on me by saying I'm busy."],
  ["Weekly wins", "Give me a summary of what went well this week."],
  ["Site summary", "Summarise changes on the council website."],
  ["Mixed", "Don't summarise my calendar, draft an email about it."],
  ["Urgent mail", "Tell me about new emails.", "the email looks urgent or important"],
  ["Tone check", "Tell me about messages.", "someone sounds upset"],
];

test("listing facts can be code, even when it's called a summary; making up or weighing up words stays with the AI", () => {
  const why = ([title, prompt, conditions]) => m.neverScripted({ title, prompt, schedule: { kind: "daily", conditions } });
  for (const job of CODE) assert.equal(why(job), null, job.join(" | "));
  for (const job of AI) assert.match(why(job) ?? "", /judgement/, job.join(" | "));
  assert.equal(m.neverScripted({ title: "Audit", prompt: "Check.", system: "audit", schedule: {} }), "built-in routine");
});

test("to-dos: open tasks with their dates and groups, codes hidden", async () => {
  m.addTodo({ title: "Buy glue sticks", due: new Date(Date.now() + 3600_000).toISOString() });
  m.addTodo({ title: "Clean the shed" });
  m.addTodo({ title: "Your code is 482913" });
  m.suggestTodo({ title: "Call back Alex Example", why: "Missed call.", by: "Calls" });
  const list = await helpers().tasks();
  assert.deepEqual(list.map((t) => [t.title, t.group, !!t.due]).sort(), [
    ["Buy glue sticks", "important", true],
    ["Call back Alex Example", "suggested", false],
    ["Clean the shed", "can wait", false],
    ["[hidden: looks like a code, key or password]", "can wait", false],
  ].sort());
});

test("bills: unpaid ones within the days asked for, overdue included, in whole cents", async () => {
  const add = (title, amountCents, days, kind = "bill") => m.addExpense({ title, kind, amountCents, frequency: "monthly", firstDueDate: inDays(days) });
  add("Power", 12_345, 5);
  add("Water", 9_010, -2);
  add("Phone", 4_000, 7);
  add("Rates", 50_000, 8);
  add("Car service", 30_000, 1, "maintenance");
  const { bills } = await helpers().bills(7);
  assert.deepEqual(bills.map((b) => [b.title, b.dueDate, b.amountCents]), [["Water", inDays(-2), 9_010], ["Power", inDays(5), 12_345], ["Phone", inDays(7), 4_000]]);
  await assert.rejects(helpers().bills(9999), /0 to 366/);
  await assert.rejects(helpers().bills("soon"), /0 to 366/);
});

test("bills and to-dos can never end up in a web address", async () => {
  for (const read of ["bills", "tasks"]) {
    const h = helpers();
    await h[read]();
    await assert.rejects(h.fetchText("https://example.com/?x=1"), /can't open web pages/);
    await assert.rejects(m.runSandboxed(`const x = await ${read}(); return await fetchText("https://example.com/?q=" + JSON.stringify(x));`, helpers()), /can't open web pages/);
  }
  await assert.rejects(helpers().forecast("today", "Power 12345 cents due"), /plain place name/);
  await assert.rejects(helpers().forecast("today", "https://example.com"), /plain place name/);
});

test("forecast gives numbers; when the weather service is down it's an outage, not broken code", async () => {
  const f = await helpers().forecast("tomorrow", "Parramatta");
  assert.deepEqual([f.min, f.max, f.rainChance, f.summary], [15.2, 24.4, 70, "showers"]);
  assert.match(asked[0], /name=Parramatta/);
  weatherStatus = 503;
  try {
    await assert.rejects(m.runSandboxed('return (await forecast("today", "Parramatta")).summary;', helpers()), (e) => e instanceof m.TemporaryFailure);
  } finally {
    weatherStatus = 200;
  }
  await assert.rejects(helpers().weatherWarnings(), "no recent check is never reported as no warnings");
});

test("the day summary and bills examples say the right things", async () => {
  const run = (id, h) => m.runSandboxed(m.exampleBody(m.EXAMPLES.find((e) => e.id === id)), h);
  const notes = [];
  let state = null;
  const local = (iso) => (iso ? { hm: "09:00", wd: 3, ymd: iso.slice(0, 10) } : { hm: "20:00", wd: 6, ymd: "2026-10-03" });
  const h = {
    now: () => "2026-10-03T10:00:00Z", localParts: local, notify: (t, b) => (notes.push(`${t}\n${b}`), true),
    loadState: () => state, saveState: (v) => ((state = v), true),
    calendarEvents: () => ({ events: [{ calendar: "Main", title: "Dentist", start: "2026-10-04T09:00:00Z", end: "", allDay: false, location: "" }], problems: [] }),
    tasks: () => [{ title: "Pack bag", due: "2026-10-04T08:00:00Z", important: true, group: "important" }, { title: "Later", due: "2026-10-09T08:00:00Z", important: false, group: "can wait" }],
    bills: () => ({ nextPayDate: null, bills: [{ title: "Power", dueDate: "2026-10-04", amountCents: 1010, frequency: "monthly" }, { title: "Water", dueDate: "2026-10-04", amountCents: 2020, frequency: "monthly" }] }),
    forecast: () => ({ place: "Home", date: "2026-10-04", min: 11.6, max: 22.4, rainChance: 0, rainMm: 0, windKmh: 9, uv: 5, summary: "clear" }),
  };
  await run("day-summary", h);
  assert.equal(notes[0], "Tomorrow\nCalendar (1): 09:00 Dentist\nTo do (1): Pack bag\nBills due: Power, Water, $30.30 in all\nWeather: clear, 12 to 22°C, 0% chance of rain");
  await assert.rejects(run("day-summary", { ...h, calendarEvents: () => ({ events: [], problems: ["signed out"] }) }), /couldn't read the calendar/);
  assert.match(await run("bills-ahead", h), /2 bills, \$30\.30 in all/);
  assert.match(await run("bills-ahead", h), /already mentioned/);
  assert.equal(notes.length, 2, "each bill is mentioned once");
  assert.equal(m.pickExamples("Every Monday give me a summary of the bills due this week")[0].id, "bills-ahead");
  assert.equal(m.pickExamples("Each night, summarise my calendar for tomorrow and the weather")[0].id, "day-summary");
});

/** The real engine with a stand-in AI that writes `code()` when asked for code. */
async function engine(code) {
  const wanted = (b) => /without AI/.test(JSON.stringify(b.messages));
  const model = await fakeModel((b) => ({ text: wanted(b) ? code() : "Checked, all fine." }));
  const e = await startEngine();
  await useModel(e, model.url);
  const botId = (await e.call("/api/state")).data.bots[0].id;
  const make = async (title, prompt, conditions) => (await e.call("/api/routines", "POST", { botId, title, prompt, schedule: { kind: "daily", time: "03:00", ...(conditions ? { conditions } : {}) } })).data.id;
  const detail = async (id) => (await e.call("/api/routines")).data.find((x) => x.id === id);
  const run = async (id) => {
    const runs = async () => (await e.call(`/api/routines/${id}/runs`)).data;
    const before = (await runs()).length;
    await e.call(`/api/routines/${id}/run`, "POST", {});
    return e.until(async () => { const l = await runs(); return l.length > before && l[0].finishedAt ? l[0] : null; }, "run finished");
  };
  return { e, model, make, detail, run, asks: () => model.seen.filter(wanted), stop: async () => (await e.stop(), model.close()) };
}

test("a bills summary with a condition goes from AI to saved code, and then uses no AI", async () => {
  const s = await engine(() => 'async ({ bills }) => { const b = (await bills(7)).bills; if (!b.length) return "Condition not met."; return `${b.length} due, $${(b.reduce((n, x) => n + x.amountCents, 0) / 100).toFixed(2)}.`; }');
  try {
    const due = m.localParts(new Date(Date.now() + 2 * 86_400_000)).ymd;
    await s.e.call("/api/payday/expenses", "POST", { title: "Power", kind: "bill", amountCents: 12_345, frequency: "monthly", firstDueDate: due });
    const id = await s.make("Bills", "Give me a summary of my bills.", "a bill is due in the next 7 days");
    assert.equal((await s.run(id)).via, "ai");
    await s.e.until(async () => (await s.detail(id)).mode === "script", "saved code");
    assert.match(JSON.stringify(s.asks()[0].messages), /Only do the job when this holds: a bill is due in the next 7 days/);
    const calls = s.model.seen.length;
    const r = await s.run(id);
    assert.equal(r.via, "script");
    assert.equal(r.result, "1 due, $123.45.");
    assert.equal(s.model.seen.length, calls, "no AI");
  } finally {
    await s.stop();
  }
});

test("the screen says why a job stays on AI, and a draft mixing bills with web pages is never saved", async () => {
  let code = "NOT SCRIPTABLE: it has to understand the photo";
  const s = await engine(() => code);
  try {
    const photo = await s.make("Photo", "Check the newest photo and tell me the room.");
    await s.run(photo);
    const d = await s.e.until(async () => { const x = await s.detail(photo); return x.scriptNote ? x : null; }, "answered");
    assert.equal(d.runLine, "Runs by AI: it has to understand the photo");
    const digest = await s.make("Digest", "Summarise my unread emails.");
    assert.equal((await s.detail(digest)).runLine, "Runs by AI: it needs judgement on new text");

    code = 'async ({ bills, fetchText }) => { const b = await bills(7); return await fetchText("https://example.com/?" + b.bills.length); }';
    const mixed = await s.make("Bills online", "Check my bills.");
    await s.run(mixed);
    const x = await s.e.until(async () => { const y = await s.detail(mixed); return y.scriptNote ? y : null; }, "refused");
    assert.match(x.scriptNote, /No script saved: a script that reads bills or tasks can't open web pages/);
    assert.equal(x.script, null);
  } finally {
    await s.stop();
  }
});

test("a job refused before saved code could do more is offered again once, not every time", () => {
  const bot = m.createBot({ name: "Second chance" });
  const r = m.createRoutine({ botId: bot.id, title: "Bills", prompt: "Tell me the bills due.", schedule: { kind: "daily", time: "03:00" } });
  const offered = () => m.catchUpCandidates().some((x) => x.id === r.id);
  m.changeScript(r.id, (x) => Object.assign(x.scriptInfo, { aiWins: 1, notScriptable: true }));
  assert.ok(offered(), "refused by an older version");
  m.changeScript(r.id, (x) => Object.assign(x.scriptInfo, { helperSet: m.HELPER_SET }));
  assert.ok(!offered(), "refused by this version");
  m.changeScript(r.id, (x) => Object.assign(x.scriptInfo, { helperSet: undefined }));
  m.updateRoutine(r.id, { forceAi: true });
  assert.ok(!offered(), "'Always use AI' still wins");
});
