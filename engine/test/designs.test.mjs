// The design check: a mock-up and every word first, his OK, and nothing made or uploaded before that.
import { test } from "node:test";
import assert from "node:assert/strict";
import { load } from "./_load.mjs";
import { fakeModel, startEngine, useModel } from "./_engine.mjs";

const parts = [{ kind: "heading", text: "Community Fair", x: 5, y: 5, w: 90, h: 20 }, { kind: "picture", text: "a market stall", x: 5, y: 30, w: 90, h: 40 }, { kind: "text", text: "Saterday 10am", x: 5, y: 80, w: 60, h: 8 }];

test("making or sending a design is held until one is approved; other work isn't", async () => {
  const { designGate, skillNote, propose, approve } = await load("../engine/src/designs.ts");
  assert.equal(designGate("b1", "composio__GMAIL_FETCH_EMAILS", {}), undefined);
  assert.equal(designGate("b1", "composio__COMPOSIO_MULTI_EXECUTE_TOOL", { tools: [{ tool_slug: "CANVA_LIST_USER_DESIGNS" }] }), undefined);
  const up = ["composio__COMPOSIO_MULTI_EXECUTE_TOOL", { tools: [{ tool_slug: "CANVA_CREATE_ASSET_UPLOAD_JOB" }] }];
  assert.match(designGate("b1", ...up).say, /design_draft/);
  assert.ok(designGate("b1", ...up).ask, "a second try asks him");
  // A waiting draft holds it, his OK lets it through, and a newer draft holds it again.
  const draft = (bot) => /design_\w+/.exec(propose(bot, { title: "Poster", parts }))[0];
  const id = draft("b3");
  assert.match(designGate("b3", ...up).say, /hasn't approved/);
  approve(id, []);
  assert.equal(designGate("b3", ...up), undefined);
  await new Promise((r) => setTimeout(r, 5));
  draft("b3");
  assert.match(designGate("b3", ...up).say, /hasn't approved/);
  assert.match(designGate("b2", "composio__OPENAI_GENERATE_IMAGE", {}).say, /design_draft/);
  assert.match(skillNote("make-a-poster", "Render the poster, then upload it to Canva."), /design_draft/);
  assert.equal(skillNote("trip-planner", "Plan a trip."), "");
});

test("mock-up words shrink to fit their box", async () => {
  const { sizeFor } = await load("../ui/src/design-card.tsx");
  const p = { kind: "heading", x: 0, y: 0, w: 50, h: 10 };
  assert.ok(sizeFor({ ...p, text: "Fair" }, 1000, 1000) > sizeFor({ ...p, text: "A very long heading that goes on and on for a while" }, 1000, 1000));
});

test("draft, his own wording, a change, then his OK, with the exact words passed on", async () => {
  const asks = [];
  const model = await fakeModel((b) => {
    const last = JSON.stringify(b.messages.at(-1));
    asks.push(last);
    if (/make a poster/.test(last)) return { tool: "design_draft", args: { title: "Fair poster", width: 1000, height: 1400, parts } };
    const id = /Draft (design_\w+) as it is now/.exec(last)?.[1];
    if (id) return { tool: "design_draft", args: { id, title: "Fair poster", parts: [...parts.slice(0, 2), { ...parts[2], text: "Saturday 10am", y: 72 }] } };
    return { text: "Have a look." };
  });
  const e = await startEngine();
  try {
    await useModel(e, model.url);
    const chat = `/api/bots/${(await e.call("/api/state")).data.bots[0].id}/messages`;
    const cards = async () => (await e.call(chat)).data.filter((m) => m.design);
    await e.call(chat, "POST", { text: "make a poster for the fair" });
    const [m] = await e.until(async () => { const c = await cards(); return c.length && c; }, "the draft");
    const id = m.design.id, at = `/api/designs/${id}`;
    const d = (await e.call(at)).data;
    assert.deepEqual([d.status, d.version, d.parts.map((p) => p.text)], ["waiting", 1, ["Community Fair", "a market stall", "Saterday 10am"]]);
    const fix = [{ id: "p3", text: "Saturday 10am" }];
    assert.equal((await e.call(`${at}/change`, "POST", { version: 1, note: "" })).status, 409);
    assert.equal((await e.call(`${at}/change`, "POST", { version: 1, note: "Move the time up", texts: fix })).data.status, "changing");
    await e.until(async () => (await e.call(at)).data.version === 2, "the new version");
    assert.match(asks.find((a) => /Move the time up/.test(a)), /Saturday 10am/, "his wording goes with the change");
    assert.equal((await e.call(`${at}/approve`, "POST", { version: 1 })).status, 409, "an old version can't be approved");
    assert.equal((await e.call(`${at}/approve`, "POST", { version: 2, texts: [{ id: "p1", text: "Spring Fair" }] })).data.status, "approved");
    const ok = await e.until(async () => asks.find((a) => /Approved draft/.test(a)), "the go-ahead");
    assert.match(ok, /Spring Fair/);
    assert.doesNotMatch(ok, /Community Fair|Saterday/);
    assert.equal((await e.call(`${at}/approve`, "POST", { version: 2 })).status, 409, "only once");
  } finally {
    await e.stop();
    model.close();
  }
});
