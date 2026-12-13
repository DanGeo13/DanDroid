// Plain code first: everyday requests and their short follow-ups ("Tomorrow?", "And Saturday?") are answered with no AI
// and no model started; local-only mode never blocks the internet tools; a normal chat turn starts one model at most.
import { test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { load } from "./_load.mjs";
import { fakeModel, startEngine } from "./_engine.mjs";
import { fakeComposio } from "./_composio.mjs";

const q = await load("src/quick-answers.ts");

test("follow-ups to a quick answer: only the day or the place changes, and normal chat isn't taken", () => {
  const prev = q.quickRequest("what's the weather tomorrow?");
  assert.deepEqual(prev, { kind: "weather", day: "tomorrow" });
  const f = (t, p = prev) => q.quickFollowUp(t, p);
  assert.deepEqual(f("Tomorrow?"), { kind: "weather", day: "tomorrow" });
  assert.deepEqual(f("And Saturday?"), { kind: "weather", day: "saturday" });
  assert.deepEqual(f("what about on friday"), { kind: "weather", day: "friday" });
  assert.deepEqual(f("Tonight?"), { kind: "weather", day: "today" });
  assert.deepEqual(f("What about in Parramatta?"), { kind: "weather", day: "tomorrow", place: "parramatta" });
  assert.deepEqual(f("What about Parramatta?"), { kind: "weather", day: "tomorrow", place: "parramatta", guess: true });
  assert.deepEqual(f("and in bondi beach on sunday"), { kind: "weather", day: "sunday", place: "bondi beach" });
  // A whole weather question keeps what it didn't name.
  assert.deepEqual(f("Will it rain?"), { kind: "weather", day: "tomorrow" });
  assert.deepEqual(f("Will it rain?", { kind: "weather", day: "saturday", place: "parramatta" }), { kind: "weather", day: "saturday", place: "parramatta" });
  assert.deepEqual(f("What's the weather today?", { kind: "weather", day: "saturday" }), { kind: "weather", day: "today" });
  // The place stays when only the day changes.
  assert.deepEqual(f("And Saturday?", { kind: "weather", day: "tomorrow", place: "penrith" }), { kind: "weather", day: "saturday", place: "penrith" });
  // Calendar: today and tomorrow only (that's what the quick calendar answer knows).
  const cal = { kind: "calendar", day: "today" };
  assert.deepEqual(f("And tomorrow?", cal), { kind: "calendar", day: "tomorrow" });
  assert.deepEqual(f("And Saturday?", cal), { kind: "calendar", day: "saturday" }, "any day, since engine 0.17.86");
  assert.equal(f("What about Parramatta?", cal), null);
  // Not follow-ups: chat, plans, things to set up, or no quick answer just before.
  for (const t of ["What about you?", "and then?", "ok cool", "How about a movie?", "what about dinner tomorrow", "Thanks!", "And?", "remind me tomorrow",
    "Tell me if it rains tomorrow", "what about jordan's party on saturday, should I go?", "Why?", "Tomorrow I'm going to the beach with Alex Example"])
    assert.equal(f(t), null, t);
  assert.equal(q.quickFollowUp("Tomorrow?", null), null);
  assert.equal(q.quickFollowUp("Tomorrow?", { kind: "tasks" }), null);
});

test("plain-code checks and saved-code routines are matched by exact phrases only", () => {
  assert.deepEqual(q.quickRequest("Check the weather warnings"), { kind: "check", tool: "weather_warnings" });
  assert.deepEqual(q.quickRequest("show me upcoming bills"), { kind: "check", tool: "upcoming_bills" });
  assert.deepEqual(q.quickRequest("find duplicate calendar events today"), { kind: "check", tool: "calendar_duplicates_today" });
  assert.equal(q.quickRequest("are there any weather warnings I should worry about for my trip"), null);
  const routines = [{ id: "r1", title: "Morning weather" }, { id: "r2", title: "Bin night routine" }];
  assert.deepEqual(q.routineRequest("Run my morning weather", routines), { kind: "routine", id: "r1", title: "Morning weather" });
  assert.deepEqual(q.routineRequest("run morning weather now", routines), { kind: "routine", id: "r1", title: "Morning weather" });
  assert.deepEqual(q.routineRequest("do the bin night routine", routines), { kind: "routine", id: "r2", title: "Bin night routine" });
  assert.equal(q.routineRequest("run the morning weather but skip the UV", routines), null);
  assert.equal(q.routineRequest("run a mile", routines), null);
});

/** A stand-in phone: location, and the model runner, recording every model it's asked to start. */
async function fakePhone() {
  const st = { calls: [], models: [], running: null, port: 8753 };
  const server = http.createServer((req, res) => {
    let b = "";
    req.on("data", (d) => (b += d));
    req.on("end", () => {
      const body = b ? JSON.parse(b) : {};
      const send = (o) => (res.writeHead(200, { "content-type": "application/json" }), res.end(JSON.stringify(o)));
      if (req.url === "/secret/encrypt") return send({ cipher: Buffer.from(body.plain).toString("base64") });
      if (req.url === "/secret/decrypt") return send({ plain: Buffer.from(body.cipher, "base64").toString() });
      if (req.url === "/location/get") return send({ permission: "granted", latitude: -33.81, longitude: 151.0, accuracy_m: 10 });
      if (req.url.startsWith("/local-model/")) st.calls.push(req.url);
      if (req.url === "/local-model/status")
        return send({ available: true, state: st.running ? "ready" : "off", model: st.running, port: st.port, error: null, models: st.models.map((name) => ({ name, size: 1_800_000_000 })), ramTotal: 12e9, ramFree: 6e9, storageFree: 50e9 });
      if (req.url === "/local-model/start") return (st.running = body.name), send({ ok: true });
      return send({});
    });
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  return { url: `http://127.0.0.1:${server.address().port}`, st, starts: () => st.calls.filter((u) => /\/start$/.test(u)).length, close: () => server.close() };
}

/** A stand-in Open-Meteo (place search and forecast), counting requests. */
async function fakeWeather() {
  const hits = [];
  const days = Array.from({ length: 10 }, (_, k) => new Date(Date.now() + (k - 1) * 86_400_000).toISOString().slice(0, 10));
  const server = http.createServer((req, res) => {
    hits.push(req.url);
    res.writeHead(200, { "content-type": "application/json" });
    if (req.url.startsWith("/v1/search")) {
      const name = new URL(req.url, "http://x").searchParams.get("name");
      return res.end(JSON.stringify(/parramatta/i.test(name) ? { results: [{ name: "Parramatta", admin1: "New South Wales", country_code: "AU", latitude: -33.81, longitude: 151.0 }] } : {}));
    }
    const fill = (v) => days.map(() => v);
    res.end(JSON.stringify({ daily: { time: days, weather_code: fill(61), temperature_2m_max: fill(27.4), temperature_2m_min: fill(17.2), precipitation_probability_max: fill(70), precipitation_sum: fill(4.2), wind_speed_10m_max: fill(22), uv_index_max: fill(9) } }));
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  return { url: `http://127.0.0.1:${server.address().port}`, hits, close: () => server.close() };
}

test("'what's the weather tomorrow?' then 'Tomorrow?', 'And Saturday?', 'What about Parramatta?': no AI, no model started", { timeout: 90000 }, async () => {
  const ph = await fakePhone();
  const wx = await fakeWeather();
  const ai = await fakeModel(() => ({ text: "Hi from the AI." }));
  const e = await startEngine({ env: { MAUSDROID_BRIDGE_URL: ph.url, MAUSDROID_BRIDGE_TOKEN: "x", MAUSDROID_OPEN_METEO: wx.url, MAUSDROID_OPEN_METEO_GEO: wx.url } });
  try {
    await e.call("/api/settings/providers/cloud", "PUT", { kind: "openai", label: "Cloud", baseUrl: ai.url, defaultModel: "fake", enabled: true });
    await e.call("/api/settings/general", "PUT", { defaultProvider: "cloud" });
    const home = (await e.call("/api/places", "POST", { name: "Home", home: true })).data;
    assert.equal((await e.call("/api/places/check-location", "POST", { saveTo: home.id })).data.ok, true);
    const main = (await e.call("/api/state")).data.bots.find((b) => b.name === "Main");
    const replies = async () => (await e.call(`/api/bots/${main.id}/messages`)).data.filter((m) => m.role === "assistant");
    const ask = async (text, match) => {
      const n = (await replies()).length;
      await e.call(`/api/bots/${main.id}/messages`, "POST", { text });
      const got = await e.until(async () => { const r = await replies(); return r.length > n && r.at(-1).status === "done" && r.at(-1); }, `reply to ${text}`, 15000);
      assert.match(got.text, match, text);
      return got;
    };
    await ask("what's the weather tomorrow?", /^Tomorrow in Home: showers, 17 to 27°C, 70% chance of rain/);
    await ask("Tomorrow?", /^Tomorrow in Home: showers/);
    await ask("And Saturday?", /in Home: showers.*\(Forecast by Open-Meteo\.\)$/);
    await ask("What about Parramatta?", /in Parramatta, New South Wales: showers/);
    await ask("Will it rain?", /in Parramatta, New South Wales: showers, 17 to 27°C, 70% chance of rain/);
    assert.equal(ai.seen.length, 0, "no AI was asked for any of them");
    assert.equal(ph.starts(), 0, "no model was started on the phone");

    // Each one was answered by plain code: the live activity says so, and names no model.
    const tasks = (await e.call(`/api/live-activity?botId=${main.id}&limit=10`)).data;
    const followUp = tasks.find((t) => /^Tomorrow\?/.test(t.title));
    assert.ok(followUp, "the follow-up has its activity");
    const summaries = followUp.steps.map((s) => s.summary).join(" | ");
    if (process.env.SHOW_TIMELINE) console.log(JSON.stringify(followUp.steps.map((s) => [s.at, s.stage, s.summary])));
    assert.match(summaries, /Answered by plain code in \d+\.\d s \(no AI\)/);
    assert.doesNotMatch(summaries, /specialist|Starting the phone's AI|LFM2|Qwen/);

    // A guessed place that isn't one goes to the AI (one call), and so does normal chat after it.
    await ask("What about Jordans?", /Hi from the AI/);
    assert.equal(ai.seen.length, 1);
    // With no quick answer just before, "Tomorrow?" is just chat.
    await ask("Tomorrow?", /Hi from the AI/);
    assert.equal(ai.seen.length, 2);
    assert.equal(ph.starts(), 0);
  } finally {
    await e.stop();
    ai.close();
    wx.close();
    ph.close();
  }
});

test("Local AI only never blocks the internet: weather answers, and the phone's AI can fetch a page; one model per chat turn", { timeout: 90000 }, async () => {
  const ph = await fakePhone();
  ph.st.models.push("Small-Q4_K_M.gguf");
  const wx = await fakeWeather();
  const page = http.createServer((_req, res) => (res.writeHead(200, { "content-type": "text/html" }), res.end("<html><body><p>Opening hours at shop.example: 9 to 5.</p></body></html>")));
  await new Promise((r) => page.listen(0, "127.0.0.1", r));
  const pageUrl = `http://127.0.0.1:${page.address().port}/hours`;
  // The phone's AI (on a runner port, like the real one): fetches the page through the gateway, then answers.
  const onPhone = await fakeModel((body) => {
    const i = body.messages.findLastIndex((m) => m.role === "user");
    const last = JSON.stringify(body.messages[i]);
    const tools = body.messages.slice(i).filter((m) => m.role === "tool");
    if (!last.includes("opening hours")) return { text: "Hello from the phone." };
    if (!tools.length) return { tool: "dandroid_gateway", args: { action: "execute", tool: "web_fetch", args: { url: pageUrl, render: "never" } } };
    return { text: /9 to 5/.test(JSON.stringify(tools)) ? "It's open 9 to 5." : "I couldn't read the page." };
  }, { port: 8753 });
  const e = await startEngine({ env: { MAUSDROID_BRIDGE_URL: ph.url, MAUSDROID_BRIDGE_TOKEN: "x", MAUSDROID_OPEN_METEO: wx.url, MAUSDROID_OPEN_METEO_GEO: wx.url } });
  try {
    // (No stand-in online AI here: one on 127.0.0.1 counts as your own device. Other tests cover the refusal.)
    const main = (await e.call("/api/state")).data.bots.find((b) => b.name === "Main");
    await e.call(`/api/bots/${main.id}`, "PATCH", { approvalMode: "auto" });
    const replies = async () => (await e.call(`/api/bots/${main.id}/messages`)).data.filter((m) => m.role === "assistant");
    const ask = async (text, match) => {
      const n = (await replies()).length;
      await e.call(`/api/bots/${main.id}/messages`, "POST", { text });
      const got = await e.until(async () => { const r = await replies(); return r.length > n && ["done", "error"].includes(r.at(-1).status) && r.at(-1); }, `reply to ${text}`, 20000);
      assert.match(got.text, match, text);
      return got;
    };
    // Switched on the way you do it in chat; that starts the phone's AI once. Then the phone stops it (memory).
    await ask("Use local models only", /Only the AI on this phone answers now/);
    assert.equal((await e.call("/api/policy")).data.localOnly, true);
    assert.equal(ph.starts(), 1);
    ph.st.running = null;
    // Weather (Open-Meteo) and its follow-up: plain code, internet allowed, nothing started.
    await ask("Will it rain in Parramatta on Friday?", /in Parramatta, New South Wales: showers/);
    await ask("And Saturday?", /in Parramatta, New South Wales: showers/);
    assert.ok(wx.hits.some((u) => u.startsWith("/v1/forecast")), "the forecast was fetched from the internet");
    assert.equal(ph.starts(), 1, "a quick turn never starts a model");
    assert.equal(onPhone.seen.length, 0, "no AI was asked");

    // A normal chat turn: the phone's AI is started once (one model), the online AI is never used.
    await ask("hi", /Hello from the phone/);
    assert.equal(ph.starts(), 2, "exactly one model started for the chat turn");
    // The phone's AI uses the internet through its one tool, with Local AI only on.
    await ask("what are the opening hours on that page?", /open 9 to 5/);
    assert.equal(ph.starts(), 2, "the running model is reused, nothing else is started");
    assert.ok(!ph.st.calls.includes("/local-model/expert/start"), "no specialist model was loaded");
  } finally {
    await e.stop();
    onPhone.close();
    page.close();
    wx.close();
    ph.close();
  }
});

test("'run my <routine>' for a routine with saved code: the script runs and its result comes back with no AI", { timeout: 60000 }, async () => {
  const SCRIPT = 'return "Yellow bin tonight.";';
  // Script-writing requests get the script; anything else is an ordinary AI reply.
  const ai = await fakeModel((body) => (/without AI/.test(JSON.stringify(body.messages)) ? { text: SCRIPT } : { text: "Hi from the AI." }));
  const e = await startEngine();
  try {
    await e.call("/api/settings/providers/cloud", "PUT", { kind: "openai", label: "Cloud", baseUrl: ai.url, defaultModel: "fake", enabled: true });
    await e.call("/api/settings/general", "PUT", { defaultProvider: "cloud" });
    const main = (await e.call("/api/state")).data.bots.find((b) => b.name === "Main");
    await e.call(`/api/bots/${main.id}`, "PATCH", { approvalMode: "auto" });
    const r = (await e.call("/api/routines", "POST", { botId: main.id, title: "Bin night check", prompt: "Say which bin goes out.", schedule: { kind: "daily", time: "03:00" } })).data;
    // One good AI run, and DanDroid saves the job as code (as it does on the phone).
    await e.call(`/api/routines/${r.id}/run`, "POST", {});
    await e.until(async () => (await e.call("/api/routines")).data.find((x) => x.id === r.id).mode === "script", "script mode", 20000);
    const calls = ai.seen.length;
    const replies = async () => (await e.call(`/api/bots/${main.id}/messages`)).data.filter((m) => m.role === "assistant");
    const before = (await replies()).length;
    await e.call(`/api/bots/${main.id}/messages`, "POST", { text: "Run my bin night check" });
    const got = await e.until(async () => { const l = await replies(); return l.length > before && l.at(-1).status === "done" && l.at(-1); }, "reply");
    assert.equal(got.text, "Yellow bin tonight.");
    const run = (await e.call(`/api/routines/${r.id}/runs`)).data[0];
    assert.equal(run.via, "script");
    assert.equal(run.status, "succeeded");
    assert.equal(ai.seen.length, calls, "no AI was asked");
    // A routine without saved code isn't taken: the AI handles that request as before.
    await e.call("/api/routines", "POST", { botId: main.id, title: "Weekly recap", prompt: "Recap my week.", schedule: { kind: "daily", time: "04:00" } });
    await e.call(`/api/bots/${main.id}/messages`, "POST", { text: "run my weekly recap" });
    await e.until(async () => ai.seen.length > calls, "the AI took it");
  } finally {
    await e.stop();
    ai.close();
  }
});

test("calendar for any day, and the new everyday questions, are matched strictly", () => {
  const r = q.quickRequest;
  assert.deepEqual(r("What do I have on for Thursday?"), { kind: "calendar", day: "thursday" });
  assert.deepEqual(r("what's on next monday"), { kind: "calendar", day: "next monday" });
  assert.deepEqual(r("What have I got on the 15th?"), { kind: "calendar", day: "the 15th" });
  assert.deepEqual(r("what's on 15 december"), { kind: "calendar", day: "15 december" });
  assert.deepEqual(r("What's on this week?"), { kind: "calendar", day: "this week" });
  assert.deepEqual(r("am I free on Friday"), { kind: "calendar", day: "friday" });
  assert.deepEqual(r("What does my week look like?"), { kind: "calendar", day: "this week" });
  assert.deepEqual(r("What's my day look like?"), { kind: "my-day" });
  assert.deepEqual(r("brief me"), { kind: "my-day" });
  assert.deepEqual(r("Who's waiting on me?"), { kind: "replies" });
  assert.deepEqual(r("what emails do I need to reply to"), { kind: "replies" });
  assert.deepEqual(r("Any missed calls?"), { kind: "missed-calls" });
  assert.deepEqual(r("show my routines"), { kind: "routines" });
  assert.deepEqual(r("What have you done today?"), { kind: "what-i-did" });
  assert.deepEqual(r("When do I need to leave?"), { kind: "journeys" });
  for (const t of ["What do I have on for Thursday, and should I cancel?", "what's on my mind", "Who's waiting on me at the shops and why", "reply to Alex Example's email", "draft a reply to the school", "any missed calls from Alex Example I should return?"])
    assert.equal(r(t), null, t);
  // Follow-ups after a calendar answer: any day.
  const cal = { kind: "calendar", day: "thursday" };
  assert.deepEqual(q.quickFollowUp("And Friday?", cal), { kind: "calendar", day: "friday" });
  assert.deepEqual(q.quickFollowUp("what about next week", cal), { kind: "calendar", day: "next week" });
  assert.deepEqual(q.quickFollowUp("the 15th?", cal), { kind: "calendar", day: "the 15th" });
});

test("calendar day phrases become dates with plain date maths", () => {
  // Sunday 13 December 2026 (weekday 0).
  const d = (p) => q.calendarDays(p, "2026-12-13", 0);
  assert.deepEqual(d("today"), { from: "2026-12-13", days: 1, label: "Today" });
  assert.deepEqual(d("tomorrow"), { from: "2026-12-14", days: 1, label: "Tomorrow" });
  assert.deepEqual(d("thursday"), { from: "2026-12-17", days: 1, label: "Thursday 17 December" });
  assert.deepEqual(d("sunday"), { from: "2026-12-13", days: 1, label: "Today" });
  assert.deepEqual(d("next sunday"), { from: "2026-12-20", days: 1, label: "Sunday 20 December" });
  assert.deepEqual(d("the 15th"), { from: "2026-12-15", days: 1, label: "Tuesday 15 December" });
  assert.deepEqual(d("the 2nd"), { from: "2027-01-02", days: 1, label: "Saturday 2 January" }, "a passed day means next month");
  assert.deepEqual(d("3 january"), { from: "2027-01-03", days: 1, label: "Sunday 3 January" }, "an earlier month means next year");
  assert.deepEqual(d("december 25"), { from: "2026-12-25", days: 1, label: "Friday 25 December" });
  assert.deepEqual(d("this week"), { from: "2026-12-13", days: 7, label: "The next 7 days" });
  assert.deepEqual(d("next week"), { from: "2026-12-14", days: 7, label: "Next week (from Monday 14 December)" });
  assert.deepEqual(d("the weekend"), { from: "2026-12-12", days: 2, label: "The weekend (Saturday 12 December)" });
  assert.equal(d("31 november"), null);
  assert.equal(d("someday"), null);
  // Wednesday 16 December 2026.
  assert.deepEqual(q.calendarDays("the weekend", "2026-12-16", 3), { from: "2026-12-19", days: 2, label: "The weekend (Saturday 19 December)" });
});

test("'What do I have on for Thursday?' then 'And Friday?': read from the calendar by plain code, no AI, no model", { timeout: 60000 }, async () => {
  // The engine runs in UTC here, so "Thursday" is worked out the same way below.
  const now = new Date();
  const ymd = (n) => new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + n)).toISOString().slice(0, 10);
  const thu = ymd((4 - now.getUTCDay() + 7) % 7);
  const fri = ymd((5 - now.getUTCDay() + 7) % 7);
  const events = [
    { summary: "Year 9 excursion", start: { dateTime: `${thu}T09:00:00Z` }, end: { dateTime: `${thu}T15:00:00Z` } },
    { summary: "Staff meeting", start: { dateTime: `${thu}T15:30:00Z` }, end: { dateTime: `${thu}T16:30:00Z` } },
    { summary: "Pick up Alex Example", start: { dateTime: `${fri}T07:00:00Z` }, end: { dateTime: `${fri}T07:30:00Z` } },
  ];
  const c = await fakeComposio({
    accounts: [{ id: "ca_personal", alias: "personal", toolkit: "googlecalendar" }],
    tools: { GOOGLECALENDAR_LIST_CALENDARS: [], GOOGLECALENDAR_EVENTS_LIST: ["calendarId", "timeMin", "timeMax", "singleEvents", "maxResults"] },
    handlers: {
      GOOGLECALENDAR_LIST_CALENDARS: () => ({ items: [{ id: "me@example.com", summary: "Personal", accessRole: "owner", primary: true }] }),
      GOOGLECALENDAR_EVENTS_LIST: (a) => ({ items: events.filter((e) => new Date(e.start.dateTime) >= new Date(a.timeMin) && new Date(e.start.dateTime) < new Date(a.timeMax)) }),
    },
  });
  const ai = await fakeModel(() => ({ text: "Hi from the AI." }));
  const e = await startEngine({ env: { TZ: "UTC", MAUSDROID_COMPOSIO_API: c.url } });
  try {
    assert.equal((await e.call("/api/composio/key", "POST", { key: "ak_test" })).status, 200);
    await e.call("/api/settings/providers/cloud", "PUT", { kind: "openai", label: "Cloud", baseUrl: ai.url, defaultModel: "fake", enabled: true });
    await e.call("/api/settings/general", "PUT", { defaultProvider: "cloud" });
    const main = (await e.call("/api/state")).data.bots.find((b) => b.name === "Main");
    const replies = async () => (await e.call(`/api/bots/${main.id}/messages`)).data.filter((m) => m.role === "assistant");
    const ask = async (text) => {
      const n = (await replies()).length;
      await e.call(`/api/bots/${main.id}/messages`, "POST", { text });
      return e.until(async () => { const r = await replies(); return r.length > n && r.at(-1).status === "done" && r.at(-1); }, `reply to ${text}`, 15000);
    };
    const thursday = await ask("What do I have on for Thursday?");
    assert.match(thursday.text, /09:00–15:00 Year 9 excursion\n- 15:30–16:30 Staff meeting/);
    const friday = await ask("And Friday?");
    assert.match(friday.text, /07:00–07:30 Pick up Alex Example/);
    const week = await ask("What's on this week?");
    assert.match(week.text, /^The next 7 days/);
    assert.match(week.text, /Year 9 excursion[\s\S]*Pick up Alex Example|Pick up Alex Example[\s\S]*Year 9 excursion/);
    assert.equal(ai.seen.length, 0, "no AI was asked");
  } finally {
    await e.stop();
    ai.close();
    c.close?.();
  }
});

test("a routine that reacts to alerts gets saved code after one good AI run, and the code reads the alert", { timeout: 60000 }, async () => {
  const SCRIPT = 'async ({ alert }) => { const a = await alert(); if (!a) throw new Error("no alert"); return /Excursion/.test(a) ? "Excursion notice seen." : "Other notice."; }';
  const ai = await fakeModel((body) => (/without AI/.test(JSON.stringify(body.messages)) ? { text: SCRIPT } : { text: "Noted the notice." }));
  const e = await startEngine();
  try {
    await e.call("/api/settings/providers/cloud", "PUT", { kind: "openai", label: "Cloud", baseUrl: ai.url, defaultModel: "fake", enabled: true });
    await e.call("/api/settings/general", "PUT", { defaultProvider: "cloud" });
    const main = (await e.call("/api/state")).data.bots.find((b) => b.name === "Main");
    const r = (await e.call("/api/routines", "POST", { botId: main.id, title: "School notices", prompt: "When a school notice arrives, say whether it is about an excursion.", schedule: { kind: "alert", alert: { source: "school" } } })).data;
    const runs = async () => (await e.call(`/api/routines/${r.id}/runs`)).data;
    await e.call("/api/alerts/incoming", "POST", { id: "n1", title: "Excursion notice", body: "Year 9", source: "School", notify: false });
    await e.until(async () => (await e.call("/api/routines")).data.find((x) => x.id === r.id).mode === "script", "script mode", 20000);
    assert.equal((await runs())[0].via, "ai", "the first run was the AI");
    const calls = ai.seen.length;
    await e.call("/api/alerts/incoming", "POST", { id: "n2", title: "Excursion notice", body: "Year 10", source: "School", notify: false });
    const run = await e.until(async () => { const l = await runs(); return l.length >= 2 && l[0].status === "succeeded" && l[0]; }, "script run");
    assert.equal(run.via, "script");
    assert.equal(run.result, "Excursion notice seen.");
    // An alert carrying something like a one-time code reaches the code only as "[hidden…]".
    await e.call("/api/alerts/incoming", "POST", { id: "n3", title: "Excursion notice", body: "Your code is 123456", source: "School", notify: false });
    const hidden = await e.until(async () => { const l = await runs(); return l.length >= 3 && l[0].status === "succeeded" && l[0]; }, "third run");
    assert.equal(hidden.result, "Other notice.");
    assert.equal(ai.seen.length, calls, "no AI call for the scripted runs");
  } finally {
    await e.stop();
    ai.close();
  }
});
