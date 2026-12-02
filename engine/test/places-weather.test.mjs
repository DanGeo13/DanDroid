// Stage 2: places from the calendar and Bureau of Meteorology warnings matched to them.
// A fake Google Calendar (through the Composio stand-in) and a fake Bureau feed play the providers.
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import test from "node:test";
import { fakeComposio } from "./_composio.mjs";
import { morningTz, startEngine } from "./_engine.mjs";

const rss = (items) => `<?xml version="1.0"?><rss version="2.0"><channel><title>NSW warnings</title>${items
  .map((t, i) => `<item><title>${t}</title><link>https://www.bom.gov.au/products/IDN2${i}.shtml</link><guid>w${i}-${t.length}</guid><pubDate>Mon, 30 Nov 2026 07:00:00 GMT</pubDate></item>`)
  .join("")}</channel></rss>`;

async function fakeBom() {
  const st = { status: 200, items: [] };
  const server = http.createServer((req, res) => {
    st.ua = req.headers["user-agent"];
    if (st.status !== 200) return res.writeHead(st.status).end("no");
    res.writeHead(200, { "content-type": "application/rss+xml" }).end(rss(st.items));
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  return { url: `http://127.0.0.1:${server.address().port}/warnings_nsw.xml`, st, close: () => server.close() };
}

test("places: calendar plans, venue matching and confirmation; weather: area and time matching, one alert, withdrawn and stale", async (t) => {
  const inH = (h) => new Date(Date.now() + h * 3600_000).toISOString();
  const event = (id, summary, at, extra = {}) => ({ id, summary, start: { dateTime: inH(at) }, end: { dateTime: inH(at + 1) }, ...extra });
  const events = [
    event("e1", "Dentist", 1, { location: "The Clinic, 1 Main St" }),
    event("e2", "Planning meeting", 2, { location: "Library or Hall B" }),
    event("e3", "Phone catch-up", 3),
    event("e4", "Cancelled thing", 1.5, { status: "cancelled", location: "Somewhere" }),
    event("e5", "Declined thing", 2.5, { attendees: [{ self: true, responseStatus: "declined" }], location: "Elsewhere" }),
    { id: "e6", summary: "All day", start: { date: "2026-12-01" }, end: { date: "2026-12-02" } },
  ];
  const composio = await fakeComposio({
    accounts: [{ id: "acc", toolkit: "googlecalendar" }],
    tools: { GOOGLECALENDAR_LIST_CALENDARS: [], GOOGLECALENDAR_EVENTS_LIST: ["calendarId", "timeMin", "timeMax", "singleEvents", "orderBy", "maxResults"] },
    handlers: {
      GOOGLECALENDAR_LIST_CALENDARS: () => ({ items: [{ id: "personal", summary: "Personal", primary: true, accessRole: "owner" }, { id: "other", summary: "Other", accessRole: "reader" }] }),
      GOOGLECALENDAR_EVENTS_LIST: (a) => {
        if (a.calendarId !== "personal") return { items: [{ id: "x", summary: "Not chosen", start: { dateTime: inH(1) }, end: { dateTime: inH(2) }, location: "The Clinic" }] };
        const min = Date.parse(a.timeMin), max = Date.parse(a.timeMax);
        return { items: events.filter((e) => !e.start.dateTime || (Date.parse(e.start.dateTime) >= min && Date.parse(e.start.dateTime) < max)) };
      },
    },
  });
  const bom = await fakeBom();
  const e = await startEngine({ env: { TZ: morningTz(), MAUSDROID_COMPOSIO_API: composio.url, MAUSDROID_BOM_FEED: bom.url } });
  t.after(async () => {
    await e.stop();
    composio.close();
    bom.close();
    fs.rmSync(e.dir, { recursive: true, force: true });
  });
  assert.equal((await e.call("/api/composio/key", "POST", { key: "ak_test" })).status, 200);

  // Saved places, with validation.
  assert.equal((await e.call("/api/places", "POST", { name: "Home", district: "Atlantis" })).status, 400);
  const home = (await e.call("/api/places", "POST", { name: "Home", district: "Metropolitan", home: true })).data;
  const clinic = (await e.call("/api/places", "POST", { name: "The Clinic", aliases: "dentist, clinic", district: "Metropolitan", bufferMinutes: 15 })).data;
  const school = (await e.call("/api/places", "POST", { name: "School", aliases: ["work"], district: "Hunter" })).data;
  assert.equal(clinic.bufferMinutes, 15);
  assert.deepEqual(clinic.aliases, ["dentist", "clinic"]);

  // Plans for today and tomorrow (only the chosen calendar; cancelled, declined and all-day events left out).
  const both = async (refresh = "1") => {
    const a = (await e.call(`/api/places/expected?day=today&refresh=${refresh}`)).data;
    const b = (await e.call(`/api/places/expected?day=tomorrow&refresh=${refresh}`)).data;
    return [...a.stops, ...b.stops];
  };
  let stops = await both();
  const titles = stops.filter((s) => !s.home).map((s) => s.title);
  assert.deepEqual(titles, ["Dentist", "Planning meeting", "Phone catch-up"]);
  assert.ok(stops.some((s) => s.home && s.place.name === "Home" && s.note === "Saved starting place"));
  const dentist = stops.find((s) => s.title === "Dentist");
  assert.equal(dentist.place.name, "The Clinic");
  assert.equal(dentist.confidence, "likely");
  const meeting = stops.find((s) => s.title === "Planning meeting");
  assert.equal(meeting.confidence, "unknown");
  assert.deepEqual(meeting.ambiguous, ["Library", "Hall B"]);
  const call = stops.find((s) => s.title === "Phone catch-up");
  assert.equal(call.confidence, "unknown");
  assert.equal(call.note, "No venue in the calendar");
  assert.ok(!composio.calls.some((c) => c.path.endsWith("GOOGLECALENDAR_EVENTS_LIST") && c.body?.arguments?.calendarId === "other"), "only the primary/save calendar is read by default");

  // Dan confirms the ambiguous venue; it stays confirmed after the calendar is read again.
  assert.equal((await e.call("/api/places/venue", "POST", { key: meeting.key, placeId: school.id })).status, 200);
  stops = await both();
  const confirmed = stops.find((s) => s.title === "Planning meeting");
  assert.equal(confirmed.confidence, "confirmed");
  assert.equal(confirmed.place.name, "School");

  // An event moves out of the window and another is cancelled: the plans follow the calendar.
  events[0].start.dateTime = inH(60);
  events[2].status = "cancelled";
  stops = await both();
  assert.deepEqual(stops.filter((s) => !s.home).map((s) => s.title), ["Planning meeting"]);
  events[0].start.dateTime = inH(1);
  delete events[2].status;
  await both();

  // Weather: a land warning for the clinic's district matches the dentist (now within 24 h); marine and
  // unrelated districts don't; the Bureau's terms are respected with an identifying user agent.
  bom.st.items = [
    "Severe Thunderstorm Warning for parts of Metropolitan and Hunter Forecast Districts",
    "Strong Wind Warning for Sydney Coastal Waters",
    "Flood Watch for Riverina",
  ];
  let w = (await e.call("/api/weather/refresh", "POST", {})).data;
  assert.equal(w.ok, true);
  assert.equal(w.stale, false);
  assert.match(bom.st.ua, /DanDroid/);
  assert.equal(w.affecting.length, 1);
  assert.match(w.affecting[0].title, /Severe Thunderstorm/);
  const related = w.affecting[0].related.map((r) => r.title).sort();
  assert.ok(related.includes("Dentist") && related.includes("Planning meeting") && related.includes("At Home"), JSON.stringify(related));
  assert.ok(!w.other.some((x) => /Coastal Waters/.test(x.title)), "marine warnings left out");
  assert.ok(w.other.some((x) => /Riverina/.test(x.title)));
  const weatherAlerts = async () => (await e.call("/api/alerts")).data.filter((a) => a.type === "weather");
  const first = await weatherAlerts();
  assert.equal(first.length, related.length, "one alert per plan affected");
  assert.equal(related.filter((r) => r === "At Home").length, 1, "home listed once, not once per day");
  assert.ok(first.every((a) => a.tier === "info"), "new weather alerts start quiet (Updates)");
  assert.match(first.find((a) => /Clinic/.test(a.title)).body, /Bureau of Meteorology/);

  // Checking again doesn't repeat the alerts.
  await e.call("/api/weather/refresh", "POST", {});
  assert.equal((await weatherAlerts()).length, first.length);

  // The Bureau withdraws the warning: it disappears.
  bom.st.items = ["Cancellation of Severe Thunderstorm Warning for parts of Metropolitan and Hunter Forecast Districts"];
  w = (await e.call("/api/weather/refresh", "POST", {})).data;
  assert.equal(w.affecting.length, 0);

  // A failed check is shown as unknown (stale), never as all clear.
  bom.st.status = 503;
  w = (await e.call("/api/weather/refresh", "POST", {})).data;
  assert.equal(w.ok, false);
  assert.equal(w.stale, true);
  assert.match(w.error, /503/);

  // Weather can be switched off.
  assert.equal((await e.call("/api/weather/settings", "PUT", { enabled: false })).data.enabled, false);

  // One-time location check: without the phone it says so instead of inventing a place.
  const loc = (await e.call("/api/places/check-location", "POST", {})).data;
  assert.equal(loc.ok, false);
  assert.ok(loc.problem);

  // Deleting a place clears venue choices that pointed at it.
  await e.call(`/api/places/${school.id}`, "DELETE");
  stops = await both();
  assert.notEqual(stops.find((s) => s.title === "Planning meeting").confidence, "confirmed");
  assert.equal((await e.call("/api/places")).data.places.length, 2);
  void home;
});
