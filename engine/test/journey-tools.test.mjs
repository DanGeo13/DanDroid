// Journey tools for bots (Maus): status, key tests, today, drive, transit, late message, on my way.
// Fake TomTom, fake Transport for NSW and a fake Google Calendar, like journeys.test.mjs.
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import test from "node:test";
import { fakeComposio } from "./_composio.mjs";
import { fakeModel, morningTz, startEngine, useModel } from "./_engine.mjs";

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

test("journey tools: status, key tests, drive/transit match the API, late message text only, caps, on my way", { timeout: 90_000 }, async (t) => {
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
  let tomtomKey = "TT-sample-key-123";
  const tomtom = await serve((url) => {
    if (url.searchParams.get("key") !== tomtomKey) return 403;
    if (url.pathname.startsWith("/search/2/geocode/")) {
      const q = decodeURIComponent(url.pathname.split("/").pop()).toLowerCase();
      return { results: [{ position: q.includes("home") ? { lat: -33.8, lon: 151.0 } : { lat: -33.87, lon: 151.2 } }] };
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
  // The stand-in AI: a test queues one tool call, the bot runs it and the result comes back as a "tool" message.
  const queue = [];
  const m = await fakeModel((body) => {
    const last = body.messages.at(-1);
    if (last.role === "user" && /^TOOL /.test(String(last.content))) return queue.shift() ?? { text: "Done." };
    return { text: "Done." };
  });
  const e = await startEngine({ env: { TZ: morningTz(), MAUSDROID_COMPOSIO_API: composio.url, MAUSDROID_TOMTOM_API: tomtom.url, MAUSDROID_TFNSW_API: tfnsw.url } });
  t.after(async () => {
    await e.stop();
    composio.close();
    tomtom.close();
    tfnsw.close();
    m.close();
    fs.rmSync(e.dir, { recursive: true, force: true });
  });
  await useModel(e, m.url);
  const maus = (await e.call("/api/state")).data.bots.find((b) => b.name === "Main");
  let n = 0;
  /** Maus calls one tool; returns the text the tool gave back (and checks the tool needed no approval). */
  const tool = async (name, args = {}) => {
    queue.length = 0;
    queue.push({ tool: name, args });
    const marker = `TOOL ${++n}`;
    await e.call(`/api/bots/${maus.id}/messages`, "POST", { text: marker });
    const result = await e.until(() => {
      const req = m.seen.find((b) => b.messages.at(-1).role === "tool" && b.messages.some((x) => x.role === "user" && String(x.content) === marker));
      return req?.messages.at(-1);
    }, `${name} result`);
    assert.equal((await e.call("/api/cards")).data.filter((c) => c.botId === maus.id).length, 0, `${name} asked for approval`);
    return String(typeof result.content === "string" ? result.content : JSON.stringify(result.content));
  };
  const cat = (await e.call("/api/tools")).data.tools;
  for (const name of ["journeys_status", "journeys_test_keys", "journeys_today", "journey_drive", "journey_transit", "journey_late_message", "journey_on_my_way"]) {
    assert.equal(cat.find((x) => x.name === name)?.risky, false, `${name} needs no approval`);
  }
  assert.equal((await e.call("/api/composio/key", "POST", { key: "ak_test" })).status, 200);
  await e.call("/api/places", "POST", { name: "Home", address: "1 Home St, Sampletown", home: true, district: "Metropolitan" });
  await e.call("/api/places", "POST", { name: "Sample Medical Centre", address: "10 Example St, Sydney", bufferMinutes: 15 });

  // Status with no keys, then with keys: present, never the key text, usage counts.
  const none = JSON.parse(await tool("journeys_status"));
  assert.deepEqual(none.map((p) => p.hasKey), [false, false]);
  const noKeyTest = await tool("journeys_test_keys");
  assert.match(noKeyTest, /No key added yet/);
  assert.equal(tomtom.calls.length, 0);
  await e.call("/api/journeys/settings", "PUT", { keys: { tomtom: "TT-sample-key-123", tfnsw: "NSW-sample-key-456" } });
  const status = JSON.parse(await tool("journeys_status"));
  assert.deepEqual(status.map((p) => [p.provider, p.hasKey, p.switchedOn, p.checksUsedThisMonth, p.monthlyCap]), [["tomtom", true, true, 0, 1500], ["tfnsw", true, true, 0, 3000]]);
  assert.doesNotMatch(JSON.stringify(status), /TT-sample|NSW-sample/);

  // Testing keys: OK for both, says it used a check each.
  const ok = JSON.parse(await tool("journeys_test_keys"));
  assert.deepEqual(ok.results.map((r) => [r.result, r.checksUsed]), [["OK", 1], ["OK", 1]]);
  assert.match(ok.note, /one check/);
  assert.equal(JSON.parse(await tool("journeys_status"))[0].checksUsedThisMonth, 1);
  const one = JSON.parse(await tool("journeys_test_keys", { provider: "tfnsw" }));
  assert.equal(one.results.length, 1);

  // Today: the journey, not yet checked.
  const today = JSON.parse(await tool("journeys_today"));
  assert.equal(today.length, 1);
  assert.deepEqual([today[0].title, today[0].place, today[0].onMyWay, today[0].leaveBy], ["City appointment", "Sample Medical Centre", false, null]);
  const key = today[0].key;

  // Drive and transit give the same numbers as the API routes; a recent result is reused (no checks).
  const drv = JSON.parse(await tool("journey_drive", { key }));
  const api = (await e.call(`/api/journeys/drive?key=${encodeURIComponent(key)}`)).data;
  assert.match(drv.note, /used 4 checks/);
  assert.deepEqual(drv.options.map((o) => [o.minutesWithTraffic, o.trafficDelayMinutes, o.leaveBy, o.lateMinutesIfLeavingNow]), api.options.map((o) => [o.minutes, o.delayMinutes, o.leaveBy, o.lateMinutes]));
  assert.equal(drv.options[0].tolls, "with tolls");
  assert.equal(drv.options[1].tolls, "avoiding tolls");
  assert.equal(drv.googleMapsLink, api.mapsUrl);
  assert.equal(drv.startingFrom, "Home (saved)");
  const routeCalls = tomtom.calls.filter((c) => c.path.startsWith("/routing/")).length;
  const again = JSON.parse(await tool("journey_drive", {}));
  assert.match(again.note, /used no checks/);
  assert.equal(tomtom.calls.filter((c) => c.path.startsWith("/routing/")).length, routeCalls, "next journey used the 5-minute cache");
  assert.ok(JSON.parse(await tool("journeys_today"))[0].leaveBy, "latest leave-by shown once checked");
  const trn = JSON.parse(await tool("journey_transit", { key }));
  const trApi = (await e.call(`/api/journeys/transit?key=${encodeURIComponent(key)}`)).data;
  assert.match(trn.note, /used 1 check /);
  assert.deepEqual(trn.suggestedTrip, trApi.options[0]);
  assert.equal(trn.suggestedTrip.delayMinutes, 4);
  assert.deepEqual(trn.suggestedTrip.alerts, ["Trackwork near Central"]);
  assert.equal(trn.live, true);

  // Late message: text only, nothing sent.
  const alertsBefore = (await e.call("/api/alerts")).data.length;
  const late = JSON.parse(await tool("journey_late_message", { key }));
  assert.equal(late.sent, false);
  assert.match(late.message, /about \d+ minutes late for City appointment/);
  assert.equal((await e.call("/api/alerts")).data.length, alertsBefore);

  // A rejected TomTom key: the plain reason, and the key never shows in a tool result or the chat.
  tomtomKey = "something-else";
  const bad = JSON.parse(await tool("journeys_test_keys"));
  assert.match(bad.results[0].result, /Failed: The TomTom key was refused/);
  assert.equal(bad.results[1].result, "OK");
  const chat = JSON.stringify((await e.call(`/api/bots/${maus.id}/messages`)).data) + JSON.stringify(m.seen);
  assert.doesNotMatch(chat, /TT-sample|NSW-sample/);

  // Monthly cap: the limit message and no request.
  await e.call("/api/journeys/settings", "PUT", { caps: { tomtom: 10, tfnsw: 10 } });
  tomtomKey = "TT-sample-key-123";
  let capped = "";
  for (let i = 0; i < 6 && !/limit/.test(capped); i++) capped = await tool("journey_drive", { key, refresh: true });
  assert.match(capped, /limit \(10 checks\) is used up/);
  const calls = tomtom.calls.length;
  assert.match(await tool("journey_drive", { key, refresh: true }), /limit \(10 checks\) is used up/);
  assert.equal(tomtom.calls.length, calls, "no request when capped");
  const cappedTest = JSON.parse(await tool("journeys_test_keys", { provider: "tomtom" }));
  assert.match(cappedTest.results[0].result, /limit \(10 checks\) is used up/);
  assert.equal(tomtom.calls.length, calls);

  // On my way: DanDroid's own state, no approval.
  assert.match(await tool("journey_on_my_way", { key }), /on the way/);
  assert.equal(JSON.parse(await tool("journeys_today"))[0].onMyWay, true);
});

test("bots are told to use the journey tools, not a web search, for travel questions", async () => {
  const tools = fs.readFileSync(new URL("../src/tools/index.ts", import.meta.url), "utf8");
  const agent = fs.readFileSync(new URL("../src/agent.ts", import.meta.url), "utf8");
  assert.match(tools, /Use this, not a web search, for driving questions/);
  assert.match(tools, /Use this, not a web search, for public transport questions/);
  assert.match(agent, /travel questions about the person's plans[^"]*use the journey tools first/);
});
