// Compass classes added to Dan's own calendar. Mocked calendars only: the real Compass feed is never touched.
import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { fakeComposio } from "./_composio.mjs";
import { startEngine } from "./_engine.mjs";

const MARK = "Added by DanDroid from Compass.";
/** A local time `days` from today at hh:mm. */
const at = (days, hh, mm = 0) => {
  const d = new Date();
  d.setDate(d.getDate() + days);
  d.setHours(hh, mm, 0, 0);
  return d;
};
const ev = (id, summary, start, end, extra = {}) => ({ id, summary, start: { dateTime: start.toISOString() }, end: { dateTime: end.toISOString() }, ...extra });

async function setup(t, { calendars, store = {} } = {}) {
  const writes = [];
  let seq = 0;
  const cals = calendars ?? [
    { id: "compass-feed", summary: "Compass Timetable", accessRole: "reader" },
    { id: "dan", summary: "Dan (work)", accessRole: "owner", primary: true },
  ];
  store["compass-feed"] ??= [];
  store.dan ??= [];
  const inRange = (e, args) => new Date(e.start.dateTime) < new Date(args.timeMax) && new Date(e.end.dateTime) > new Date(args.timeMin);
  const composio = await fakeComposio({
    accounts: [{ id: "acct", toolkit: "googlecalendar" }],
    tools: {
      GOOGLECALENDAR_LIST_CALENDARS: [],
      GOOGLECALENDAR_EVENTS_LIST: ["calendarId", "timeMin", "timeMax", "q", "singleEvents"],
      GOOGLECALENDAR_CREATE_EVENT: ["calendar_id", "summary", "start_datetime", "event_duration_hour", "event_duration_minutes", "description", "location"],
      GOOGLECALENDAR_UPDATE_EVENT: ["calendar_id", "event_id", "summary", "start_datetime", "event_duration_hour", "event_duration_minutes", "description", "location"],
      GOOGLECALENDAR_DELETE_EVENT: ["calendar_id", "event_id"],
    },
    handlers: {
      GOOGLECALENDAR_LIST_CALENDARS: () => ({ items: cals }),
      GOOGLECALENDAR_EVENTS_LIST: (a) =>
        ({ items: (store[a.calendarId] ?? []).filter((e) => inRange(e, a) && (!a.q || String(e.summary).toLowerCase().includes(String(a.q).toLowerCase()))) }),
      GOOGLECALENDAR_CREATE_EVENT(a) {
        writes.push({ op: "create", cal: a.calendar_id });
        const start = new Date(a.start_datetime);
        const e = ev(`made${++seq}`, a.summary, start, new Date(start.getTime() + (a.event_duration_hour * 60 + a.event_duration_minutes) * 60_000), { description: a.description, location: a.location });
        store[a.calendar_id].push(e);
        return { id: e.id };
      },
      GOOGLECALENDAR_UPDATE_EVENT(a) {
        writes.push({ op: "update", cal: a.calendar_id, id: a.event_id });
        const e = store[a.calendar_id].find((x) => x.id === a.event_id);
        const start = new Date(a.start_datetime);
        Object.assign(e, ev(e.id, a.summary, start, new Date(start.getTime() + (a.event_duration_hour * 60 + a.event_duration_minutes) * 60_000), { description: a.description, location: a.location }));
        return { id: e.id };
      },
      GOOGLECALENDAR_DELETE_EVENT(a) {
        writes.push({ op: "delete", cal: a.calendar_id, id: a.event_id });
        store[a.calendar_id] = store[a.calendar_id].filter((x) => x.id !== a.event_id);
        return {};
      },
    },
  });
  const engine = await startEngine({ env: { MAUSDROID_COMPOSIO_API: composio.url } });
  t.after(async () => {
    await engine.stop();
    composio.close();
    fs.rmSync(engine.dir, { recursive: true, force: true });
  });
  assert.equal((await engine.call("/api/composio/key", "POST", { key: "ak_test" })).status, 200);
  const sync = async () => (await engine.call("/api/compass-sync/run", "POST", {})).data.ran;
  const notes = async () => (await engine.call("/api/alerts")).data.filter((a) => a.type === "compass-sync");
  const compassWrites = () => writes.filter((w) => w.cal === "compass-feed");
  return { engine, store, writes, sync, notes, compassWrites };
}

test("a Compass class missing from the calendar is added once, with time, title and room, marked and verified", async (t) => {
  const s = await setup(t, { store: { "compass-feed": [ev("c1", "10A Maths", at(1, 9), at(1, 10), { location: "Room 4" })] } });
  const first = await s.sync();
  assert.equal(first.status, "ok");
  assert.equal(first.added, 1);
  assert.equal(s.store.dan.length, 1);
  const [made] = s.store.dan;
  assert.equal(made.summary, "10A Maths");
  assert.equal(made.location, "Room 4");
  assert.equal(new Date(made.start.dateTime).getTime(), at(1, 9).getTime());
  assert.equal(new Date(made.end.dateTime).getTime(), at(1, 10).getTime());
  assert.ok(made.description.split("\n").includes(MARK));
  const notes = await s.notes();
  assert.equal(notes.length, 1);
  assert.match(notes[0].body, /^Added 1 class to your calendar for \w+day\.$/);
  assert.equal(notes[0].priority, "normal");
  // Again: nothing new, no second note.
  const second = await s.sync();
  assert.equal(second.added, 0);
  assert.equal(s.store.dan.length, 1);
  assert.equal(s.writes.length, 1);
  assert.equal((await s.notes()).length, 1);
  assert.equal(s.compassWrites().length, 0);
  assert.equal((await s.engine.call("/api/compass-sync")).data.lastStatus, "ok");
});

test("an existing prac is left untouched; a room difference is flagged once", async (t) => {
  const prac = ev("p1", "Prac: lemon tart (cooking)", at(2, 11), at(2, 12), { location: "Room 12", description: "Cooking lemon tart" });
  const s = await setup(t, { store: { "compass-feed": [ev("c2", "P3", at(2, 11), at(2, 12), { location: "Room 4" })], dan: [prac] } });
  const before = JSON.stringify(prac);
  const r = await s.sync();
  assert.equal(r.added, 0);
  assert.equal(r.differences, 1);
  assert.equal(JSON.stringify(s.store.dan), JSON.stringify([prac]));
  assert.equal(before, JSON.stringify(s.store.dan[0]));
  assert.deepEqual(s.writes, []);
  const notes = await s.notes();
  assert.equal(notes.length, 1);
  assert.match(notes[0].body, /P3 differs from Compass \(your entry: Room 12; Compass: Room 4\)/);
  await s.sync();
  assert.equal((await s.notes()).length, 1, "the same difference isn't announced twice");
  assert.deepEqual(s.writes, []);
});

test("a class that matches an existing entry causes no change and no note", async (t) => {
  const s = await setup(t, { store: { "compass-feed": [ev("c3", "P1", at(1, 9), at(1, 10), { location: "Room 4" })], dan: [ev("m1", "Period 1 science", at(1, 9), at(1, 10), { location: "room 4" })] } });
  const r = await s.sync();
  assert.equal(r.differences, 0);
  assert.deepEqual(s.writes, []);
  assert.equal((await s.notes()).length, 0);
});

test("when a class moves, DanDroid's copy moves; a hand-made entry at the old time is untouched and flagged", async (t) => {
  const hand = ev("h1", "Year 9 science", at(3, 10), at(3, 11), { location: "Lab 2" });
  const s = await setup(t, {
    store: { "compass-feed": [ev("a1", "10A Maths", at(1, 9), at(1, 10), { location: "Room 4" }), ev("b1", "9B Science", at(3, 10), at(3, 11), { location: "Lab 2" })], dan: [hand] },
  });
  const handBefore = JSON.stringify(hand);
  await s.sync();
  assert.equal(s.store.dan.length, 2); // the maths copy was added; science already had an entry
  assert.equal((await s.notes()).length, 1);
  // Compass moves both classes.
  s.store["compass-feed"] = [ev("a1", "10A Maths", at(1, 11), at(1, 12), { location: "Room 4" }), ev("b1", "9B Science", at(3, 14), at(3, 15), { location: "Lab 2" })];
  const r = await s.sync();
  assert.equal(r.updated, 1);
  const copy = s.store.dan.find((e) => e.id !== "h1");
  assert.equal(new Date(copy.start.dateTime).getTime(), at(1, 11).getTime());
  assert.ok(copy.description.split("\n").includes(MARK));
  assert.equal(JSON.stringify(s.store.dan.find((e) => e.id === "h1")), handBefore);
  assert.deepEqual(s.writes.filter((w) => w.id === "h1"), []);
  const notes = await s.notes();
  assert.equal(notes.length, 2);
  assert.match(notes[0].body, /9B Science moved in Compass/);
  assert.match(notes[0].body, /Updated 1 class to match Compass/);
  assert.equal(s.compassWrites().length, 0);
  // The maths class is dropped from Compass: only DanDroid's copy goes.
  s.store["compass-feed"] = [];
  const gone = await s.sync();
  assert.equal(gone.removed, 1);
  assert.deepEqual(s.store.dan.map((e) => e.id), ["h1"]);
});

test("no Compass calendar, or two candidates: nothing is written and the picker is needed", async (t) => {
  const none = await setup(t, { calendars: [{ id: "dan", summary: "Dan (work)", accessRole: "owner", primary: true }] });
  const r = await none.sync();
  assert.equal(r.status, "needs-compass");
  assert.deepEqual(none.writes, []);
  assert.equal((await none.engine.call("/api/compass-sync")).data.needsCompass, true);
  assert.equal((await none.notes()).length, 0);

  const two = await setup(t, {
    calendars: [
      { id: "compass-a", summary: "Compass", accessRole: "reader" },
      { id: "school-timetable", summary: "School", accessRole: "reader" },
      { id: "dan", summary: "Dan (work)", accessRole: "owner", primary: true },
    ],
    store: { "compass-a": [ev("x", "P1", at(1, 9), at(1, 10))], "school-timetable": [] },
  });
  assert.equal((await two.sync()).status, "needs-compass");
  assert.deepEqual(two.writes, []);
  // Choosing one lets it go ahead.
  const st = (await two.engine.call("/api/compass-sync")).data;
  assert.equal(st.needsCompass, true);
  await two.engine.call("/api/compass-sync", "PUT", { compass: { accountId: "acct", calendarId: "compass-a" } });
  const ok = await two.sync();
  assert.equal(ok.added, 1);
  assert.equal(two.compassWrites().length, 0);
  assert.equal(two.writes.filter((w) => w.cal !== "dan").length, 0);
});

test("turning the switch off stops the sync, and Compass is never written to", async (t) => {
  const s = await setup(t, { store: { "compass-feed": [ev("c9", "P2", at(1, 9), at(1, 10), { location: "Room 1" })] } });
  assert.equal((await s.engine.call("/api/compass-sync", "PUT", { enabled: false })).data.enabled, false);
  assert.equal((await s.sync()).status, "off");
  assert.deepEqual(s.writes, []);
  assert.equal(s.store.dan.length, 0);
  await s.engine.call("/api/compass-sync", "PUT", { enabled: true });
  assert.equal((await s.sync()).added, 1);
  // Even if Compass were picked as the place to add classes, it is refused.
  await s.engine.call("/api/compass-sync", "PUT", { target: { accountId: "acct", calendarId: "compass-feed" } });
  s.store["compass-feed"].push(ev("c10", "P4", at(2, 9), at(2, 10)));
  await s.sync();
  assert.equal(s.compassWrites().length, 0);
});
