// "Find the nearest florist ahead of me": direction of travel from two fixes, sides of the road,
// "up here" limits, not moving, navigation hand-off, privacy, permission and cap messages.
// Fake phone bridge + fake TomTom; the 8-second gap between fixes is shortened for the tests.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { at, fakeBridge, fakeModel, fakeTomtom, fix, toolRunner } from "./_ahead.mjs";
import { startEngine, useModel } from "./_engine.mjs";

const P0 = { lat: -33.9123, lon: 151.2345 };
const shop = (name, p, extra = {}) => ({ name, lat: p.lat, lon: p.lon, ...extra });

function allFiles(dir) {
  const out = [];
  for (const n of fs.readdirSync(dir, { withFileTypes: true })) {
    const f = path.join(dir, n.name);
    if (n.isDirectory()) out.push(...allFiles(f));
    else if (fs.statSync(f).size < 5_000_000) out.push(f);
  }
  return out;
}

test("place_ahead: direction, sides, limits, navigation, privacy, errors", { timeout: 120_000 }, async (t) => {
  const br = await fakeBridge();
  const tt = await fakeTomtom({ results: [] });
  const queue = [];
  const m = await fakeModel((body) => {
    const last = body.messages.at(-1);
    if (last.role === "user" && /^TOOL /.test(String(last.content))) return queue.shift() ?? { text: "Done." };
    return { text: "Done." };
  });
  const e = await startEngine({ env: { MAUSDROID_BRIDGE_URL: br.url, MAUSDROID_BRIDGE_TOKEN: "x", MAUSDROID_TOMTOM_API: tt.url, MAUSDROID_AHEAD_GAP_MS: "20" } });
  t.after(async () => {
    await e.stop();
    br.close();
    tt.close();
    m.close();
    fs.rmSync(e.dir, { recursive: true, force: true });
  });
  await useModel(e, m.url);
  const maus = (await e.call("/api/state")).data.bots.find((b) => b.name === "Main");
  const run = await toolRunner(e, maus, m, queue);
  /** Two fixes: from P0 moving `metres` on `bearing` over `secs` seconds. Returns the second (current) position. */
  let arm = () => {};
  const drive = (metres, secs = 8, bearing = 0, accuracy = 10) => {
    const p1 = at(P0, metres, bearing);
    arm = () => (br.st.fixes = [fix(P0, 0, accuracy), fix(p1, secs, accuracy)]);
    arm();
    return p1;
  };
  const ask = async (args) => {
    arm(); // every request takes its own two fixes
    tt.calls.length = 0;
    return JSON.parse(await run("place_ahead", args));
  };

  const cat = (await e.call("/api/tools")).data.tools;
  for (const name of ["place_ahead", "place_navigate"]) assert.equal(cat.find((x) => x.name === name)?.risky, false, `${name} needs no approval card`);

  // The system prompt tells the bot to use place_ahead for "nearest" questions.
  await e.call(`/api/bots/${maus.id}/messages`, "POST", { text: "hello" });
  await e.until(() => m.seen[0], "first model request");
  assert.match(JSON.stringify(m.seen[0]), /nearest\/closest X.*place_ahead/);

  // Nothing opens without a prior place_ahead result.
  assert.match(await run("place_navigate", { index: 1, person_asked_for_directions: true }), /place_ahead first/);
  assert.deepEqual(br.st.opened, []);

  // No TomTom key yet: plain message, no location taken.
  drive(100);
  const fixesBefore = br.st.fixCount;
  assert.match(await run("place_ahead", { query: "florist" }), /Add your TomTom key/);
  assert.equal(br.st.fixCount, fixesBefore, "no location fix without a key");
  await e.call("/api/journeys/settings", "PUT", { keys: { tomtom: "TT-sample-key-123" } });

  // Moving north (100 m in 8 s = 45 km/h): the florist 1 km north beats the one 500 m south.
  let p1 = drive(100);
  tt.state.results = [shop("South Blooms", at(p1, 500, 180)), shop("North Petals", at(p1, 1000, 0), { address: "5 Church St, Sampletown NSW" })];
  let r = await ask({ query: "florist" });
  assert.equal(r.results[0].name, "North Petals");
  assert.match(r.say, /ahead/);
  assert.match(r.say, /North Petals on Church St/);
  assert.equal(r.heading, "north");
  assert.equal(r.moving, true);
  assert.equal(r.results.length, 1, "the one behind is dropped");
  assert.equal(tt.calls.length, 1, "one TomTom call");
  assert.equal(tt.calls[0].query.radius, "3000", "45 km/h: 3 km radius");
  assert.equal(tt.calls[0].query.countrySet, "AU");
  assert.equal(br.st.fixCount - fixesBefore, 2, "exactly two fixes per request");

  // Faster than 50 km/h: the bigger search radius.
  drive(150);
  await ask({ query: "florist" });
  assert.equal(tt.calls[0].query.radius, "8000");

  // Left and right of the road (400 m away at bearing 300 / 60, heading north).
  p1 = drive(100);
  const L = shop("Left Florist", at(p1, 400, 300)), R = shop("Right Florist", at(p1, 400, 60));
  tt.state.results = [L, R];
  r = await ask({ query: "florist" });
  const sides = Object.fromEntries(r.results.map((x) => [x.name, x.side]));
  assert.deepEqual(sides, { "Left Florist": "left", "Right Florist": "right" });
  assert.match(r.say, /on your left/);
  r = await ask({ query: "florist", side: "left" });
  assert.deepEqual(r.results.map((x) => x.name), ["Left Florist"]);
  assert.match(r.say, /on your left/);
  tt.state.results = [R];
  r = await ask({ query: "florist", side: "left" });
  assert.match(r.say, /None on the left/);
  assert.match(r.say, /on the right/);
  assert.match(r.say, /Right Florist/);

  // Left is preferred when it's within 300 m of the closest right-side one (we drive on the left).
  tt.state.results = [shop("Right Near", at(p1, 400, 40)), shop("Left Slightly Further", at(p1, 600, 330))];
  r = await ask({ query: "florist" });
  assert.equal(r.results[0].name, "Left Slightly Further");
  assert.match(r.say, /no need to cross traffic/);

  // "Up here": at 60 km/h a left-side place 3 km ahead is out (limit 1500 m).
  p1 = drive(133.4, 8);
  tt.state.results = [shop("Far Left", at(p1, 3000, 340))];
  r = await ask({ query: "florist", side: "left" });
  assert.equal(r.results.length, 0);
  assert.match(r.say, /None on the left in the next 1\.5 km/);
  tt.state.results = [shop("Far Left", at(p1, 1200, 340))];
  assert.equal((await ask({ query: "florist", side: "left" })).results.length, 1, "1.2 km is inside 1.5 km");
  // ...and within_m overrides it.
  tt.state.results = [shop("Far Left", at(p1, 3000, 340))];
  assert.equal((await ask({ query: "florist", side: "left", within_m: 4000 })).results.length, 1);
  // At walking speed (50 m in 40 s = 4.5 km/h) the limit is 500 m.
  p1 = drive(50, 40);
  tt.state.results = [shop("Walk Left", at(p1, 700, 340))];
  r = await ask({ query: "florist", side: "left" });
  assert.equal(r.results.length, 0);
  assert.match(r.say, /next 500 m/);
  tt.state.results = [shop("Walk Left", at(p1, 400, 340))];
  assert.equal((await ask({ query: "florist", side: "left" })).results.length, 1);

  // Nothing ahead: says so and offers the nearest behind.
  p1 = drive(100);
  tt.state.results = [shop("Behind Blooms", at(p1, 800, 180))];
  r = await ask({ query: "florist" });
  assert.match(r.say, /No florist ahead.*behind you/);
  assert.equal(r.results[0].where, "behind you");

  // Not moving (fixes 5 m apart): no left/right claimed, nearest by distance, "nearby".
  p1 = drive(5);
  tt.state.results = [shop("Far One", at(p1, 900, 0)), shop("Near One", at(p1, 300, 270)), shop("Behind", at(p1, 600, 180))];
  r = await ask({ query: "florist", side: "left" });
  assert.equal(r.moving, false);
  assert.equal(r.heading, null);
  assert.equal(r.results[0].name, "Near One");
  assert.equal(r.results[0].where, "nearby");
  assert.ok(r.results.every((x) => x.side === undefined), "no side claimed");
  assert.doesNotMatch(r.say, /on your (left|right)/);
  assert.equal(tt.calls[0].query.radius, "3000");
  // Moving but inaccurate fixes: also not trusted.
  drive(200, 8, 0, 120);
  assert.equal((await ask({ query: "florist" })).moving, false);

  // Opening hours: "open until 5" when TomTom lists them; open=true drops closed ones.
  p1 = drive(100);
  const now = new Date();
  const range = (h1, h2) => ({ timeRanges: [{ startTime: { date: `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`, hour: h1, minute: 0 }, endTime: { date: `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`, hour: h2, minute: 0 } }] });
  const nowH = now.getHours();
  const closedRange = nowH >= 2 ? range(0, 1) : range(22, 23);
  tt.state.results = [shop("Shut Shop", at(p1, 500, 0), { openingHours: closedRange }), shop("Open Shop", at(p1, 900, 0), { openingHours: nowH >= 22 ? { timeRanges: [{ startTime: { date: range(0, 0).timeRanges[0].startTime.date, hour: 0, minute: 0 }, endTime: { date: range(0, 0).timeRanges[0].startTime.date, hour: 23, minute: 59 } }] } : range(0, 23) })];
  r = await ask({ query: "florist" });
  assert.equal(r.results[0].openNow, false);
  r = await ask({ query: "florist", open: true });
  assert.equal(r.results[0].name, "Open Shop");
  assert.match(r.say, /open until/);

  // place_navigate: only when the person asked; the link goes to the bridge only.
  tt.state.results = [shop("Nav Petals", at(p1, 700, 0))];
  r = await ask({ query: "florist" });
  const navLat = at(p1, 700, 0).lat.toFixed(6);
  assert.doesNotMatch(JSON.stringify(r), /-33\.\d{3}|151\.\d{3}/, "no coordinates in the chat text");
  br.st.opened.length = 0;
  assert.match(await run("place_navigate", { index: 1 }), /Want directions/);
  assert.match(await run("place_navigate", { index: 1, person_asked_for_directions: false }), /Want directions/);
  assert.deepEqual(br.st.opened, [], "not opened without being asked");
  const said = await run("place_navigate", { index: 1, person_asked_for_directions: true });
  assert.match(said, /Navigation to Nav Petals is open/);
  assert.doesNotMatch(said, /-33\.\d{3}|151\.\d{3}/);
  assert.equal(br.st.opened.length, 1);
  assert.match(br.st.opened[0], new RegExp(`^google\\.navigation:q=${navLat},[0-9.]+&mode=d$`));
  // Falls back to a geo: link when no navigation app answers.
  br.st.failNav = true;
  await run("place_navigate", { name: "nav petals", person_asked_for_directions: true });
  assert.match(br.st.opened.at(-1), /^geo:-33\.\d+,151\.\d+\?q=-33\.\d+,151\.\d+\(Nav%20Petals\)$/);
  br.st.failNav = false;

  // Privacy: no coordinates in chat messages, the location log or any saved file.
  const msgs = JSON.stringify((await e.call(`/api/bots/${maus.id}/messages`)).data);
  assert.doesNotMatch(msgs, /-33\.9\d{3}|151\.2\d{3}/, "no coordinates in the chat");
  assert.doesNotMatch(JSON.stringify((await e.call("/api/location")).data), /-33\.9\d{3}|151\.2\d{3}/, "no coordinates in the location log");
  for (const f of allFiles(e.dir)) assert.doesNotMatch(fs.readFileSync(f, "latin1"), /-33\.91\d{2}|151\.23\d{2}|-33\.8\d{3}/, `no coordinates saved in ${path.basename(f)}`);

  // Location permission missing: the plain message, no TomTom call, one fix only.
  br.st.fixes = [{ permission: "denied", error: "permission_denied" }];
  tt.calls.length = 0;
  const fx = br.st.fixCount;
  const denied = await run("place_ahead", { query: "florist" });
  assert.match(denied, /said no to location/);
  assert.equal(tt.calls.length, 0);
  assert.equal(br.st.fixCount - fx, 1, "no repeated asks");

  // Cap reached: the limit message, no TomTom call.
  drive(100);
  const used = (await e.call("/api/journeys/settings", "PUT", {})).data.providers.find((p) => p.provider === "tomtom").used;
  await e.call("/api/journeys/settings", "PUT", { caps: { tomtom: Math.max(10, used) } });
  for (let i = used; i < 10; i++) await run("journeys_test_keys", { provider: "tomtom" });
  tt.calls.length = 0;
  const fy = br.st.fixCount;
  assert.match(await run("place_ahead", { query: "florist" }), /limit \(\d+ checks\) is used up/);
  assert.equal(tt.calls.length, 0);
  assert.equal(br.st.fixCount, fy, "no location taken when the limit is reached");
});
