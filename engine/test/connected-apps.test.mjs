// Connected apps: one list with what each app was used for this week (counts only) and Disconnect, by tap or by asking.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { fakeComposio } from "./_composio.mjs";
import { fakeModel, startEngine, useModel, wait } from "./_engine.mjs";

async function world(model = () => ({ text: "ok" })) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "md-apps-"));
  const calls = [];
  const c = await fakeComposio({
    accounts: [{ id: "g1", alias: "Home", toolkit: "gmail" }, { id: "g2", alias: "Work", toolkit: "gmail", status: "EXPIRED" }, { id: "k1", alias: "Home", toolkit: "googlecalendar" }, { id: "m1", toolkit: "google_maps" }],
    tools: { GMAIL_FETCH_EMAILS: ["query"], GOOGLECALENDAR_EVENTS_LIST: ["calendarId"] },
    handlers: {
      GMAIL_FETCH_EMAILS: () => ({ messages: [{ messageId: "m", threadId: "t", sender: "Alex <alex@school.example>", subject: "Private subject", messageText: "Can you help?", messageTimestamp: new Date().toISOString() }] }),
      GOOGLECALENDAR_LIST_CALENDARS: () => ({ calendars: [{ id: "fam", summary: "Family", accessRole: "owner", primary: true }] }),
    },
    mcp: (b) => {
      if (b.method === "initialize") return { protocolVersion: "2025-06-18", capabilities: {}, serverInfo: { name: "x", version: "1" } };
      if (b.method === "tools/list") return { tools: ["COMPOSIO_MULTI_EXECUTE_TOOL", "COMPOSIO_MANAGE_CONNECTIONS", "COMPOSIO_SEARCH_TOOLS"].map((name) => ({ name, description: name, inputSchema: { type: "object" } })) };
      if (b.method === "tools/call") { calls.push(b.params); return { content: [{ type: "text", text: JSON.stringify({ data: { results: (b.params.arguments.tools ?? []).map((t) => ({ response: { successful: !/FAIL/.test(t.tool_slug) } })) } }) }] }; }
      return undefined;
    },
  });
  const m = await fakeModel(model);
  const e = await startEngine({ dir, env: { MAUSDROID_COMPOSIO_API: c.url } });
  await useModel(e, m.url);
  await e.call("/api/composio/key", "POST", { key: "ak_test" });
  const main = (await e.call("/api/state")).data.bots.find((b) => b.name === "Main");
  return { dir, c, e, main, calls, list: async () => (await e.call("/api/connected-apps")).data, stop: async () => { await e.stop(); m.close(); c.close(); fs.rmSync(dir, { recursive: true, force: true }); } };
}
const app = (l, name) => l.apps.find((a) => a.name === name);

test("one list: accounts, this week's uses in plain words, counts only; Disconnect says what stops and really signs out", { timeout: 60000 }, async () => {
  const w = await world();
  try {
    await w.e.call("/api/replies/refresh", "POST", {});
    await w.e.call("/api/calendars");
    assert.equal((await w.e.call("/api/calendars/destination", "PUT", { accountId: "k1", calendarId: "fam" })).status, 200);
    let l = await w.list();
    assert.deepEqual(l.apps.map((a) => a.name), ["Gmail", "Google Calendar", "Google Maps"]);
    assert.deepEqual(app(l, "Gmail").accounts.map((a) => [a.label, a.status]), [["Home", "connected"], ["Work", "needs sign-in"]]);
    assert.equal(app(l, "Gmail").used[0].what, "Read emails");
    assert.ok(app(l, "Gmail").used[0].times >= 1);
    assert.deepEqual(app(l, "Gmail").by, ["DanDroid itself"]);
    assert.deepEqual(app(l, "Google Maps").used, []);
    assert.match(app(l, "Google Calendar").accounts[0].stops.join(" "), /saves new events in “Family”/);
    // Only counts on disk: nothing that was read.
    await wait(400);
    assert.doesNotMatch(fs.readFileSync(path.join(w.dir, "app-uses.json"), "utf8"), /Private|alex|school|help/i);

    // Composio refuses: it stays connected, and nothing is forgotten.
    w.c.state.keepAccounts = true;
    assert.ok((await w.e.call("/api/connected-apps/k1/disconnect", "POST", {})).status >= 400);
    assert.equal((await w.e.call("/api/calendars")).data.destination?.calendarId, "fam");
    w.c.state.keepAccounts = false;
    assert.match((await w.e.call("/api/connected-apps/k1/disconnect", "POST", {})).data.done, /Google Calendar \(Home\) is disconnected/);
    assert.ok(w.c.calls.some((x) => x.method === "DELETE" && /connected_accounts\/k1$/.test(x.path)));
    l = await w.list();
    assert.equal(app(l, "Google Calendar"), undefined);
    assert.equal(l.earlier[0].name, "Google Calendar", "what it was used for this week still shows");
    assert.equal((await w.e.call("/api/calendars")).data.destination, null, "nothing saves to a disconnected calendar");
    assert.ok((await w.e.call("/api/connected-apps/nope/disconnect", "POST", {})).status >= 400);
    assert.equal(w.c.state.accounts.length, 3);
  } finally { await w.stop(); }
});

test("by chat: the bot's own uses are counted under its name, and a disconnect needs his OK every time", { timeout: 60000 }, async () => {
  let next = null;
  const w = await world((b) => {
    if (b.messages.at(-1).role === "tool") return { text: "Okay." };
    if (next) { const n = next; next = null; return n; }
    return { text: "ok" };
  });
  const msgs = async () => (await w.e.call(`/api/bots/${w.main.id}/messages`)).data;
  const cards = async () => (await w.e.call("/api/state")).data.cards;
  const go = async (tool, args, tap) => {
    const n = (await msgs()).filter((x) => x.tool).length;
    next = { tool, args };
    await w.e.call(`/api/bots/${w.main.id}/messages`, "POST", { text: "go" });
    if (tap) {
      const [card] = await w.e.until(async () => { const c = await cards(); return c.length ? c : null; }, "card", 10000);
      assert.match(card.title, /Disconnect Gmail \(Home\)\?/);
      assert.match(card.detail, /can't use this Gmail account/);
      assert.ok(!card.tool, "no 'always allow'");
      await w.e.call(`/api/cards/${card.id}`, "POST", { allow: tap === "yes" });
    }
    const t = await w.e.until(async () => { const x = (await msgs()).filter((x) => x.tool)[n]; return x && x.tool.status !== "running" && (await msgs()).at(-1).text === "Okay." ? x : null; }, "tool", 10000);
    return JSON.stringify(t.tool);
  };
  try {
    await w.e.call(`/api/bots/${w.main.id}`, "PATCH", { approvalMode: "auto" });
    await go("composio__COMPOSIO_MULTI_EXECUTE_TOOL", { tools: [{ tool_slug: "GOOGLE_MAPS_TEXT_SEARCH", arguments: {} }, { tool_slug: "GMAIL_ADD_LABEL_TO_EMAIL", arguments: {} }, { tool_slug: "GMAIL_FAIL_FETCH", arguments: {} }] });
    let l = await w.list();
    assert.deepEqual(app(l, "Google Maps").used, [{ what: "Read things", times: 1 }]);
    assert.deepEqual(app(l, "Google Maps").by, ["Main"]);
    assert.deepEqual([app(l, "Gmail").used[0].what, app(l, "Gmail").failed], ["Changed emails", 1]);
    // Composio's own tool can't be used to remove a sign-in quietly.
    const before = w.calls.length;
    assert.match(await go("composio__COMPOSIO_MANAGE_CONNECTIONS", { toolkits: [{ name: "gmail", action: "remove", account_id: "g1" }] }), /Not done/);
    assert.equal(w.calls.length, before);
    await go("composio__COMPOSIO_MANAGE_CONNECTIONS", { toolkits: ["gmail"] });
    assert.equal(w.calls.length, before + 1, "connecting still works");

    assert.match(await go("connected_apps", { action: "list" }), /Gmail/);
    assert.match(await go("connected_apps", { action: "disconnect", id: "g1" }, "no"), /still connected/);
    assert.ok(w.c.state.accounts.some((a) => a.id === "g1"));
    assert.match(await go("connected_apps", { action: "disconnect", id: "g1" }, "yes"), /is disconnected/);
    assert.ok(!w.c.state.accounts.some((a) => a.id === "g1"));
    assert.ok(w.c.state.accounts.some((a) => a.id === "g2"), "only the account he chose");
  } finally { await w.stop(); }
});
