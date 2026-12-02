// Stage 3: journeys. Fake TomTom (geocoding + routing with traffic, tolls on/off),
// fake Transport for NSW Trip Planner, and a fake Google Calendar.
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import test from "node:test";
import { fakeComposio } from "./_composio.mjs";
import { morningTz, startEngine } from "./_engine.mjs";

async function serve(handler) {
  const calls = [];
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, "http://x");
    calls.push({ path: url.pathname, query: Object.fromEntries(url.searchParams), auth: req.headers.authorization });
    const out = handler(url, req);
    if (typeof out === "number") return res.writeHead(out).end("{}");
    res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(out));
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  return { url: `http://127.0.0.1:${server.address().port}`, calls, close: () => server.close() };
}

test("journeys: keys, toll and no-toll leave-by times, caps, live transit, leave-now alerts once, on my way", async (t) => {
  const inMin = (m) => new Date(Date.now() + m * 60_000).toISOString();
  const events = [
    { id: "a", summary: "City appointment", start: { dateTime: inMin(40) }, end: { dateTime: inMin(70) }, location: "Sample Medical Centre" },
    { id: "b", summary: "Pick-up", start: { dateTime: inMin(55) }, end: { dateTime: inMin(70) }, location: "School" },
  ];
  const composio = await fakeComposio({
    accounts: [{ id: "acc", toolkit: "googlecalendar" }],
    tools: { GOOGLECALENDAR_LIST_CALENDARS: [], GOOGLECALENDAR_EVENTS_LIST: ["calendarId", "timeMin", "timeMax", "singleEvents", "orderBy", "maxResults"] },
    handlers: {
      GOOGLECALENDAR_LIST_CALENDARS: () => ({ items: [{ id: "personal", summary: "Personal", primary: true, accessRole: "owner" }] }),
      GOOGLECALENDAR_EVENTS_LIST: (a) => ({ items: events.filter((e) => Date.parse(e.start.dateTime) >= Date.parse(a.timeMin) && Date.parse(e.start.dateTime) < Date.parse(a.timeMax)) }),
    },
  });
  const tomtom = await serve((url) => {
    if (url.searchParams.get("key") !== "TT-sample-key-123") return 403;
    if (url.pathname.startsWith("/search/2/geocode/")) {
      const q = decodeURIComponent(url.pathname.split("/").pop()).toLowerCase();
      return { results: [{ position: q.includes("home") ? { lat: -33.8, lon: 151.0 } : q.includes("school") ? { lat: -33.81, lon: 151.02 } : { lat: -33.87, lon: 151.2 } }] };
    }
    if (url.pathname.startsWith("/routing/1/calculateRoute/")) {
      const noTolls = url.searchParams.get("avoid") === "tollRoads";
      return { routes: [{ summary: { travelTimeInSeconds: (noTolls ? 41 : 32) * 60, trafficDelayInSeconds: 12 * 60, lengthInMeters: noTolls ? 24000 : 27000 } }] };
    }
    return 404;
  });
  const tfnsw = await serve((url, req) => {
    if (req.headers.authorization !== "apikey NSW-sample-key-456") return 401;
    if (url.pathname === "/v1/tp/trip") {
      const leg = (from, to, depP, depE, arr, line, cls, rt) => ({
        origin: { disassembledName: from, departureTimePlanned: depP, departureTimeEstimated: depE }, destination: { disassembledName: to, arrivalTimePlanned: arr, arrivalTimeEstimated: arr },
        transportation: { disassembledName: line, product: { class: cls, name: cls === 100 ? "Walk" : "Train" } }, isRealtimeControlled: rt, infos: rt ? [{ subtitle: "Trackwork near Central" }] : [],
      });
      return { journeys: [{ legs: [leg("Home", "Sample Station", inMin(5), undefined, inMin(12), undefined, 100, false), leg("Sample Station", "Town Hall", inMin(13), inMin(17), inMin(30), "T1", 1, true)] }] };
    }
    return { locations: [] };
  });
  const e = await startEngine({ env: { TZ: morningTz(), MAUSDROID_COMPOSIO_API: composio.url, MAUSDROID_TOMTOM_API: tomtom.url, MAUSDROID_TFNSW_API: tfnsw.url } });
  t.after(async () => {
    await e.stop();
    composio.close();
    tomtom.close();
    tfnsw.close();
    fs.rmSync(e.dir, { recursive: true, force: true });
  });
  assert.equal((await e.call("/api/composio/key", "POST", { key: "ak_test" })).status, 200);
  await e.call("/api/places", "POST", { name: "Home", address: "1 Home St, Sampletown", home: true, district: "Metropolitan" });
  await e.call("/api/places", "POST", { name: "Sample Medical Centre", address: "10 Example St, Sydney", bufferMinutes: 15 });
  await e.call("/api/places", "POST", { name: "School", address: "School Rd", bufferMinutes: 5 });
  const list0 = (await e.call("/api/journeys")).data;
  assert.deepEqual(list0.journeys.map((j) => j.title), ["City appointment", "Pick-up"]);
  const keyA = list0.journeys[0].key, keyB = list0.journeys[1].key;

  // Without keys: a clear message, no request sent.
  const noKey = await e.call(`/api/journeys/drive?key=${encodeURIComponent(keyA)}`);
  assert.equal(noKey.status, 400);
  assert.match(noKey.data.error, /Add your TomTom key/);
  assert.equal(tomtom.calls.length, 0);

  // Keys are checked for shape, stored, and never shown back.
  assert.equal((await e.call("/api/journeys/settings", "PUT", { keys: { tomtom: "bad key!" } })).status, 400);
  const saved = await e.call("/api/journeys/settings", "PUT", { keys: { tomtom: "TT-sample-key-123", tfnsw: "NSW-sample-key-456" } });
  assert.equal(saved.status, 200);
  assert.ok(saved.data.providers.every((p) => p.configured));
  assert.doesNotMatch(JSON.stringify(saved.data) + JSON.stringify((await e.call("/api/journeys")).data), /TT-sample|NSW-sample/);
  assert.equal((await e.call("/api/journeys/test-key", "POST", { provider: "tomtom" })).data.ok, true);
  assert.equal((await e.call("/api/journeys/test-key", "POST", { provider: "tfnsw" })).data.ok, true);

  // Driving: live traffic with and without tolls; leave-by includes the place's 15 min buffer.
  const d = (await e.call(`/api/journeys/drive?key=${encodeURIComponent(keyA)}`)).data;
  assert.equal(d.destination, "Sample Medical Centre");
  assert.equal(d.origin, "Home (saved)");
  assert.deepEqual(d.options.map((o) => [o.tolls, o.minutes, o.delayMinutes]), [[true, 32, 12], [false, 41, 12]]);
  const start = Date.parse(events[0].start.dateTime);
  assert.equal(Math.round((start - Date.parse(d.options[0].leaveBy)) / 60_000), 32 + 15);
  assert.ok(d.options[0].lateMinutes >= 6 && d.options[0].lateMinutes <= 8, `about 7 min late, got ${d.options[0].lateMinutes}`);
  assert.match(d.lateMessage, /about \d+ minutes late for City appointment/);
  assert.match(d.mapsUrl, /^https:\/\/www\.google\.com\/maps\/dir\/\?api=1&origin=-33\.8,151&destination=-33\.87,151\.2&travelmode=driving$/);
  const routeCalls = tomtom.calls.filter((c) => c.path.startsWith("/routing/"));
  assert.equal(routeCalls.length, 2);
  assert.equal(routeCalls[0].query.traffic, "true");
  assert.equal(routeCalls[1].query.avoid, "tollRoads");

  // Cached for a few minutes; geocodes remembered across refreshes.
  const before = tomtom.calls.length;
  await e.call(`/api/journeys/drive?key=${encodeURIComponent(keyA)}`);
  assert.equal(tomtom.calls.length, before, "cached");
  await e.call(`/api/journeys/drive?key=${encodeURIComponent(keyA)}&refresh=1`);
  assert.equal(tomtom.calls.filter((c) => c.path.startsWith("/search/")).length, 3, "geocodes remembered (1 test + home + clinic)");

  // Public transport: realtime delay, service alert, and the TfNSW key only goes to TfNSW.
  const tr = (await e.call(`/api/journeys/transit?key=${encodeURIComponent(keyA)}`)).data;
  assert.equal(tr.live, true);
  assert.equal(tr.options[0].delayMinutes, 4);
  assert.deepEqual(tr.options[0].legs.map((l) => l.mode), ["Walk", "Train"]);
  assert.equal(tr.options[0].legs[1].line, "T1");
  assert.deepEqual(tr.options[0].alerts, ["Trackwork near Central"]);
  const tripCall = tfnsw.calls.find((c) => c.path === "/v1/tp/trip");
  assert.equal(tripCall.query.depArrMacro, "arr");
  assert.ok(!tfnsw.calls.some((c) => JSON.stringify(c).includes("TT-sample")), "TomTom key never sent to TfNSW");
  assert.ok(!tomtom.calls.some((c) => JSON.stringify(c).includes("NSW-sample")), "TfNSW key never sent to TomTom");

  // Leave-now alert: the clinic trip is already late, Dan is on his way to pick-up, so one alert only.
  assert.equal((await e.call("/api/journeys/on-my-way", "POST", { key: keyB })).status, 200);
  const sent = (await e.call("/api/journeys/check", "POST", {})).data.sent;
  assert.deepEqual(sent, [`${keyA}|now`]);
  const alerts = (await e.call("/api/alerts")).data.filter((a) => a.type === "journey");
  assert.equal(alerts.length, 1);
  assert.match(alerts[0].title, /Leave now: you'd arrive about \d+ minutes late to City appointment/);
  assert.equal(alerts[0].tier, "info", "no sound until Dan turns it on");
  assert.deepEqual((await e.call("/api/journeys/check", "POST", {})).data.sent, [], "no repeat");
  assert.equal((await e.call("/api/journeys")).data.journeys.find((j) => j.key === keyB).onMyWay, true);

  // Monthly cap: once used up, a clear message and no more requests.
  await e.call("/api/journeys/settings", "PUT", { caps: { tomtom: 10 } });
  let status = 200;
  for (let i = 0; i < 6 && status === 200; i++) status = (await e.call(`/api/journeys/drive?key=${encodeURIComponent(keyA)}&refresh=1`)).status;
  const capped = await e.call(`/api/journeys/drive?key=${encodeURIComponent(keyA)}&refresh=1`);
  assert.equal(capped.status, 400);
  assert.match(capped.data.error, /limit \(10 checks\) is used up/);
  assert.ok(tomtom.calls.filter((c) => c.path !== "/").length <= 10);

  // A provider switched off says so.
  await e.call("/api/journeys/settings", "PUT", { enabled: { tfnsw: false } });
  const off = await e.call(`/api/journeys/transit?key=${encodeURIComponent(keyA)}&refresh=1`);
  assert.equal(off.status, 400);
  assert.match(off.data.error, /switched off/);
});
