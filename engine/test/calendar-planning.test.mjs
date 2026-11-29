import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { fakeComposio } from "./_composio.mjs";
import { startEngine } from "./_engine.mjs";

test("calendar planning suggests alternatives only when selected calendar checks are complete", async (t) => {
  const calendar = { accountId: "sample_account", calendarId: "personal" };
  const school = { accountId: "sample_account", calendarId: "school" };
  let schoolState = "ok";
  const event = (summary, from, to, extra = {}) => ({ summary, start: { dateTime: from }, end: { dateTime: to }, ...extra });
  const composio = await fakeComposio({
    accounts: [{ id: calendar.accountId, toolkit: "googlecalendar" }],
    tools: { GOOGLECALENDAR_LIST_CALENDARS: [], GOOGLECALENDAR_EVENTS_LIST: ["calendarId", "timeMin", "timeMax", "singleEvents", "maxResults"] },
    handlers: {
      GOOGLECALENDAR_LIST_CALENDARS() {
        return { items: [{ id: "personal", summary: "Personal" }, { id: "school", summary: "School" }] };
      },
      GOOGLECALENDAR_EVENTS_LIST(args) {
        if (args.calendarId === "school") {
          if (schoolState === "failed") throw new Error("Calendar offline");
          if (schoolState === "partial") return { response_data: { items: [], nextPageToken: "later" } };
          if (schoolState === "all-day") return { items: [{ start: { date: "2026-12-01" }, end: { date: "2026-12-02" } }] };
          return { items: [] };
        }
        return { items: [
          event("Confirmed appointment", "2026-12-01T10:45:00+11:00", "2026-12-01T11:15:00+11:00"),
          event("Cancelled", "2026-12-01T09:00:00+11:00", "2026-12-01T14:00:00+11:00", { status: "cancelled" }),
          event("Free", "2026-12-01T09:00:00+11:00", "2026-12-01T14:00:00+11:00", { transparency: "transparent" }),
          event("Declined", "2026-12-01T09:00:00+11:00", "2026-12-01T14:00:00+11:00", { attendees: [{ self: true, responseStatus: "declined" }] }),
        ] };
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
  const request = {
    preferredStart: "2026-12-01T11:00:00+11:00", windowStart: "2026-12-01T09:30:00+11:00", windowEnd: "2026-12-01T13:00:00+11:00",
    durationMinutes: 30, bufferMinutes: 15, calendars: [calendar, school, calendar],
  };
  const check = (patch = {}) => engine.call("/api/calendars/check-plan", "POST", { ...request, ...patch });
  assert.equal((await check({ preferredStart: "2026-12-01T11:00" })).status, 400);
  assert.equal((await check({ preferredStart: "2026-11-31T11:00:00+11:00" })).status, 400);
  const result = await check();
  assert.equal(result.status, 200);
  assert.equal(result.data.status, "conflict");
  assert.deepEqual(result.data.conflicts.map((item) => item.title), ["Confirmed appointment"]);
  assert.deepEqual(result.data.alternatives.map((item) => item.start), [
    "2026-12-01T00:30:00.000Z", "2026-12-01T00:45:00.000Z", "2026-11-30T23:00:00.000Z",
  ]);
  const reads = composio.calls.filter((call) => call.path.endsWith("GOOGLECALENDAR_EVENTS_LIST") && call.method === "POST");
  assert.equal(reads.length, 2, "each selected account and calendar checked once");
  assert.equal(reads[0].body.arguments.timeMin, "2026-11-30T22:15:00.000Z");
  assert.equal((await check({ preferredStart: "2026-12-01T11:30:00+11:00" })).data.status, "available");
  for (const state of ["failed", "partial", "all-day"]) {
    schoolState = state;
    const incomplete = (await check()).data;
    assert.equal(incomplete.status, "conflict");
    assert.deepEqual(incomplete.alternatives, []);
    assert.deepEqual(incomplete.unchecked, ["School"]);
    const notVerified = (await check({ preferredStart: "2026-12-01T11:30:00+11:00" })).data;
    assert.equal(notVerified.status, "unverified");
  }
  assert.ok(composio.calls.every((call) => !/CREATE_EVENT|DELETE_EVENT/.test(call.path)));
});
