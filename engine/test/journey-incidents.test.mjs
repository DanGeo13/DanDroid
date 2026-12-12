// Traffic incidents on drive routes: fake TomTom (geocoding, routing with route points, incident details) and a fake calendar.
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import test from "node:test";
import { fakeComposio } from "./_composio.mjs";
import { fakeModel, morningTz, startEngine, useModel } from "./_engine.mjs";

const KEY = "TT-sample-key-123";
async function serve(handler) {
  const calls = [];
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, "http://x");
    calls.push({ path: url.pathname, query: Object.fromEntries(url.searchParams), raw: req.url });
    const out = handler(url);
    if (typeof out === "number") return res.writeHead(out).end("{}");
    res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(out));
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  return { url: `http://127.0.0.1:${server.address().port}`, calls, close: () => server.close() };
}

// A straight route from Home (-33.8, 151.0) to the clinic (-33.87, 151.2), with points the fake returns.
const points = Array.from({ length: 21 }, (_, i) => ({ latitude: -33.8 - (0.07 * i) / 20, longitude: 151.0 + (0.2 * i) / 20 }));
const onRoute = { lat: points[10].latitude, lon: points[10].longitude };
const incident = (id, cat, delay, at = onRoute, extra = {}) => ({
  type: "Feature", geometry: { type: "Point", coordinates: [at.lon, at.lat] },
  properties: { id, iconCategory: cat, delay, from: extra.from ?? "M4 near Parramatta", events: [{ description: extra.description ?? "Incident", iconCategory: cat }] },
});

async function setup(t, { startInMin = 40, withModel = false } = {}) {
  const events = [{ id: "a", summary: "Period 1", start: { dateTime: new Date(Date.now() + startInMin * 60_000).toISOString() }, end: { dateTime: new Date(Date.now() + (startInMin + 30) * 60_000).toISOString() }, location: "Sample Medical Centre" }];
  const composio = await fakeComposio({
    accounts: [{ id: "acc", toolkit: "googlecalendar" }],
    tools: { GOOGLECALENDAR_LIST_CALENDARS: [], GOOGLECALENDAR_EVENTS_LIST: ["calendarId", "timeMin", "timeMax", "singleEvents", "orderBy", "maxResults"] },
    handlers: {
      GOOGLECALENDAR_LIST_CALENDARS: () => ({ items: [{ id: "personal", summary: "Personal", primary: true, accessRole: "owner" }] }),
      GOOGLECALENDAR_EVENTS_LIST: (a) => ({ items: events.filter((e) => Date.parse(e.start.dateTime) >= Date.parse(a.timeMin) && Date.parse(e.start.dateTime) < Date.parse(a.timeMax)) }),
    },
  });
  const state = { incidents: [] };
  const tomtom = await serve((url) => {
    if (url.searchParams.get("key") !== KEY) return 403;
    if (url.pathname.startsWith("/search/2/geocode/")) {
      const q = decodeURIComponent(url.pathname.split("/").pop()).toLowerCase();
      return { results: [{ position: q.includes("home") ? { lat: -33.8, lon: 151.0 } : { lat: -33.87, lon: 151.2 } }] };
    }
    if (url.pathname.startsWith("/routing/1/calculateRoute/")) {
      const noTolls = url.searchParams.get("avoid") === "tollRoads";
      return { routes: [{ summary: { travelTimeInSeconds: (noTolls ? 24 : 20) * 60, trafficDelayInSeconds: 300, lengthInMeters: noTolls ? 24000 : 27000 }, legs: [{ points }] }] };
    }
    if (url.pathname === "/traffic/services/5/incidentDetails") return { incidents: state.incidents };
    return 404;
  });
  const m = withModel ? await fakeModel((body) => {
    const last = body.messages.at(-1);
    if (last.role === "user" && /^TOOL /.test(String(last.content))) return state.queue.shift() ?? { text: "Done." };
    return { text: "Done." };
  }) : null;
  state.queue = [];
  const e = await startEngine({ env: { TZ: morningTz(), MAUSDROID_COMPOSIO_API: composio.url, MAUSDROID_TOMTOM_API: tomtom.url } });
  t.after(async () => {
    await e.stop();
    composio.close();
    tomtom.close();
    m?.close();
    fs.rmSync(e.dir, { recursive: true, force: true });
  });
  await e.call("/api/composio/key", "POST", { key: "ak_test" });
  await e.call("/api/places", "POST", { name: "Home", address: "1 Home St, Sampletown", home: true, district: "Metropolitan" });
  await e.call("/api/places", "POST", { name: "Sample Medical Centre", address: "10 Example St, Sydney", bufferMinutes: 10 });
  await e.call("/api/journeys/settings", "PUT", { keys: { tomtom: KEY } });
  const key = (await e.call("/api/journeys")).data.journeys[0].key;
  const drive = async () => (await e.call(`/api/journeys/drive?key=${encodeURIComponent(key)}&refresh=1`)).data;
  const used = async () => (await e.call("/api/journeys")).data.providers.find((p) => p.provider === "tomtom").used;
  const alerts = async () => (await e.call("/api/alerts")).data.filter((a) => a.type === "journey");
  return { e, tomtom, state, key, drive, used, alerts, m };
}
const incCalls = (tomtom) => tomtom.calls.filter((c) => c.path === "/traffic/services/5/incidentDetails");

test("incidents: an accident shows in the drive result and the leave alert; far-away and minor ones are ignored", { timeout: 60_000 }, async (t) => {
  const { e, tomtom, state, drive, alerts, key } = await setup(t);
  state.incidents = [
    incident("crash1", 1, 600),
    incident("far", 1, 900, { lat: onRoute.lat + 0.02, lon: onRoute.lon }), // about 2 km off the route
    incident("smalljam", 6, 120),
    incident("bigjam", 6, 420, { lat: points[4].latitude, lon: points[4].longitude }, { from: "Parramatta Rd" }),
    incident("other", 0, 900), // an unknown kind is not meaningful
  ];
  const d = await drive();
  assert.deepEqual(d.incidents.map((i) => [i.id, i.kind, i.road, i.delayMinutes, i.route]), [
    ["crash1", "crash", "M4 near Parramatta", 10, "both"],
    ["bigjam", "traffic jam", "Parramatta Rd", 7, "both"],
  ]);
  const call = incCalls(tomtom)[0];
  const [minLon, minLat, maxLon, maxLat] = call.query.bbox.split(",").map(Number);
  assert.ok(minLon < 151.0 && maxLon > 151.2 && minLat < -33.87 && maxLat > -33.8 && maxLon - minLon < 0.3, "box is around the route only");
  assert.equal(call.query.key, KEY);

  // Leave-soon alert (leave-by is about 13 minutes away) carries the new crash.
  const sent = (await e.call("/api/journeys/check", "POST", {})).data.sent;
  assert.deepEqual(sent, [`${key}|soon`]);
  const [a] = await alerts();
  assert.match(a.title, /^Leave by \d+:\d\d (am|pm) for Period 1: crash on M4 near Parramatta, about 10 min delay$/);
});

test("incidents: a new 15-minute closure after the leave alert sends exactly one extra alert", { timeout: 60_000 }, async (t) => {
  const { e, state, drive, alerts, key } = await setup(t);
  state.incidents = [incident("crash1", 1, 300)];
  await drive();
  assert.deepEqual((await e.call("/api/journeys/check", "POST", {})).data.sent, [`${key}|soon`]);
  assert.equal((await alerts()).length, 1);

  state.incidents = [incident("crash1", 1, 300), incident("closed1", 8, 900, onRoute, { from: "Victoria Rd" })];
  await drive();
  assert.deepEqual((await e.call("/api/journeys/check", "POST", {})).data.sent, [`${key}|traffic`]);
  const list = await alerts();
  assert.equal(list.length, 2);
  assert.match(list[0].title, /^New: road closed on Victoria Rd, about 15 min delay, leave now$/);
  assert.equal(list[0].tier, "info", "no sound until Dan turns it on");

  // A second new incident sends nothing more, and nothing repeats.
  state.incidents.push(incident("closed2", 8, 1200, onRoute, { from: "Lane Cove Rd" }));
  await drive();
  assert.deepEqual((await e.call("/api/journeys/check", "POST", {})).data.sent, []);
  assert.equal((await alerts()).length, 2);
});

test("incidents: the call counts against the cap; at the cap no incidents call is made", { timeout: 60_000 }, async (t) => {
  const { e, tomtom, state, drive, used } = await setup(t);
  state.incidents = [incident("crash1", 1, 600)];
  const first = await drive();
  assert.equal(first.incidents.length, 1);
  assert.equal(await used(), 5, "2 geocodes + 2 routes + 1 incidents check");
  assert.equal(incCalls(tomtom).length, 1);
  await e.call("/api/journeys/settings", "PUT", { caps: { tomtom: 10 } });
  while ((await used()) < 8) await e.call("/api/journeys/test-key", "POST", { provider: "tomtom" });
  // Room for the two routes but not the incidents check: the drive still works.
  const second = await drive();
  assert.equal(second.options.length, 2);
  assert.deepEqual(second.incidents, []);
  assert.equal(incCalls(tomtom).length, 1, "no incidents call once the cap was reached");
  assert.equal(await used(), 10);
  // Nothing left at all: the existing limit message.
  const capped = await e.call(`/api/journeys/drive?key=${encodeURIComponent(first.key)}&refresh=1`);
  assert.equal(capped.status, 400);
  assert.match(capped.data.error, /limit \(10 checks\) is used up/);
  assert.equal(incCalls(tomtom).length, 1);
});

test("incidents: journey_drive includes them and never shows the key", { timeout: 60_000 }, async (t) => {
  const { e, state, m, drive } = await setup(t, { withModel: true });
  state.incidents = [incident("crash1", 1, 600)];
  await useModel(e, m.url);
  const maus = (await e.call("/api/state")).data.bots.find((b) => b.name === "Main");
  state.queue.push({ tool: "journey_drive", args: {} });
  await e.call(`/api/bots/${maus.id}/messages`, "POST", { text: "TOOL 1" });
  const result = await e.until(() => m.seen.find((b) => b.messages.at(-1).role === "tool")?.messages.at(-1), "journey_drive result");
  const text = String(typeof result.content === "string" ? result.content : JSON.stringify(result.content));
  const out = JSON.parse(text);
  assert.deepEqual(out.incidentsOnRoute, [{ kind: "crash", road: "M4 near Parramatta", description: "Incident", delayMinutes: 10, route: "both routes" }]);
  assert.doesNotMatch(text, /TT-sample/);
  void drive;
});
