import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import { load } from "./_load.mjs";

const models = ["Legacy fast affordable efficient", "Fast and affordable", "Go-to everyday", "Most capable"].map((description, i) => ({
  id: String(i), name: String(i), description, isDefault: i === 3,
  efforts: [["low"], ["low"], ["low", "high"], ["high", "xhigh"]][i].map(effort => ({ effort })),
}));

test("descriptions, order and listed efforts guide the four slots", async () => {
  const { proposeSlots } = await load("src/routing/fill.ts");
  const { slots, why } = proposeSlots(models);
  assert.deepEqual(Object.values(slots).map(s => s.model), [1, 2, 3, 3].map(String));
  assert.deepEqual(Object.values(slots).map(s => s.effort), ["low", "low", "high", "xhigh"]);
  assert.equal(Object.values(why).filter(Boolean).length, 4);
  assert.equal(proposeSlots([models[3]]).slots.quick.effort, undefined);
  assert.equal(proposeSlots([models[1], { ...models[1], id: String(5) }]).slots.quick.model, models[1].id);
});

test("proposal is a preview, PUT validates before saving and smart precedes provider", async t => {
  const dir = fs.mkdtempSync(os.tmpdir() + "/brain-");
  fs.writeFileSync(dir + "/chatgpt-models.json", JSON.stringify({ models, at: Date.now() }));
  const previous = process.env;
  process.env = { ...previous, MAUSDROID_DATA_DIR: dir, MAUSDROID_TOKEN: "t" };
  t.after(() => { process.env = previous; });
  const { handle } = await load("src/server.ts");
  async function call(path, method = "GET", body) {
    const r = await handle({ path, method, body, via: "local", headers: { authorization: "Bearer t" }, query: new URLSearchParams(), prefix: "" });
    return { status: r.status, data: JSON.parse(r.body) };
  }
  const path = "/api/ai-brain";
  assert.equal((await call("/api/models/smart")).status, 200);
  const before = (await call(path)).data;
  const { slots } = (await call(path + "/propose", "POST", {})).data;
  assert.deepEqual((await call(path)).data.slots, before.slots);
  for (const quick of [{ model: String(models.length) }, { model: models[1].id, effort: "high" }]) {
    assert.equal((await call(path, "PUT", { slots: { quick } })).status, 400);
  }
  assert.equal((await call(path, "PUT", { slots })).status, 200);
  assert.deepEqual((await call(path)).data.slots, slots);
});
