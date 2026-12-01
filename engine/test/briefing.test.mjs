// Morning Brief end to end with stand-in Google services: Staff Update choice,
// sport sheet (duplicate / missing week), failed calendar, holidays, publish,
// approve/dismiss proposed events.
import { test } from "node:test";
import assert from "node:assert/strict";
import { fakeModel, startEngine, useModel } from "./_engine.mjs";
import { fakeComposio } from "./_composio.mjs";

function world() {
  const created = [];
  return {
    created,
    tabs: ["Instructions", "Week 6", "Week 7 ", "Copy of Week 7"],
    accounts: [
      { id: "ca_cal", alias: "personal", toolkit: "googlecalendar" },
      { id: "ca_drive", alias: "personal", toolkit: "googledrive" },
      { id: "ca_sheets", alias: "personal", toolkit: "googlesheets" },
    ],
    tools: {
      GOOGLEDRIVE_FIND_FILE: ["q", "pageSize", "orderBy"],
      GOOGLESHEETS_GET_SPREADSHEET_INFO: ["spreadsheet_id"],
      GOOGLESHEETS_BATCH_GET: ["spreadsheet_id", "ranges"],
      GOOGLECALENDAR_LIST_CALENDARS: [],
      GOOGLECALENDAR_EVENTS_LIST: ["calendarId", "timeMin", "timeMax", "singleEvents", "orderBy", "q"],
      GOOGLECALENDAR_CREATE_EVENT: ["calendar_id", "summary", "start_datetime", "event_duration_hour", "event_duration_minutes"],
    },
    handlers: {
      GOOGLEDRIVE_FIND_FILE(a) {
        if (a.q.includes("fullText")) return { files: [{ id: "minutes", name: "Meeting minutes", mimeType: "application/vnd.google-apps.document", modifiedTime: "2026-11-25T01:00:00Z" }] };
        return { files: [
          { id: "su7", name: "Staff Update T4W7 2026", mimeType: "application/vnd.google-apps.document", modifiedTime: "2026-11-23T21:00:00Z", webViewLink: "https://docs.google.com/document/d/su7" },
          { id: "su6", name: "Staff Update T4W6 2026", mimeType: "application/vnd.google-apps.document", modifiedTime: "2026-11-16T21:00:00Z" },
          { id: "copy", name: "Copy of Staff Update T4W7 2026", mimeType: "application/vnd.google-apps.document", modifiedTime: "2026-11-24T21:00:00Z" },
        ] };
      },
      GOOGLESHEETS_GET_SPREADSHEET_INFO() {
        return { sheets: this.tabs.map((t) => ({ properties: { title: t } })) };
      },
      GOOGLESHEETS_BATCH_GET(a) {
        assert.equal(a.ranges[0], "'Week 7 '!A1:Z300", "reads the original week 7 tab, quoted");
        return { valueRanges: [{ values: [["Staff", "Mon", "Thursday"], ["D. Geoghegan", "", "Soccer - Oval"], ["A. Other", "", "Chess"]] }] };
      },
      GOOGLECALENDAR_LIST_CALENDARS() {
        return { items: [{ id: "me", summary: "Personal", accessRole: "owner", primary: true }, { id: "broken", summary: "Broken", accessRole: "reader" }] };
      },
      GOOGLECALENDAR_EVENTS_LIST(a) {
        if (a.calendarId === "broken") throw new Error("403 forbidden");
        return { items: [...created.filter((e) => a.q && e.summary === a.q), ...(a.q ? [] : [
          { summary: "Staff meeting", start: { dateTime: "2026-11-26T15:30:00+11:00" }, htmlLink: "https://cal/1" },
          { summary: "Dentist", start: { date: "2026-11-27" }, htmlLink: "https://cal/2" },
          { summary: "Cancelled", start: { date: "2026-11-28" }, status: "cancelled" },
        ])] };
      },
      GOOGLECALENDAR_CREATE_EVENT(a) {
        const ev = { id: `e${created.length + 1}`, summary: a.summary, start: { dateTime: new Date(a.start_datetime).toISOString() } };
        created.push(ev);
        return { id: ev.id };
      },
    },
  };
}

test("Morning Brief: facts, warnings, publish, approve proposals", async () => {
  const w = world();
  for (const k of Object.keys(w.handlers)) w.handlers[k] = w.handlers[k].bind(w);
  const c = await fakeComposio(w);
  const e = await startEngine({ env: { MAUSDROID_COMPOSIO_API: c.url, TZ: "Australia/Sydney" } });
  try {
    await e.call("/api/composio/key", "POST", { key: "ak_test" });
    await e.call("/api/brief/settings", "PUT", {
      prefs: { sportSheet: "https://docs.google.com/spreadsheets/d/1AbCdEfGhIjKlMnOpQrStUvWxYz0123456789/edit", identifiers: ["Geoghegan"], confirmed: ["sportSheet", "identifiers"] },
      terms: { terms: [{ name: "Term 4", start: "2026-10-12", end: "2026-12-16", confirmed: true }], days: [{ name: "Staff development day", start: "2026-11-27", end: "2026-11-27", kind: "pupil-free", confirmed: true }] },
    });
    const p = (await e.call("/api/brief/prepare", "POST", { date: "2026-11-26" })).data;
    assert.equal(p.day.schoolDay, true);
    assert.equal(p.day.week, 7);
    assert.equal(p.staffUpdate.name, "Staff Update T4W7 2026", "this week's, not last week's or a copy");
    assert.equal(p.staffUpdate.link, "https://docs.google.com/document/d/su7", "source link kept");
    assert.equal(p.sport.sheet, "Week 7");
    assert.deepEqual(p.sport.rows, [["D. Geoghegan", "Soccer - Oval"]]);
    assert.ok(p.warnings.some((x) => /Duplicate week 7 tabs/.test(x)));
    assert.ok(p.warnings.some((x) => /Broken/.test(x)), "failed calendar reported");
    assert.deepEqual(p.schedule.map((x) => x.title), ["Staff meeting"]);
    assert.deepEqual(p.upcomingCalendar.map((x) => x.title), ["Staff meeting", "Dentist"]);
    assert.equal(p.upcomingCalendar[1].link, "https://cal/2");
    assert.ok(p.prefs.assumed.includes("holidays") && !p.prefs.assumed.includes("identifiers"), "assumed vs confirmed");

    // Holiday detection.
    const hol = (await e.call("/api/brief/prepare", "POST", { date: "2026-11-27" })).data;
    assert.equal(hol.day.schoolDay, false);
    assert.match(hol.day.reason, /pupil free/);

    // Missing week: next week's tab isn't there → warning, no rows, never week 7's.
    w.tabs = ["Week 6", "Week 7"];
    const missing = (await e.call("/api/brief/prepare", "POST", { date: "2026-12-03" })).data;
    assert.equal(missing.sport.sheet, null);
    assert.deepEqual(missing.sport.rows, []);
    assert.ok(missing.warnings.some((x) => /Week 8 sport sheet isn't published yet/.test(x)));

    // Publish (as the Morning Brief bot does) and approve/dismiss proposals.
    let step = 0;
    const m = await fakeModel(() => {
      step++;
      if (step === 1)
        return {
          tool: "morning_brief_publish",
          args: {
            date: "2026-11-26",
            summary: "Thursday, week 7. Staff meeting 3:30. Your sport: Soccer - Oval.",
            staff_update_summary: "Reports due Friday.",
            staff_deadlines: [
              { title: "Reports due", date: "2026-11-27", excerpt: "Reports are due Friday." },
              { title: "Invalid date", date: "2026-11-31", excerpt: "A bad date." },
              { title: "Old deadline", date: "2026-11-25", excerpt: "Past due." },
            ],
            proposed_events: [
              { summary: "Reports due", start: "2026-11-28T09:00", duration_minutes: 30 },
              { summary: "Optional PD", start: "2026-12-01T15:30" },
            ],
          },
        };
      return { text: "Brief published." };
    });
    await useModel(e, m.url);
    await e.call("/api/calendars");
    await e.call("/api/calendars/destination", "PUT", { accountId: "ca_cal", calendarId: "me" });
    const bot = (await e.call("/api/state")).data.bots[0];
    await e.call(`/api/bots/${bot.id}/messages`, "POST", { text: "brief please" });
    const list = await e.until(async () => {
      const l = (await e.call("/api/briefings")).data;
      return l.length ? l : null;
    }, "briefing published");
    const br = (await e.call(`/api/briefings/${list[0].id}`)).data;
    assert.equal(br.staffUpdate.summary, "Reports due Friday.");
    assert.deepEqual(br.attention.deadlines, [{
      title: "Reports due", detail: "Reports are due Friday.", at: "2026-11-27", link: "https://docs.google.com/document/d/su7",
    }]);
    assert.deepEqual(br.attention.calendar.map((x) => x.title), ["Staff meeting", "Dentist"]);
    assert.equal(br.sport.sheet, "Week 7");
    assert.equal(br.proposedEvents.length, 2);
    assert.ok(br.proposedEvents.every((x) => x.status === "proposed"), "nothing added without approval");
    assert.equal(w.created.length, 0);
    const alert = (await e.call("/api/alerts")).data.find((a) => a.type === "briefing");
    assert.equal(alert.link, `briefing:${br.id}`, "notification opens the full briefing");
    const ok = (await e.call(`/api/briefings/${br.id}/events/${br.proposedEvents[0].id}`, "POST", { approve: true })).data;
    assert.equal(ok.status, "added");
    assert.equal(w.created.length, 1);
    const no = (await e.call(`/api/briefings/${br.id}/events/${br.proposedEvents[1].id}`, "POST", { approve: false })).data;
    assert.equal(no.status, "dismissed");
    assert.equal(w.created.length, 1);
    m.close();
  } finally {
    await e.stop();
    c.close();
  }
});

test("Today's Morning Brief quietly shows outstanding replies and scheduled routines", async () => {
  const model = await fakeModel((body) => body.messages.at(-1)?.role === "user"
    ? { tool: "morning_brief_publish", args: { summary: "Your day at a glance." } }
    : { text: "Brief published." });
  const e = await startEngine({ env: { TZ: "UTC" } });
  try {
    await useModel(e, model.url);
    const state = (await e.call("/api/state")).data;
    const bot = state.bots[0];
    const now = Date.now();
    const at = new Date(now + 20 * 3_600_000).toISOString();
    const makeRoutine = async (title) => (await e.call("/api/routines", "POST", { botId: bot.id, title, prompt: "Make a checklist.", schedule: { kind: "once", at } })).data;
    await makeRoutine("Work routine");
    await makeRoutine("Kids care routine");
    const paused = await makeRoutine("Paused routine");
    await e.call(`/api/routines/${paused.id}/pause`, "POST");
    const message = (title, text, postedAt) => ({ key: title, pkg: "com.facebook.orca", app: "Messenger", title, text, postedAt });
    await e.call("/api/notifications/incoming", "POST", { items: [
      message("Waiting", "Can you bring the folder?", now - 25 * 3_600_000),
      message("Urgent", "Please reply by noon.", now - 1000),
      message("Recent", "Could you bring the keys?", now - 2000),
      message("Quiet", "Thanks!", now - 24 * 3_600_000),
    ] });
    await e.until(async () => (await e.call("/api/replies?status=all")).data.items.length === 4, "messages saved");
    await e.call(`/api/bots/${bot.id}/messages`, "POST", { text: "Publish a brief." });
    const id = await e.until(async () => (await e.call("/api/briefings")).data[0]?.id, "brief published");
    const read = async () => (await e.call(`/api/briefings/${id}`)).data.attention;
    const a = await read();
    assert.deepEqual(a.replies.map((item) => item.title), ["Urgent", "Waiting"]);
    assert.deepEqual(a.routines.map((item) => item.title), ["Work routine", "Kids care routine"]);
    await e.call(`/api/replies/${a.replies[0].replyId}/mark`, "POST", { status: "handled" });
    assert.deepEqual((await read()).replies.map((item) => item.title), ["Waiting"]);
    assert.equal((await e.call("/api/alerts")).data.filter((alert) => alert.type === "briefing").length, 1);
  } finally {
    await e.stop();
    model.close();
  }
});
