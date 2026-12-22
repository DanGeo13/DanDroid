// Improvements cards: a separate Completed marker. Improver can only propose it (bound approval); the person can
// mark complete / reopen on screen. Status, history and evidence never change; nothing else is triggered.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { fakeModel, startEngine, useModel, wait } from "./_engine.mjs";

const LONG_PROBLEM = "P".repeat(1150) + " end-of-problem";
const LONG_CHANGE = "C".repeat(1950) + " end-of-change";

/** A fake Improver that runs the queued tool calls for each message, one after another. */
async function improverModel() {
  const queue = [];
  let step = 0;
  const m = await fakeModel(async (body) => {
    const sys = JSON.stringify(body.messages?.[0] ?? "");
    if (!/DanDroid's self-improvement bot/.test(sys)) return { text: "hello" };
    const last = body.messages?.[body.messages.length - 1];
    if (last?.role !== "tool") step = 0;
    const call = queue[0]?.[step];
    step++;
    if (!call) {
      queue.shift();
      return { text: "Done." };
    }
    return call;
  });
  return { m, queue };
}

async function setup(env = {}) {
  const { m, queue } = await improverModel();
  const e = await startEngine({ env });
  await useModel(e, m.url);
  await e.call("/api/improve/settings", "PUT", { autoApplySafe: false }); // this test checks suggestions that wait as cards
  const imp = (await e.call("/api/state")).data.bots.find((b) => b.name === "Improver");
  await e.call(`/api/bots/${imp.id}`, "PATCH", { providerId: "standin", model: "fake", approvalMode: "auto" });
  const say = async (calls) => {
    queue.push(calls);
    const before = m.seen.length;
    await e.call(`/api/bots/${imp.id}/messages`, "POST", { text: "go" });
    await e.until(async () => m.seen.length >= before + calls.length + 1 && queue.length === 0, "Improver turn", 15000);
  };
  // Two suggestion cards, shown.
  await say([
    { tool: "improve_evidence", args: {} },
    {
      tool: "improve_propose",
      args: { suggestions: [
        { title: "Quieter evening alerts", problem: LONG_PROBLEM, change: LONG_CHANGE, area: "other", risk: "low", evidence: "Three late alerts last week" },
        { title: "Shorter brief headings", problem: "Headings are long.", change: "Trim them.", area: "other", risk: "low" },
      ] },
    },
  ]);
  await e.call("/api/improve/reveal", "POST", {});
  const shown = (await e.call("/api/improve")).data.shown;
  const x = shown.find((p) => p.title === "Quieter evening alerts");
  const y = shown.find((p) => p.title === "Shorter brief headings");
  assert.ok(x && y, "two shown cards");
  const card = async (pid) => {
    const o = (await e.call("/api/improve")).data;
    return [...o.shown, ...o.history, ...o.building].find((p) => p.id === pid);
  };
  const pending = async () => (await e.call("/api/cards")).data.filter((c) => /Mark this card complete|Reopen this card/.test(c.title));
  const stop = async () => {
    await e.stop();
    m.close?.();
    fs.rmSync(e.dir, { recursive: true, force: true });
  };
  return { e, m, imp, say, x, y, card, pending, stop };
}

// Everything except the marker itself (and the changed time) must stay exactly as it was.
const strip = (p) => {
  const { completion, changedAt, job, ...rest } = p;
  return rest;
};

test("improve completion: approval sets only the marker; decline and stale approvals change nothing; reopen clears only the marker; nothing else is triggered", async () => {
  const s = await setup();
  try {
    const { e, m, x, y, card, pending, say } = s;
    const x0 = await card(x.id);
    const y0 = await card(y.id);
    const alerts0 = (await e.call("/api/alerts")).data.length;
    const runs0 = (await e.call("/api/routines")).data.reduce((n, r) => n + (r.lastRunAt ? 1 : 0), 0);

    // Improver proposes: a bound request, shown to the person with title, id, status and note. Nothing changes yet.
    await say([{ tool: "improve_complete_propose", args: { id: x.id, note: "Checked on the phone: no alerts after 9 pm" } }]);
    let cards = await pending();
    assert.equal(cards.length, 1);
    assert.match(cards[0].title, /Quieter evening alerts/);
    for (const t of [x.id, "Current status: shown", "Checked on the phone: no alerts after 9 pm"]) assert.ok(cards[0].detail.includes(t), t);
    assert.equal((await card(x.id)).completion, undefined, "nothing changes before approval");

    // Declining leaves the card untouched and asks nothing more.
    await e.call(`/api/cards/${cards[0].id}`, "POST", { allow: false });
    await wait(200);
    assert.deepEqual(strip(await card(x.id)), strip(x0));
    assert.equal((await card(x.id)).completion, undefined);
    assert.equal((await pending()).length, 0);

    // Approving sets only the marker.
    await say([{ tool: "improve_complete_propose", args: { id: x.id, note: "Checked on the phone: no alerts after 9 pm" } }]);
    cards = await pending();
    await e.call(`/api/cards/${cards[0].id}`, "POST", { allow: true });
    const x1 = await e.until(async () => ((await card(x.id)).completion ? card(x.id) : null), "marker set");
    assert.equal(x1.completion.completed, true);
    assert.equal(x1.completion.completedBy, "Improver");
    assert.equal(x1.completion.note, "Checked on the phone: no alerts after 9 pm");
    assert.match(x1.completion.evidence, /status: shown/);
    assert.equal(x1.status, "shown", "status unchanged");
    assert.deepEqual(strip(x1), strip(x0), "every other field unchanged");
    assert.deepEqual(await card(y.id), y0, "the other card is untouched");
    assert.equal((await e.call("/api/alerts")).data.filter((a) => !/needs your OK/.test(a.title)).length, alerts0, "no notification except the approval requests");
    assert.equal((await e.call("/api/routines")).data.reduce((n, r) => n + (r.lastRunAt ? 1 : 0), 0), runs0, "no routine ran");
    assert.equal((await e.call("/api/improve")).data.building.length, 0, "no build started");

    // A pending request expires when the card changes, and the person is asked again about the card as it is now.
    await say([{ tool: "improve_reopen_propose", args: { id: x.id, note: "Alerts came back" } }]);
    const old = (await pending())[0];
    assert.match(old.detail, /Current status: shown/);
    await e.call(`/api/improve/${x.id}/dismiss`, "POST", {});
    const fresh = await e.until(async () => (await pending()).find((c) => c.id !== old.id), "asked again");
    assert.match(fresh.detail, /Current status: declined/);
    assert.equal((await e.call(`/api/cards/${old.id}`, "POST", { allow: true })).data.ok, false, "the stale approval can't be applied");
    assert.ok((await card(x.id)).completion, "still completed: the stale approval did nothing");

    // Reopen clears only the marker; status, history and evidence stay.
    const x2 = await card(x.id);
    await e.call(`/api/cards/${fresh.id}`, "POST", { allow: true });
    const x3 = await e.until(async () => (!(await card(x.id)).completion ? card(x.id) : null), "marker cleared");
    assert.equal(x3.status, "declined");
    assert.deepEqual(strip(x3), strip(x2));
    assert.equal(x3.evidence, "Three late alerts last week");

    // Improver's list and read tools return the whole card, nothing cut off.
    await say([{ tool: "improve_read", args: { id: x.id } }, { tool: "improve_list", args: { page: 1 } }]);
    const toolText = JSON.stringify(m.seen.slice(-3));
    assert.ok(toolText.includes("end-of-problem") && toolText.includes("end-of-change"), "full problem and change returned");
    assert.ok(toolText.includes(LONG_CHANGE.slice(0, 1900)), "change not shortened");
    assert.ok(toolText.includes('\\"pages\\"') || toolText.includes('"pages"'), "list is paginated");
  } finally {
    await s.stop();
  }
});

test("improve completion: no answer in time leaves the card untouched; manual Mark complete / Reopen change only the marker", async () => {
  const s = await setup({ MAUSDROID_COMPLETION_TIMEOUT_MS: "1500" });
  try {
    const { e, x, y, card, pending, say } = s;
    const y0 = await card(y.id);
    await say([{ tool: "improve_complete_propose", args: { id: y.id, note: "Looks fine" } }]);
    assert.equal((await pending()).length, 1);
    await e.until(async () => (await pending()).length === 0, "timed out", 6000);
    assert.equal((await card(y.id)).completion, undefined);
    assert.deepEqual(strip(await card(y.id)), strip(y0));

    // Manual controls: a note is needed, the status shown on screen must still be current, only the marker changes.
    assert.equal((await e.call(`/api/improve/${y.id}/complete`, "POST", { note: "", expectStatus: "shown" })).status, 400);
    assert.equal((await e.call(`/api/improve/${y.id}/complete`, "POST", { note: "Checked", expectStatus: "applied" })).status, 400, "a changed card isn't completed");
    const done = (await e.call(`/api/improve/${y.id}/complete`, "POST", { note: "Checked it myself", expectStatus: "shown" })).data;
    assert.equal(done.completion.completedBy, "person");
    assert.equal(done.status, "shown");
    assert.deepEqual(strip(done), strip(y0));
    assert.equal((await e.call(`/api/improve/${y.id}/complete`, "POST", { note: "again", expectStatus: "shown" })).status, 400, "already complete");
    const reopened = (await e.call(`/api/improve/${y.id}/reopen`, "POST", { expectStatus: "shown" })).data;
    assert.equal(reopened.completion, undefined);
    assert.deepEqual(strip(reopened), strip(y0));
    assert.equal((await card(x.id)).completion, undefined, "the other card never changed");

    // Only Improver gets the completion tools.
    const NEW = ["improve_list", "improve_read", "improve_complete_propose", "improve_reopen_propose"];
    const names = (b) => (b.tools ?? []).map((t) => t.function?.name);
    const impReq = s.m.seen.find((b) => /self-improvement bot/.test(JSON.stringify(b.messages?.[0] ?? "")));
    for (const n of NEW) assert.ok(names(impReq).includes(n), `Improver has ${n}`);
    const maus = (await e.call("/api/state")).data.bots.find((b) => b.name === "Main");
    await e.call(`/api/bots/${maus.id}/messages`, "POST", { text: "hi" });
    const mausReq = await e.until(async () => s.m.seen.find((b) => !/self-improvement bot/.test(JSON.stringify(b.messages?.[0] ?? ""))), "Maus turn");
    for (const n of NEW) assert.ok(!names(mausReq).includes(n), `Maus doesn't have ${n}`);
  } finally {
    await s.stop();
  }
});

test("improve completion: the screen has Mark complete / Reopen controls and shows Completed beside the status", () => {
  const ui = fs.readFileSync(new URL("../../ui/src/improve.tsx", import.meta.url), "utf8");
  assert.match(ui, /Mark complete/);
  assert.match(ui, /Reopen/);
  assert.match(ui, /Completed \{day\(p\.completion\.completedAt\)\}/);
  assert.match(ui, /<CompletedLabel p=\{p\} \/> \{p\.title\}/, "history shows the label beside the unchanged status pill");
  assert.match(ui, /expectStatus: p\.status/, "the screen sends the status it showed");
});
