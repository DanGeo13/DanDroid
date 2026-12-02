// Work events default to the Work place; trips start from where Dan will really be (fresh phone location,
// else the previous event, else Home); back-to-back events at the same place show and sound nothing.
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import test from "node:test";
import { fakeComposio } from "./_composio.mjs";
import { morningTz, startEngine } from "./_engine.mjs";

async function serve(handler) {
  const calls = [];
  const server = http.createServer((req, res) => {
    let b = "";
    req.on("data", (d) => (b += d));
    req.on("end", () => {
      const url = new URL(req.url, "http://x");
      calls.push({ path: url.pathname, query: Object.fromEntries(url.searchParams) });
      const out = handler(url, b ? JSON.parse(b) : {});
      res.writeHead(typeof out === "number" ? out : 200, { "content-type": "application/json" }).end(JSON.stringify(typeof out === "number" ? {} : out));
    });
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  return { url: `http://127.0.0.1:${server.address().port}`, calls, close: () => server.close() };
}

const POS = { home: { lat: -33.8, lon: 151.0 }, work: { lat: -33.81, lon: 151.05 }, smith: { lat: -33.815, lon: 151.0 }, clinic: { lat: -33.87, lon: 151.2 } };

async function world({ bridge } = {}) {
  const inMin = (m) => new Date(Date.now() + m * 60_000).toISOString();
  const ev = (id, summary, start, end, location) => ({ id, summary, start: { dateTime: inMin(start) }, end: { dateTime: inMin(end) }, ...(location ? { location } : {}) });
  const cals = {
    personal: [ev("c", "Staff meeting", 150, 170, "Room 4"), ev("e", "Dentist", 330, 360, "Sample Medical Centre")],
    work: [ev("a", "Period 1", 30, 80), ev("b", "Period 2", 90, 140), ev("d", "PD day", 200, 300, "12 Smith St, Parramatta NSW 2150")],
  };
  const composio = await fakeComposio({
    accounts: [{ id: "acc", toolkit: "googlecalendar" }],
    tools: { GOOGLECALENDAR_LIST_CALENDARS: [], GOOGLECALENDAR_EVENTS_LIST: ["calendarId", "timeMin", "timeMax", "singleEvents", "orderBy", "maxResults"] },
    handlers: {
      GOOGLECALENDAR_LIST_CALENDARS: () => ({ items: [{ id: "personal", summary: "Personal", primary: true, accessRole: "owner" }, { id: "work", summary: "School", accessRole: "owner" }] }),
      GOOGLECALENDAR_EVENTS_LIST: (a) => ({ items: (cals[a.calendarId] ?? []).filter((e) => Date.parse(e.start.dateTime) >= Date.parse(a.timeMin) && Date.parse(e.start.dateTime) < Date.parse(a.timeMax)) }),
    },
  });
  const tomtom = await serve((url) => {
    if (url.pathname.startsWith("/search/2/geocode/")) {
      const q = decodeURIComponent(url.pathname.split("/").pop()).toLowerCase();
      return { results: [{ position: q.includes("home") ? POS.home : q.includes("work") ? POS.work : q.includes("smith") ? POS.smith : POS.clinic }] };
    }
    if (url.pathname.startsWith("/routing/")) return { routes: [{ summary: { travelTimeInSeconds: 20 * 60, trafficDelayInSeconds: 60, lengthInMeters: 15000 } }] };
    return 404;
  });
  // Events run up to ~6 hours ahead: keep them on one local day whatever time the tests run.
  const env = { TZ: morningTz(), MAUSDROID_COMPOSIO_API: composio.url, MAUSDROID_TOMTOM_API: tomtom.url, MAUSDROID_TFNSW_API: "http://127.0.0.1:9" };
  if (bridge) Object.assign(env, { MAUSDROID_BRIDGE_URL: bridge.url, MAUSDROID_BRIDGE_TOKEN: "x" });
  const e = await startEngine({ env });
  assert.equal((await e.call("/api/composio/key", "POST", { key: "ak_test" })).status, 200);
  await e.call("/api/places", "POST", { name: "Home", address: "1 Home St, Sampletown", home: true });
  await e.call("/api/places", "POST", { name: "School", address: "10 Work Rd, Sampletown", work: true, bufferMinutes: 5 });
  await e.call("/api/places", "POST", { name: "Sample Medical Centre", address: "Clinic Rd", bufferMinutes: 10 });
  await e.call("/api/journeys/settings", "PUT", { keys: { tomtom: "TT-sample-key-123" } });
  await e.call("/api/places/settings", "PUT", { work: { calendars: [{ accountId: "acc", calendarId: "work" }], keywords: "staff, yard duty" } });
  const stop = async () => {
    await e.stop();
    composio.close();
    tomtom.close();
    bridge?.close();
    fs.rmSync(e.dir, { recursive: true, force: true });
  };
  return { e, tomtom, stop };
}

test("smart locations: work events go to Work, off-site addresses stay, back-to-back events at one place show and sound nothing", async (t) => {
  const { e, tomtom, stop } = await world();
  t.after(stop);
  const day = (await e.call("/api/places/expected?day=today&refresh=1")).data;
  const by = (title) => day.stops.find((s) => s.title === title);
  assert.equal(by("Period 1").place?.name, "School", "work calendar, no venue → Work");
  assert.equal(by("Period 1").note, "Work (default for work events)");
  assert.equal(by("Period 1").work, true);
  assert.equal(by("Staff meeting").place?.name, "School", "keyword + a room name → Work");
  assert.equal(by("Staff meeting").note, "Work (Room 4)");
  assert.equal(by("PD day").place, undefined, "an off-site address is kept");
  assert.equal(by("PD day").venue, "12 Smith St, Parramatta NSW 2150");
  assert.equal(by("Dentist").place?.name, "Sample Medical Centre");
  assert.equal(by("Dentist").work, undefined, "not a work event");

  // Journeys lists only real trips: Period 2 and the staff meeting follow an event at School.
  const list = (await e.call("/api/journeys")).data.journeys.map((j) => j.title);
  assert.deepEqual(list, ["Period 1", "PD day", "Dentist"]);

  // The first event starts from Home; the dentist starts from the PD day venue (it ends 30 minutes before).
  const keyOf = (title) => by(title).key;
  const p1 = (await e.call(`/api/journeys/drive?key=${encodeURIComponent(keyOf("Period 1"))}`)).data;
  assert.equal(p1.origin, "Home (saved)");
  assert.equal(p1.destination, "School");
  const dentist = (await e.call(`/api/journeys/drive?key=${encodeURIComponent(keyOf("Dentist"))}`)).data;
  assert.equal(dentist.origin, "12 Smith St, Parramatta NSW 2150 (after PD day)");
  assert.ok(tomtom.calls.some((c) => c.path.includes(`${POS.smith.lat},${POS.smith.lon}:${POS.clinic.lat},${POS.clinic.lon}`)), "route from the PD venue");

  // Asking directly about Period 2: no trip, and no TomTom request is spent on it.
  const before = tomtom.calls.filter((c) => c.path.startsWith("/routing/")).length;
  const p2 = (await e.call(`/api/journeys/drive?key=${encodeURIComponent(keyOf("Period 2"))}`)).data;
  assert.equal(p2.alreadyThere, true);
  assert.deepEqual(p2.options, []);
  assert.equal(tomtom.calls.filter((c) => c.path.startsWith("/routing/")).length, before, "no route requested");

  // No alerts for events at the place Dan is already at.
  await e.call("/api/journeys/check", "POST", {});
  const alerts = (await e.call("/api/alerts")).data.filter((a) => a.type === "journey");
  assert.ok(!alerts.some((a) => /Period 2|Staff meeting/.test(a.title)), "silent for back-to-back events at one place");
});

test("smart locations: a fresh phone location is the start point; stale or switched off falls back; at the venue means nothing to show", async (t) => {
  const st = { fix: null, calls: 0 };
  const bridge = await serve((url, body) => {
    if (url.pathname === "/secret/encrypt") return { cipher: Buffer.from(body.plain).toString("base64") };
    if (url.pathname === "/secret/decrypt") return { plain: Buffer.from(body.cipher, "base64").toString() };
    if (url.pathname === "/location/get") return (st.calls++, st.fix);
    return {};
  });
  const { e, tomtom, stop } = await world({ bridge });
  t.after(stop);
  const day = (await e.call("/api/places/expected?day=today&refresh=1")).data;
  const key = day.stops.find((s) => s.title === "Period 1").key;
  const drive = async () => (await e.call(`/api/journeys/drive?key=${encodeURIComponent(key)}&refresh=1`)).data;

  // Fresh fix somewhere else: the trip starts there.
  st.fix = { latitude: -33.9, longitude: 151.1, accuracy_m: 20, age_s: 60, permission: "granted" };
  let r = await drive();
  assert.equal(r.origin, "Where you are now");
  assert.ok(tomtom.calls.some((c) => c.path.includes(`-33.9,151.1:${POS.work.lat},${POS.work.lon}`)));

  // Stale fix: back to Home.
  st.fix = { latitude: -33.9, longitude: 151.1, age_s: 3600, stale: true, permission: "granted" };
  r = await drive();
  assert.equal(r.origin, "Home (saved)");

  // Already at School (fresh fix within 300 m): no trip, and it disappears from the list.
  st.fix = { latitude: POS.work.lat + 0.001, longitude: POS.work.lon, age_s: 30, permission: "granted" };
  r = await drive();
  assert.equal(r.alreadyThere, true);
  assert.ok(!(await e.call("/api/journeys")).data.journeys.some((j) => j.key === key));

  // Switched off: no location request at all.
  await e.call("/api/journeys/settings", "PUT", { useLocation: false });
  const n = st.calls;
  r = await drive();
  assert.equal(r.origin, "Home (saved)");
  assert.equal(st.calls, n, "no location request when switched off");
});
