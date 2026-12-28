// The jobs that plain code does instead of the AI: email, Drive, tasks, calendar, places, messages, memory, web pages, and
// watches that run by saved code. Gmail, Drive, Calendar and the web pages are stand-ins. Everything in them is made up.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fakeComposio } from "./_composio.mjs";
import { load } from "./_load.mjs";

process.env.TZ = "Australia/Sydney";
process.env.MAUSDROID_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "md-code-"));
const now = new Date(), days = (n, h = 9) => new Date(now.getFullYear(), now.getMonth(), now.getDate() + n, h);
const pad = (n) => String(n).padStart(2, "0"), ymd = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

// ---- stand-ins ----
const pages = {};
const web = http.createServer((req, res) => { const p = pages[req.url]; res.writeHead(p === undefined ? 404 : typeof p === "number" ? p : 200, { "content-type": "text/html" }); res.end(typeof p === "string" ? p : "missing"); });
await new Promise((r) => web.listen(0, "127.0.0.1", r));
const site = `http://127.0.0.1:${web.address().port}`;
let mail = [], events = [], searched = "", driveQuery = "";
const composio = await fakeComposio({
  accounts: [{ id: "ca_g", alias: "personal", toolkit: "gmail" }, { id: "ca_d", alias: "personal", toolkit: "googledrive" }, { id: "ca_c", alias: "personal", toolkit: "googlecalendar" }],
  tools: { GMAIL_FETCH_EMAILS: ["query", "max_results"], GOOGLEDRIVE_FIND_FILE: ["q", "page_size", "order_by"], GOOGLECALENDAR_LIST_CALENDARS: [], GOOGLECALENDAR_EVENTS_LIST: ["calendarId", "timeMin", "timeMax", "q"], GOOGLECALENDAR_CREATE_EVENT: ["calendar_id", "summary", "start_datetime", "event_duration_hour", "event_duration_minutes", "location"] },
  handlers: {
    GMAIL_FETCH_EMAILS: (a) => ((searched = a.query), { messages: mail.slice(0, a.max_results) }),
    GOOGLEDRIVE_FIND_FILE: (a) => ((driveQuery = a.q), { files: [{ id: "f1", name: "Budget old", modifiedTime: "2026-01-02T00:00:00Z" }, { id: "f2", name: "Budget new", modifiedTime: "2026-05-02T00:00:00Z" }] }),
    GOOGLECALENDAR_LIST_CALENDARS: () => ({ items: [{ id: "Personal", summary: "Personal", accessRole: "owner" }] }),
    GOOGLECALENDAR_EVENTS_LIST: (a) => ({ items: events.filter((e) => Date.parse(e.end.dateTime) > Date.parse(a.timeMin) && Date.parse(e.start.dateTime) < Date.parse(a.timeMax)) }),
    GOOGLECALENDAR_CREATE_EVENT: (a) => { const s = new Date(a.start_datetime), e = { id: `e${events.length}`, summary: a.summary, location: a.location, start: { dateTime: s.toISOString() }, end: { dateTime: new Date(+s + ((a.event_duration_hour ?? 0) * 60 + (a.event_duration_minutes ?? 0)) * 60_000).toISOString() } }; events.push(e); return e; },
  },
});
process.env.MAUSDROID_COMPOSIO_API = composio.url;
const m = await load("test/_job-library-entry.ts");
await m.connect("ak_test");
m.createBot({ name: "Main" });
test.after(() => { composio.close(); web.close(); });

const msg = (id, from, subject, text, d = now) => ({ messageId: id, threadId: id, sender: from, subject, messageText: text, internalDate: String(+d), labelIds: ["UNREAD"] });
const job = (title) => m.JOBS.find((j) => j.title === title) ?? assert.fail(`no job called ${title}`);
const run = async (title, values = {}) => (await m.runJob(job(title).id, values, new Date())).text;

test("email jobs read Gmail and pull out the right details", async () => {
  mail = [
    msg("1", "Example Shop <a@shop.example>", "Your order is on its way", "Order number: EX-20417. Tracking number: 33ABC1234567. Total $1,249.50, arriving 12 January."),
    msg("2", "Example Air <b@air.example>", "Itinerary", "Booking reference: K7QP2M. Flight QF401 departs 7:00am on Friday 15 January."),
  ];
  assert.match(await run("Tell me how many unread emails I have"), /^You have 2 unread emails/);
  assert.match(await run("Find an order number", { words: "shop" }), /- EX-20417 /);
  assert.match(await run("Find a tracking number"), /- 33ABC1234567 /);
  assert.match(await run("Pull a booking reference out of an email", { words: "air" }), /- K7QP2M /);
  assert.match(await run("Pull the amounts out of a bill email", { words: "shop" }), /- \$1,249\.50 /);
  assert.match(await run("Pull the dates out of an email", { words: "shop" }), /12 January[\s\S]*Friday 15 January/);
  assert.match(await run("Find the last email from someone", { who: "Example Shop" }), /Your order is on its way\n\nOrder number/);
  assert.match(searched, /^from:\(Example Shop\)$/);
  await run("Search my Gmail by person, subject, date or words", { words: 'cake" in:trash {x} -no', who: "Sam) OR (from:x", after: "2026-03-05" });
  assert.equal(searched, "cake in trash x no from:(Sam OR from x) after:2026/3/5", "typed words can't become Gmail commands");
  await assert.rejects(run("Search my Gmail by person, subject, date or words"), /at least one box/);
  assert.match(await run("Turn an email into a to-do", { words: "order" }), /^Added to your tasks: (Your order is on its way|Itinerary)/);
  mail = [];
  assert.equal(await run("Tell me if a refund has been confirmed"), "No refund emails in the last 60 days.");
});

test("Drive jobs find files by name, newest first", async () => {
  assert.match(await run("Find the newest version of a Drive file", { words: "Bud'get" }), /Budget new \(changed Sat 2 May\)/);
  assert.match(driveQuery, /name contains 'Bud\\'get' and trashed = false/);
  assert.match(await run("Find a Drive file by a word in its name", { words: "budget" }), /Budget new[\s\S]*Budget old/);
});

test("task jobs add, move and tick off only what the words fit", async () => {
  assert.match(await run("Add a shopping list as tasks", { list: "- Milk\n2 eggs\n* Oat bread" }), /Added 3 tasks:\n- Milk\n- 2 eggs\n- Oat bread/);
  assert.match(await run('Add a task with a deadline of "by Friday"', { title: "Return the form by Friday" }), /\(due Fri /);
  await assert.rejects(run('Add a task with a deadline of "by Friday"', { title: "Return the form" }), /couldn't find a day/);
  assert.match(await run("Push a task to next week", { words: "form" }), new RegExp(`is now due .* ${days(7).getDate()} `));
  await assert.rejects(run("Mark several tasks done at once", { list: "milk\nunicorn" }), /No open task has "unicorn"/);
  assert.match(await run("Mark several tasks done at once", { list: "milk\noat bread" }), /Ticked off:\n- Milk\n- Oat bread/);
  await assert.rejects(run("Mark several tasks done at once", { list: "milk" }), /No open task/);
});

test("calendar jobs add an event once, and block time before another", async () => {
  const d = ymd(days(3));
  await assert.rejects(run("Add an event to my calendar, then check it's there", { title: "Vet", date: d, time: "14:00", minutes: "30" }), /destination calendar/);
  m.setDestination({ accountId: "ca_c", calendarId: "Personal", name: "Personal" });
  assert.match(await run("Add an event to my calendar, then check it's there", { title: "Vet", date: d, time: "14:00", minutes: "30" }), /confirmed it's there[\s\S]*2:00 pm to 2:30 pm/);
  assert.match(await run("Add an event to my calendar, then check it's there", { title: "Vet", date: d, time: "14:00", minutes: "30" }), /already exists/);
  assert.match(await run("Add travel time before an event", { words: "vet", minutes: "20" }), /Travel: Vet[\s\S]*1:40 pm to 2:00 pm/);
  assert.equal(events.length, 2);
  await assert.rejects(run("Add travel time before an event", { words: "opera", minutes: "20" }), /No timed event/);
});

test("place reminders need a saved place, and can be listed and cancelled", async () => {
  await assert.rejects(run("Remind me to buy milk when I leave work", { text: "Buy milk", place: "Work", repeat: "once" }), /no saved places yet/);
  const p = m.savePlace({ name: "Work", address: "1 Example St", work: true });
  await assert.rejects(run("Remind me to buy milk when I leave work", { text: "Buy milk", place: "Work", repeat: "once" }), /saved position/);
  m.setPlacePosition(p.id, -33.8, 151);
  assert.equal(await run("Remind me to buy milk when I leave work", { text: "Buy milk", place: "Work", repeat: "once" }), "Reminder set: Buy milk, when you leave Work, once.");
  assert.equal(await run("List or cancel my place reminders"), "- Buy milk, when you leave Work, once");
  assert.match(await run("List or cancel my place reminders", { words: "milk" }), /^Cancelled/);
  assert.equal(m.listPlaceReminders().length, 0);
});

test("memory jobs save, find, correct and forget one detail, and refuse a password", async () => {
  assert.match(await run("Remember clothes and shoe sizes", { text: "Robin wears size 9 shoes" }), /remember: Sizes: Robin wears size 9 shoes/);
  assert.match(await run("Tell me who someone is, from what I've told you", { words: "Robin" }), /size 9/);
  await assert.rejects(run("Correct a detail that's wrong", { words: "Robin size", text: "my password is hunter22" }), /never keeps/);
  assert.match(await run("Tell me who someone is, from what I've told you", { words: "Robin" }), /size 9/, "a refused change loses nothing");
  assert.match(await run("Correct a detail that's wrong", { words: "Robin size", text: "Robin wears size 10 shoes" }), /Now: Robin wears size 10/);
  assert.match(await run("Forget something you've remembered", { words: "Robin" }), /^Forgotten: Robin wears size 10/);
  await assert.rejects(run("Forget something you've remembered", { words: "Robin" }), /not remembering/);
});

test("notification jobs show today's, and never a code", async () => {
  m.addIncoming([{ key: "a", pkg: "au.example.bank", app: "Example Bank", title: "Payment", text: "You paid $12", postedAt: Date.now() }, { key: "b", pkg: "au.example.bank", app: "Example Bank", title: "Code", text: "Your verification code is 482913", postedAt: Date.now() }, { key: "c", pkg: "x.compass", app: "Compass", title: "Notice", text: "Sports day", postedAt: Date.now() }]);
  const bank = await run("Tell me if the bank sent an alert, without showing codes");
  assert.ok(/You paid \$12/.test(bank) && !/482913|Sports/.test(bank), bank);
  assert.match(await run("Tell me if the school app has a notice"), /Sports day/);
  assert.match(await run("Tell me what one app has sent me", { app: "nothing" }), /sent nothing today/);
});

test("web page jobs find the contact link, the table and the links", async () => {
  pages["/"] = `<a href="/contact-us">Contact &amp; help</a><a href="/news/1">Fete news</a><a href="/news/2">Bus news</a><a href="javascript:alert(1)">Contact bad</a><table><tr><th>Day</th><th>Open</th></tr><tr><td>Mon</td><td>9&nbsp;to 5</td></tr></table>`;
  assert.equal(await run("Find a contact form on a website", { url: site }), `- Contact & help\n  ${site}/contact-us`);
  assert.equal(await run("Copy a table from a page into plain text", { url: site }), "Day | Open\nMon | 9 to 5");
  assert.match(await run("Collect links from a page and save them", { url: site, words: "news", keys: "school" }), /Saved 2 links under "school"/);
  assert.equal(m.listResources({ keyword: "school" }).length, 2);
  for (const bad of ["not a link", "ftp://x", "http://u:p@site.example"]) await assert.rejects(run("Find a contact form on a website", { url: bad }), /web address/, bad);
});

const start = async (title, values = {}) => {
  const j = job(title), v = Object.fromEntries(j.how.fields.map((f) => [f.id, values[f.id] ?? f.value ?? ""]));
  assert.match((await m.runJob(j.id, v, new Date())).text, /^Started: /, title);
  const r = m.listRoutines().at(-1);
  assert.equal(r.mode, "script");
  const alerts = () => m.listAlerts().filter((a) => a.routineId === r.id);
  // `last`: no tries left, as after the scheduler's retries of an outage.
  return { r, alerts, go: (last = false) => m.runScript(m.getRoutine(r.id), undefined, undefined, undefined, last) };
};

test("page watches speak up once, only when something changes, and never break on an odd page", async () => {
  const body = (price, extra = "") => `<p>Our big shop has lots of things</p><b>Kettle Deluxe</b><script>var x="$1"</script> <i>&#36;${price}</i> ${extra}<p>Delivery $9.95</p>`;
  pages["/k"] = body("89.00", "Out of stock");
  const limit = await start("Tell me when a price drops below my limit", { url: `${site}/k`, near: "kettle", limit: "80" });
  const change = await start("Check a product's price each day", { url: `${site}/k`, near: "Kettle" });
  const stock = await start("Tell me when something is back in stock", { url: `${site}/k` });
  for (const w of [limit, change, stock]) await w.go();
  assert.deepEqual([limit, change, stock].map((w) => w.alerts().length), [0, 0, 0]);
  pages["/k"] = body("79.50", "In stock now");
  assert.equal(await limit.go(), "The price is $79.50.");
  for (const w of [limit, change, change, stock, stock]) await w.go();
  assert.deepEqual([limit, change, stock].map((w) => w.alerts().length), [1, 1, 1], "each says it once");
  assert.match(change.alerts()[0].body, /\$79\.50 now, was \$89\.00/);
  pages["/k"] = "<div id=app></div>";
  assert.match(await change.go(), /almost no words without JavaScript/);

  pages["/n"] = "<li>Uniform shop opens Tuesday</li><li>Term dates for next year</li>";
  const notice = await start("Check a school page for new notices", { url: `${site}/n` });
  await notice.go();
  pages["/n"] += "<li>Swimming carnival moved to Friday</li>";
  await notice.go(); await notice.go();
  assert.deepEqual(notice.alerts().map((a) => a.body), [`Swimming carnival moved to Friday. ${site}/n`]);

  const up = await start("Tell me when a website is down or back up", { url: `${site}/up` });
  pages["/up"] = "hello"; await up.go();
  pages["/up"] = 500; await assert.rejects(up.go(), /temporarily/, "one blip is tried again first"); await up.go(true); await up.go(true);
  pages["/up"] = "hello"; await up.go();
  assert.deepEqual(up.alerts().map((a) => a.title).sort(), ["The website is back", "The website isn't answering"]);
});

test("what's typed can't run as code", async () => {
  pages["/n"] = "<li>Uniform shop opens Tuesday</li>";
  const w = await start("Tell me when a new job or rental is listed on a page", { url: `${site}/n`, words: '"; throw new Error("ran"); //\u2028${1}' });
  assert.equal(await w.go(), "Nothing on the page has that word yet.");
});

test("email, calendar, task and bill watches run by saved code", async () => {
  mail = [msg("10", "Example Clinic <c@clinic.example>", "Newsletter", "Hello")];
  const w = await start("Tell me when an email from a certain sender arrives", { words: "Example Clinic" });
  await w.go();
  assert.equal(searched, "newer_than:3d from:(Example Clinic)");
  mail.push(msg("11", "Example Clinic <c@clinic.example>", "Your results", "Ready"));
  await w.go(); await w.go();
  assert.deepEqual(w.alerts().map((a) => a.body), ["Example Clinic: Your results"]);

  events = [{ summary: "Playground duty", start: { dateTime: days(1, 11).toISOString() }, end: { dateTime: days(1, 12).toISOString() } }, { summary: "Choir", start: { dateTime: days(1, 11).toISOString() }, end: { dateTime: days(1, 13).toISOString() } }];
  assert.match(await (await start("Give me a preview of tomorrow each evening")).go(), /11:00 Playground duty\n.*11:00 Choir/);
  assert.match(await (await start("Check for clashes in next week's calendar")).go(), /Playground duty and Choir/);
  assert.equal(await (await start("Remind me of playground or other duties on my calendar")).go(), "Nothing on the calendar.", "tomorrow's duty isn't today's");
  m.payday.addExpense({ title: "Example Power", kind: "bill", amountCents: 12_050, frequency: "monthly", firstDueDate: ymd(days(3)) });
  assert.match(await (await start("Tell me every Monday what's due")).go(), /^Example Power \$120\.50 due /);
  m.addTodo({ title: "Late form", due: ymd(days(-2)) });
  assert.equal(await (await start("Check for overdue tasks each Sunday")).go(), "Late form");
});

test("every saved script is plain JavaScript that the sandbox accepts", async () => {
  const sample = { url: `${site}/n`, words: "duty", limit: "10", who: "Sam", near: "" };
  let n = 0;
  for (const j of m.JOBS.filter((x) => x.how.kind === "do" && x.how.button === "Start it")) { n++; const { r } = await start(j.title, sample); assert.equal(m.scriptProblem(r.script), null, j.title); await m.runScript(r).catch((e) => assert.match(e.message, /fetch|forecast|weather|network|place|home|HTTP|refused/i, `${j.title}: ${e.message}`)); }
  assert.ok(n >= 40, `${n} watches`);
});

test("school term jobs count from the saved dates", async () => {
  assert.match(await run("Tell me which school week and term it is"), /No term dates/);
  m.saveBriefSettings({ terms: { terms: [{ name: "Term 1", start: ymd(days(-7)), end: ymd(days(21)), confirmed: true }], days: [] } });
  let left = 0;
  for (let i = 0; i <= 21; i++) if (![0, 6].includes(days(i).getDay())) left++;
  assert.match(await run("Tell me how many school days are left this term"), new RegExp(`^${left} school days left in Term 1`));
  assert.match(await run("Check whether my holidays overlap a term date", { from: ymd(days(22)), to: ymd(days(25)) }), /^No,/);
  assert.match(await run("Check whether my holidays overlap a term date", { from: ymd(days(15)), to: ymd(days(25)) }), /^Yes, \d+ school days?/);
});
