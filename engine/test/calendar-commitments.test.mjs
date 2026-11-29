import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { fakeComposio } from "./_composio.mjs";
import { startEngine } from "./_engine.mjs";

test("an approved appointment survives offline, keeps its venue, and verifies a lost write response without a duplicate", async (t) => {
  let online = true;
  let writes = 0;
  const events = [];
  const composio = await fakeComposio({
    accounts: [{ id: "sample_account", toolkit: "googlecalendar" }],
    tools: {
      GOOGLECALENDAR_LIST_CALENDARS: [],
      GOOGLECALENDAR_EVENTS_LIST: ["calendarId", "timeMin", "timeMax", "q"],
      GOOGLECALENDAR_CREATE_EVENT: ["calendar_id", "summary", "start_datetime", "event_duration_hour", "event_duration_minutes", "description", "location"],
    },
    handlers: {
      GOOGLECALENDAR_LIST_CALENDARS: () => ({ items: [{ id: "personal", summary: "Personal", accessRole: "owner" }] }),
      GOOGLECALENDAR_EVENTS_LIST(args) {
        if (!online) throw new Error("Unavailable");
        return { items: events.filter((item) => item.description.includes(args.q)) };
      },
      GOOGLECALENDAR_CREATE_EVENT(args) {
        writes++;
        events.push({ id: "linked_event", summary: args.summary, description: args.description,
          location: args.location, start: { dateTime: args.start_datetime },
          end: { dateTime: new Date(Date.parse(args.start_datetime) + (args.event_duration_hour * 60 + args.event_duration_minutes) * 60_000).toISOString() },
          htmlLink: "https://calendar.google.com/event?eid=sample" });
        throw new Error("Response lost after write");
      },
    },
  });
  const env = { MAUSDROID_COMPOSIO_API: composio.url };
  let engine = await startEngine({ env });
  const dir = engine.dir;
  t.after(async () => {
    if (engine) await engine.stop();
    composio.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const appointments = async () => (await engine.call("/api/calendars/commitments")).data.appointments;
  const appointment = { id: "a".repeat(32), summary: "Planning catch-up", start: "2090-01-15T02:00:00.000Z", durationMinutes: 30, location: "Example Library" };
  const review = (body = appointment) => engine.call("/api/calendars/commitments/review", "POST", body);
  assert.equal((await review()).status, 400);
  assert.equal((await engine.call("/api/composio/key", "POST", { key: "ak_test" })).status, 200);
  await engine.call("/api/calendars");
  assert.equal((await engine.call("/api/calendars/destination", "PUT", { accountId: "sample_account", calendarId: "personal" })).status, 200);

  assert.equal((await review({ ...appointment, accountId: "sample_account", calendarId: "old" })).status, 400);
  assert.deepEqual((await engine.call("/api/cards")).data, []);

  const first = (await review()).data.cardId;
  assert.ok(first);
  assert.equal((await review()).data.cardId, first);
  await engine.call("/api/cards/" + first, "POST", { allow: false });
  assert.deepEqual(await appointments(), []);
  assert.equal(writes, 0);

  const second = (await review()).data.cardId;
  const card = (await engine.call("/api/cards")).data.find((item) => item.id === second);
  assert.match(card.detail, /Example Library/);
  assert.equal(card.tool, undefined);
  online = false;
  assert.equal((await engine.call("/api/cards/" + second, "POST", { allow: true })).data.ok, true);
  assert.equal((await appointments())[0].status, "pending");
  assert.equal(writes, 0);
  await engine.stop();
  engine = null;

  online = true;
  engine = await startEngine({ dir, env });
  await engine.until(async () => (await appointments())[0]?.status === "synced", "synced appointment");
  const [saved] = await appointments();
  assert.equal(saved.event.location, "Example Library");
  assert.equal(events[0].location, "Example Library");
  assert.equal(saved.eventId, "linked_event");
  assert.equal(saved.link, "https://calendar.google.com/event?eid=sample");
  assert.equal((await review()).data.saved, true);
  assert.equal(writes, 1);
});
