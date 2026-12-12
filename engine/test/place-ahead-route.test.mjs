// place_ahead with a journey in progress: the route ahead is searched (Along Route Search, POST,
// at most 150 points) and the side of the road comes from the route, so bends are handled.
import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { fakeComposio } from "./_composio.mjs";
import { at, fakeBridge, fakeModel, fakeTomtom, fix, toolRunner } from "./_ahead.mjs";
import { morningTz, startEngine, useModel } from "./_engine.mjs";

const P0 = { lat: -33.9123, lon: 151.2345 };

test("place_ahead: journey in progress uses searchAlongRoute and the route's side of the road", { timeout: 90_000 }, async (t) => {
  const inMin = (m) => new Date(Date.now() + m * 60_000).toISOString();
  const events = [{ id: "a", summary: "City appointment", start: { dateTime: inMin(40) }, end: { dateTime: inMin(70) }, location: "Sample Medical Centre" }];
  const composio = await fakeComposio({
    accounts: [{ id: "acc", toolkit: "googlecalendar" }],
    tools: { GOOGLECALENDAR_LIST_CALENDARS: [], GOOGLECALENDAR_EVENTS_LIST: ["calendarId", "timeMin", "timeMax", "singleEvents", "orderBy", "maxResults"] },
    handlers: {
      GOOGLECALENDAR_LIST_CALENDARS: () => ({ items: [{ id: "personal", summary: "Personal", primary: true, accessRole: "owner" }] }),
      GOOGLECALENDAR_EVENTS_LIST: (a) => ({ items: events.filter((e) => Date.parse(e.start.dateTime) >= Date.parse(a.timeMin) && Date.parse(e.start.dateTime) < Date.parse(a.timeMax)) }),
    },
  });
  // The route goes north 500 m, then bends east for 1 km (a turn to the right), a point every 5 m.
  const Q = at(P0, 500, 0);
  const route = [];
  for (let m = 0; m < 500; m += 5) route.push(at(P0, m, 0));
  for (let m = 0; m <= 1000; m += 5) route.push(at(Q, m, 90));
  const br = await fakeBridge();
  const tt = await fakeTomtom({ home: P0, dest: at(Q, 1000, 90), route, results: [] });
  const queue = [];
  const m = await fakeModel((body) => {
    const last = body.messages.at(-1);
    if (last.role === "user" && /^TOOL /.test(String(last.content))) return queue.shift() ?? { text: "Done." };
    return { text: "Done." };
  });
  const e = await startEngine({ env: { TZ: morningTz(), MAUSDROID_COMPOSIO_API: composio.url, MAUSDROID_BRIDGE_URL: br.url, MAUSDROID_BRIDGE_TOKEN: "x", MAUSDROID_TOMTOM_API: tt.url, MAUSDROID_AHEAD_GAP_MS: "20" } });
  t.after(async () => {
    await e.stop();
    composio.close();
    br.close();
    tt.close();
    m.close();
    fs.rmSync(e.dir, { recursive: true, force: true });
  });
  await useModel(e, m.url);
  const maus = (await e.call("/api/state")).data.bots.find((b) => b.name === "Main");
  const run = await toolRunner(e, maus, m, queue);
  assert.equal((await e.call("/api/composio/key", "POST", { key: "ak_test" })).status, 200);
  await e.call("/api/places", "POST", { name: "Home", address: "1 Home St, Sampletown", home: true, district: "Metropolitan" });
  await e.call("/api/places", "POST", { name: "Sample Medical Centre", address: "10 Example St, Sydney", bufferMinutes: 15 });
  await e.call("/api/journeys/settings", "PUT", { keys: { tomtom: "TT-sample-key-123" } });

  // Dan is 100 m along the route, driving north. The florist sits just north of the eastbound leg.
  const p1 = at(P0, 100, 0);
  const florist = { name: "Bend Blooms", lat: at(Q, 700, 90).lat + 50 / 111_195, lon: at(Q, 700, 90).lon };
  tt.state.results = [florist];
  const ask = async () => {
    br.st.fixes = [fix(P0, 0), fix(p1, 8)];
    tt.calls.length = 0;
    return JSON.parse(await run("place_ahead", { query: "florist" }));
  };

  // No journey in progress yet: a plain search around Dan.
  let r = await ask();
  assert.equal(tt.calls.length, 1);
  assert.equal(tt.calls[0].method, "GET");
  assert.match(tt.calls[0].path, /^\/search\/2\/search\/florist\.json$/);

  // Check the drive, then say "on my way": now the route is the guide.
  br.st.fixes = [fix(P0, 0)];
  const today = JSON.parse(await run("journeys_today"));
  await run("journey_drive", { key: today[0].key });
  await run("journey_on_my_way", { key: today[0].key });
  r = await ask();
  assert.equal(tt.calls.length, 1, "one counted TomTom call");
  const call = tt.calls[0];
  assert.equal(call.method, "POST");
  assert.match(call.path, /^\/search\/2\/searchAlongRoute\/florist\.json$/);
  assert.equal(call.query.maxDetourTime, "600");
  assert.equal(call.query.limit, "10");
  const pts = call.body.route.points;
  assert.ok(pts.length > 1 && pts.length <= 150, `route points thinned to at most 150 (got ${pts.length})`);
  assert.deepEqual(Object.keys(pts[0]).sort(), ["lat", "lon"]);

  // Straight-line from Dan, heading north, the florist is on the right...
  const rad = Math.PI / 180;
  const brg = (Math.atan2(Math.sin((florist.lon - p1.lon) * rad) * Math.cos(florist.lat * rad), Math.cos(p1.lat * rad) * Math.sin(florist.lat * rad) - Math.sin(p1.lat * rad) * Math.cos(florist.lat * rad) * Math.cos((florist.lon - p1.lon) * rad)) / rad + 360) % 360;
  assert.ok(brg > 10 && brg < 120, `straight-line bearing says right (${brg.toFixed(0)}°)`);
  // ...but the route bends right and the place is on its left, so "left" is what's said.
  assert.equal(r.results[0].name, "Bend Blooms");
  assert.equal(r.results[0].side, "left");
  assert.equal(r.results[0].where, "ahead on your route");
  assert.match(r.say, /on your left/);
  br.st.fixes = [fix(P0, 0), fix(p1, 8)];
  const asked = JSON.parse(await run("place_ahead", { query: "florist", side: "right" }));
  assert.ok(asked.results.every((x) => x.side === "left"), "nothing on the right is claimed");
  assert.match(asked.say, /None on the right.*on the left/);
});
