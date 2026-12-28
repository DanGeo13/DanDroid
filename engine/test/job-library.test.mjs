// The job library ("Things to ask"): every job has working code behind it. Sums are checked against answers worked out by
// hand, lookups against a made-up calendar, tasks, bills and weather. All names, events and amounts are made up.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fakeComposio } from "./_composio.mjs";
import { startEngine } from "./_engine.mjs";
import { load } from "./_load.mjs";

process.env.TZ = "Australia/Sydney";
process.env.MAUSDROID_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "md-lib-"));
// Wednesday 9 December 2026, 10 am in Sydney.
const NOW = new Date("2026-12-09T10:00:00+11:00");
const DAYS = ["09", "10", "11", "12", "13", "14", "15", "16"].map((d) => `2026-12-${d}`);
let weatherDown = false;
const weather = http.createServer((req, res) => {
  res.writeHead(weatherDown ? 500 : 200, { "content-type": "application/json" });
  const name = new URL(req.url, "http://x").searchParams.get("name");
  res.end(JSON.stringify(req.url.startsWith("/v1/search") ? { results: [{ name, country_code: "AU", latitude: name === "Orange" ? -33.3 : -33.8, longitude: 151 }] } : { daily: {
    time: DAYS, weather_code: [0, 61, 1, 2, 0, 3, 0, 0], temperature_2m_max: [24, 19, 35, 22, 26, 21, 20, 40], temperature_2m_min: [15, 9, 18, 13, 14, 12, 11, 20],
    precipitation_probability_max: [5, 80, 10, 0, 20, 30, 35, 0], precipitation_sum: [0, 12, 0, 0, 0, 1, 1, 0], wind_speed_10m_max: [15, 45, 20, 10, 25, 30, 12, 5], uv_index_max: [8, 2, 11, 7, 9, 6, 5, 12] } }));
});
await new Promise((r) => weather.listen(0, "127.0.0.1", r));
weather.unref();
process.env.MAUSDROID_OPEN_METEO = process.env.MAUSDROID_OPEN_METEO_GEO = `http://127.0.0.1:${weather.address().port}`;

const ev = (summary, start, end, location) => ({ summary, location, start: start.length > 10 ? { dateTime: `${start}:00+11:00` } : { date: start }, end: end.length > 10 ? { dateTime: `${end}:00+11:00` } : { date: end } });
const EVENTS = {
  Personal: [
    ev("Dentist check-up", "2026-11-02T09:00", "2026-11-02T09:30"),
    ev("Staff meeting", "2026-12-09T11:00", "2026-12-09T12:00", "Library, 1 Example St"),
    ev("Planning", "2026-12-09T12:00", "2026-12-09T13:00", "Room 4"),
    ev("Choir", "2026-12-09T18:00", "2026-12-09T19:30"),
    ev("Early run", "2026-12-10T06:30", "2026-12-10T07:15"),
    ev("Plumber", "2026-12-11T10:00", "2026-12-11T11:00"),
    ev("Parent phone call", "2026-12-11T10:30", "2026-12-11T10:45"),
    ev("Robin's birthday", "2026-12-12", "2026-12-13"),
    ev("Dentist follow-up", "2027-02-03T14:00", "2027-02-03T14:30"),
  ],
  Family: [ev("Choir", "2026-12-09T18:00", "2026-12-09T19:30"), ev("Christmas Day", "2026-12-25", "2026-12-26"), ev("Beach trip", "2026-12-19", "2026-12-21")],
};
let hidden = false;
const composio = await fakeComposio({
  accounts: [{ id: "ca_1", alias: "personal", toolkit: "googlecalendar" }],
  tools: { GOOGLECALENDAR_LIST_CALENDARS: [], GOOGLECALENDAR_EVENTS_LIST: ["calendarId", "timeMin", "timeMax", "singleEvents", "orderBy", "maxResults"] },
  handlers: {
    GOOGLECALENDAR_LIST_CALENDARS: () => ({ items: Object.keys(EVENTS).map((n) => ({ id: n, summary: n, accessRole: "owner" })) }),
    GOOGLECALENDAR_EVENTS_LIST: (a) => {
      if (hidden && a.calendarId === "Family") throw new Error("403 Forbidden");
      const at = (x) => Date.parse(x.dateTime ?? `${x.date}T00:00:00+11:00`);
      return { items: EVENTS[a.calendarId].filter((e) => at(e.end) > Date.parse(a.timeMin) && at(e.start) < Date.parse(a.timeMax)) };
    },
  },
});
process.env.MAUSDROID_COMPOSIO_API = composio.url;
const m = await load("test/_job-library-entry.ts");
await m.connect("ak_test");
test.after(() => composio.close());

const sum = (how, v) => how.run(v, NOW);
const look = async (how, v = {}) => how.run(v, NOW);

test("the library is complete: 1,132 jobs in 27 groups, each with its own id and working parts", () => {
  assert.equal(m.GROUPS.length, 27);
  assert.equal(m.JOBS.length, 1132);
  assert.equal(new Set(m.JOBS.map((j) => j.id)).size, 1132, "two jobs share an id");
  for (const j of m.JOBS) {
    assert.match(j.title, /^[A-Z]/, j.title);
    assert.match(j.marks, /^[SAF]*$/, j.title);
    // Written as something the person says ("Tell me…"), not about them.
    assert.doesNotMatch(j.title, /\b(I are|(?<!if )I were|me choose|for I|like I$|undefined)\b/, j.title);
    if (j.how.kind === "open") assert.ok(m.parseLink(j.how.link), `${j.title}: ${j.how.link} goes nowhere`);
    // "No AI" is only promised when plain code really answers it.
    if (j.how.kind === "say") assert.ok(m.quickRequest(j.how.text), `${j.title}: "${j.how.text}" would need the AI`);
    for (const f of j.how.fields ?? []) if (f.type === "choice") assert.ok(f.choices.includes(f.value), `${j.title}: ${f.label}`);
  }
});

test("every job runs: an answer, a screen, or a clear message, and never a crash", async () => {
  m.createBot({ name: "Main" });
  const sample = (f) => f.value || ({ number: "10", date: "2027-01-15", time: "09:30", long: "Item,Amount\nBread 1,5\nMilk 2,3\nEggs 3,4\nRice 4,6\nTea 5,40", text: "3" }[f.type ?? "text"]);
  const known = { column: "Amount", place: "Orange", a: "Orange", b: "Parramatta", costs: "Rent 450\nFood 120.50", sum: "2+2", s1: "1", s2: "2", percent: "10", years: "2" };
  const seen = {};
  let missing = 0;
  for (const j of m.JOBS) {
    const v = Object.fromEntries((j.how.fields ?? []).map((f) => [f.id, known[f.id] ?? sample(f)]));
    seen[j.how.kind] = (seen[j.how.kind] ?? 0) + 1;
    const r = await m.runJob(j.id, v, NOW).catch((e) => {
      // Nothing is connected or saved here, so some jobs can only say what's missing, in plain words.
      assert.ok(["do", "look"].includes(j.how.kind) && !(e instanceof TypeError || e instanceof ReferenceError), `${j.title}: ${e.stack}`);
      assert.match(e.message, /^[A-Z"].*[.?)]$/s, `${j.title}: ${e.message}`);
      missing++;
      return { text: e.message };
    });
    const out = r.text ?? r.chat ?? r.note;
    assert.ok(out && out.trim(), j.title);
    assert.doesNotMatch(out, /undefined|NaN|\[object|Infinity/, `${j.title}: ${out}`);
    if (j.how.kind === "ask") assert.ok(r.chat.startsWith(j.title), j.title);
    else assert.ok(j.how.kind === "say" ? r.chat : !r.chat, `${j.title} went to the AI`);
  }
  assert.deepEqual(Object.keys(seen).sort(), ["ask", "do", "look", "open", "remind", "say", "sum"]);
  assert.ok(missing < 95, `${missing} jobs had something missing`);
});

test("sums give the answers worked out by hand", () => {
  const s = m.sums;
  for (const [q, a] of [["2 + 3 * 4", "14"], ["(2 + 3) * 4", "20"], ["-4 + 10 / 4", "-1.5"], ["15% of 80", "12"], ["25% off 40", "30"], ["$1,200 / 12", "100"], ["0.1 + 0.2", "0.3"]]) assert.equal(sum(s.arithmetic, { sum: q }), `${q} = ${a}`);
  for (const q of ["2 +", "alert(1)", "2 ** 3", "(1", "1/0", ""]) assert.throws(() => sum(s.arithmetic, { sum: q }), undefined, q);
  assert.match(sum(s.kitchen, { amount: "2", from: "cups", to: "grams", food: "Plain flour" }), /about 300 grams/);
  assert.match(sum(s.kitchen, { amount: "110", from: "grams", to: "cups", food: "White sugar" }), /about 0\.5 cups/);
  assert.equal(sum(s.discount, { price: "$79.95", off: "20" }), "You pay $63.96 and save $15.99.");
  assert.equal(sum(s.splitBill, { total: "100", people: "3", tip: "0" }), "The total is $100.00. Each person pays $33.33. One person pays 1 cent more, so it adds up.");
  assert.equal(sum(s.daysUntil, { date: "2026-12-25" }), "16 days to go (2 weeks and 2 days).");
  assert.equal(sum(s.daysUntil, { date: "2026-12-09" }), "That's today.");
  assert.match(sum(s.ageOn, { born: "2010-12-10", on: "2026-12-09" }), /15 years/);
  assert.match(sum(s.ageOn, { born: "2010-12-10", on: "2026-12-10" }), /16 years/);
  assert.match(sum(s.fuel, { km: "250", use: "8", price: "1.95" }), /20 litres, costing \$39\.00/);
  assert.match(sum(s.unitPrice, { p1: "4", s1: "500", p2: "7", s2: "1000" }), /second pack is better value: 12\.5% cheaper .*\$0\.70 against \$0\.80/);
  assert.match(sum(s.scaleRecipe, { from: "4", to: "6", list: "2 cups flour\n1/2 tsp salt\n1 1/2 cups milk\nBake at 180 degrees" }), /^3 cups flour\n0\.75 tsp salt\n2\.25 cups milk\nBake at 180 degrees/);
  // $10,000 at 6% over 1 year: $860.67 a month (the standard formula, rounded up to a whole cent).
  assert.deepEqual(m.sums.loan(1_000_000, 6, 12).pay, 86_067);
  assert.equal(m.sums.loan(120_000, 0, 12).total, 120_000);
  assert.match(sum(s.savingsInterest, { amount: "1000", add: "0", rate: "12", years: "1" }), /\$1,126\.8\d/);
  assert.match(sum(s.budget, { pay: "1000", costs: "Rent 450\nFood: $120.50" }), /Costs: \$570\.50\nLeft over: \$429\.50/);
  assert.match(sum(s.budget, { pay: "100", costs: "Rent 450" }), /Short by: \$350\.00/);
  assert.match(sum(s.subscriptionYear, { cost: "16.99", every: "month" }), /\$203\.88 a year/);
  assert.match(sum(s.savingTime, { goal: "1000", have: "100", add: "50", every: "fortnight" }), /^18 fortnights .*9 months/);
  assert.match(sum(s.payYearly, { month: "12", year: "120" }), /yearly is cheaper by \$24\.00/);
  assert.match(sum(s.applianceCost, { watts: "2000", hours: "3", rate: "30" }), /\$1\.80 a day, or \$657\.00/);
  assert.match(sum(s.receipts, { costs: "Bakery 12.40\nPharmacy $1,008.05" }), /2 receipts, \$1,020\.45/);
  const table = 'Shop,Amount\n"Bakery, corner",12.40\nPharmacy,(2.40)\nGift,\nMarket,30';
  assert.equal(sum(s.total, { table, column: "amount" }), "Total of Amount: 40 (3 rows).\n1 row had no number there and was left out.");
  assert.match(sum(s.extremes, { table, column: "Amount" }), /Smallest Amount: -2\.4 .*\nBiggest Amount: 30 \(Market, 30\)/);
  assert.throws(() => sum(s.total, { table, column: "Price" }), /no column called "Price"/);
  assert.equal(sum(s.sortList, { list: "b 5/12/2026\na 1/2/2027\nc 30/11/2026", by: "Date, earliest first" }), "c 30/11/2026\nb 5/12/2026\na 1/2/2027");
  assert.match(sum(s.removeRepeats, { list: "Milk\nmilk\nBread" }), /^Milk\nBread\n\n\(1 repeat removed/);
  assert.match(sum(s.compareTexts, { a: "one\ntwo", b: "two\nthree" }), /Only in the first:\n- one\n\nOnly in the second:\n- three/);
  assert.match(sum(s.australianSpelling, { text: "My FAVORITE Color was organized by the center's neighbors." }), /^My FAVOURITE Colour was organised by the centre's neighbours\./);
  assert.throws(() => sum(s.discount, { price: "abc", off: "5" }), /Enter a number for "Full price"/);
});

test("calendar lookups read the days right, count shared events once, and say when a calendar is missing", async () => {
  assert.equal(await look(m.firstEvent), "Your first event today is Staff meeting at 11:00 am.");
  assert.match(await look(m.lastEvent), /Choir, from 6:00 pm to 7:30 pm/);
  assert.match(await look(m.longestGap), /5 hours, from 1:00 pm to 6:00 pm/);
  assert.match(await look(m.backToBack), /Staff meeting, then Planning at 12:00 pm/);
  assert.match(await look(m.noTravelTime), /Staff meeting to Planning/);
  assert.match(await look(m.busier), /Today has 3 timed events and tomorrow has 1/);
  assert.match(await look(m.earlyStart), /Yes\. Early run starts at 6:30 am/);
  assert.match(await look(m.afterWork), /^- 6:00 pm to 7:30 pm: Choir$/);
  assert.match(await look(m.twice), /Choir, on Personal and Family/);
  assert.match(await look(m.clashes), /Friday 11 Dec: Plumber \(10:00 am\) and Parent phone call \(10:30 am\)/);
  assert.match(await look(m.countWeek), /6 timed events from today to Sunday/);
  // 1 + 1 + 1.5 + 0.75 + 1 hours; the phone call is inside the plumber's visit.
  assert.match(await look(m.hoursWeek), /5 hours 15 minutes/);
  assert.match(await look(m.birthdays(7)), /Saturday 12 Dec, all day: Robin's birthday/);
  assert.match(await look(m.freeDays), /Friday 25 Dec, all day: Christmas Day/);
  assert.match(await look(m.nextWith("x"), { word: "dentist" }), /Wednesday 3 Feb, 2:00 pm/);
  assert.match(await look(m.lastWith, { word: "dentist" }), /Monday 2 Nov/);
  assert.match(await look(m.oneCalendar, { word: "family" }), /Choir[\s\S]*Beach trip/);
  const weekends = await look(m.freeWeekend);
  assert.ok(!/12 Dec|19 Dec/.test(weekends) && /26 Dec/.test(weekends), weekends);
  assert.ok(!/Wednesday 9 Dec/.test(await look(m.freeEvening)));
  assert.match(await look(m.amIFree, { date: "2026-12-11", time: "10:15", minutes: "15" }), /not free[\s\S]*Plumber/);
  assert.match(await look(m.amIFree, { date: "2026-12-11", time: "11:00", minutes: "30" }), /You're free then\.$/);
  hidden = true;
  assert.match(await look(m.firstEvent), /may be incomplete/);
  hidden = false;
});

test("tasks, money and weather lookups match what's saved", async () => {
  const add = (title, due, important) => m.addTodo({ title, ...(due ? { due } : {}), important });
  add("Pay excursion", "2026-12-08T09:00:00+11:00"); add("Call the vet", "2026-12-09T15:00:00+11:00"); add("Ring vet", "2026-12-14T09:00:00+11:00"); add("Tidy shed");
  assert.equal(await look(m.overdue), "- Pay excursion (due Tuesday 8 Dec)");
  assert.equal(await look(m.dueToday), "- Call the vet (due Wednesday 9 Dec)");
  assert.equal((await look(m.dueWeek)).split("\n").length, 2);
  assert.match(await look(m.phoneTasks), /Call the vet[\s\S]*Ring vet/);
  assert.match(await look(m.topThree), /1\. Pay excursion.*\n2\. Call the vet.*\n3\. Ring vet/);

  assert.match(await look(m.nextBill), /No bills are saved/);
  m.payday.addExpense({ title: "Example Power", kind: "bill", amountCents: 12_050, frequency: "monthly", firstDueDate: "2026-12-15" });
  m.payday.addExpense({ title: "Example Water", kind: "bill", amountCents: 8_000, frequency: "quarterly", firstDueDate: "2026-12-01" });
  assert.match(await look(m.nextBill), /Example Power: \$120\.50, due Tuesday 15 Dec/);
  assert.match(await look(m.overdueBills), /Example Water: \$80\.00/);
  assert.match(await look(m.twoWeeksBills), /^\$120\.50 in total/);

  const at = { place: "Orange" };
  assert.match(await look(m.hottest, at), /in Orange: Friday 11 Dec \(35°C\)/, "the eighth day isn't in the next 7");
  assert.match(await look(m.coldest, at), /tomorrow \(9°C\)/);
  assert.match(await look(m.windiest, at), /tomorrow \(wind up to 45/);
  assert.match(await look(m.driest, at), /Saturday 12 Dec/);
  assert.match(await look(m.umbrella, { ...at, day: "Today" }), /probably won't/);
  assert.match(await look(m.umbrella, { ...at, day: "Tomorrow" }), /^Yes, take an umbrella/);
  assert.match(await look(m.sport, { ...at, day: "Thursday" }), /Rain could stop play/);
  assert.match(await look(m.sunscreen, { ...at, day: "Tomorrow" }), /below 3/);
  assert.match(await look(m.satOrSun, at), /Saturday in Orange: 13 to 22[\s\S]*Sunday in Orange: 14 to 26/);
  assert.match((await m.forecast(at, NOW)).text, /^Today in Orange: clear, 15 to 24°C, 5% chance of rain, wind up to 15 km\/h, UV 8/, "the chat's own forecast is unchanged");
  weatherDown = true;
  await assert.rejects(look(m.umbrella, { ...at, day: "Today" }), /500/);
  weatherDown = false;
});

test("reminders are set once, run by saved code, and go off when they say", async () => {
  const id = m.JOBS.find((j) => j.title === "Remind me to put the bins out").id;
  const before = m.listRoutines().length;
  const r = await m.runJob(id, { text: "Put the bins out", repeat: "Every week", date: "2026-12-10", time: "18:00" }, NOW);
  assert.match(r.text, /^Reminder set: Put the bins out/);
  assert.equal(m.listRoutines().length, before + 1);
  const made = m.listRoutines().at(-1);
  assert.equal(made.mode, "script");
  assert.equal(m.scriptProblem(made.script), null);
  const times = (v, n = 3) => { const s = m.reminderSchedule(v, NOW), out = []; let from = NOW; for (let i = 0; i < n; i++) { const o = m.nextOccurrence(s, from); if (!o) break; out.push(`${o.at.getFullYear()}-${o.at.getMonth() + 1}-${o.at.getDate()} ${o.at.getHours()}:${o.at.getMinutes()}`); from = o.at; } return out; };
  assert.deepEqual(times({ repeat: "Every week", date: "2026-12-10", time: "18:00" }), ["2026-12-10 18:0", "2026-12-17 18:0", "2026-12-24 18:0"]);
  assert.deepEqual(times({ repeat: "Every second week", date: "2026-12-10", time: "18:00" }), ["2026-12-10 18:0", "2026-12-24 18:0", "2027-1-7 18:0"]);
  assert.deepEqual(times({ repeat: "Once", date: "2026-12-10", time: "18:00" }), ["2026-12-10 18:0"]);
  assert.deepEqual(times({ repeat: "First of each month", date: "2026-12-09", time: "08:00" }), ["2027-1-1 8:0", "2027-2-1 8:0", "2027-3-1 8:0"]);
  assert.deepEqual(times({ repeat: "Weekdays", date: "2026-12-11", time: "08:00" }), ["2026-12-11 8:0", "2026-12-14 8:0", "2026-12-15 8:0"]);
  await assert.rejects(m.runJob(id, { text: "x", repeat: "Once", date: "2026-12-09", time: "09:00" }, NOW), /has passed/);
  await assert.rejects(m.runJob(id, { text: "", repeat: "Once", date: "2026-12-10", time: "09:00" }, NOW), /Fill in/);
  assert.equal(m.listRoutines().length, before + 1, "a mistake sets nothing");
});

test("a message to Main has the details, and says to wait for an OK before acting", async () => {
  const job = (t) => m.JOBS.find((j) => j.title === t);
  await assert.rejects(m.runJob(job("Write a thank-you note").id, {}, NOW), /Fill in/);
  assert.deepEqual(await m.runJob(job("Write a thank-you note").id, { details: "For Sam, for the cake" }, NOW), { chat: "Write a thank-you note.\n\nFor Sam, for the cake" });
  assert.match((await m.runJob(job("Archive old newsletters").id, {}, NOW)).chat, /wait for my OK/);
  await assert.rejects(m.runJob("nope", {}, NOW), /isn't in the library/);
});

test("the real engine serves the list and runs a job, with a plain message for a mistake", async () => {
  const e = await startEngine();
  try {
    const list = await e.call("/api/job-library");
    assert.equal(list.data.flatMap((g) => g.jobs).length, 1132);
    assert.ok(!JSON.stringify(list.data).includes("run\":"), "no code in the list");
    const count = (f) => list.data.flatMap((g) => g.jobs).filter(f).length;
    assert.deepEqual([count((j) => j.noAi), count((j) => j.kind === "open"), count((j) => j.kind === "ask")], [314, 235, 583], "docs/STATUS.md gives these numbers");
    const id = "everyday-questions-and-thinking/work-out-a-discount-or-sale-price";
    assert.equal((await e.call("/api/job-library/run", "POST", { id, values: { price: "50", off: "10" } })).data.text, "You pay $45.00 and save $5.00.");
    const bad = await e.call("/api/job-library/run", "POST", { id, values: { price: "x" } });
    assert.deepEqual([bad.status, bad.data.error], [400, 'Enter a number for "Full price".']);
  } finally { e.stop(); }
});
