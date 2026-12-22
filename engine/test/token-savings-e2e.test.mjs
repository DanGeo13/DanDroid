// Phase 1 end to end on the built engine: the ledger records real calls and survives a restart; flags work over the API.
import { test } from "node:test";
import assert from "node:assert/strict";
import { fakeModel, startEngine, useModel } from "./_engine.mjs";

test("usage ledger records calls (flags off and on) and survives a restart; flag API", async () => {
  const model = await fakeModel(() => ({ text: "Sure." }));
  let e = await startEngine();
  try {
    await useModel(e, model.url);
    const bot = (await e.call("/api/state")).data.bots[0];
    const ask = async (text, n) => {
      await e.call(`/api/bots/${bot.id}/messages`, "POST", { text });
      await e.until(async () => (await e.call("/api/usage-ledger")).data.calls >= n, `ledger row ${n}`);
    };

    const f = (await e.call("/api/features")).data;
    assert.ok(f.features.every((x) => !x.on), "all off after install");
    await ask("hello", 1);
    let led = (await e.call("/api/usage-ledger")).data;
    assert.deepEqual(led.recent[0].flags, []);
    assert.equal(led.recent[0].provider, "standin");

    assert.equal((await e.call("/api/features", "PUT", { name: "memory.cognee", on: true })).status, 400);
    assert.equal((await e.call("/api/features", "PUT", { name: "compress.contextGuru", on: true })).status, 200);
    assert.equal((await e.call("/api/features", "PUT", { cacheTTLSeconds: 60 })).data.cacheTTLSeconds, 60);
    await ask("hello again", 2);
    led = (await e.call("/api/usage-ledger")).data;
    assert.deepEqual(led.recent[0].flags, ["compress.contextGuru"]);

    await e.stop();
    e = await startEngine({ dir: e.dir });
    assert.equal((await e.call("/api/usage-ledger")).data.calls, 2, "ledger kept after restart");
    assert.equal((await e.call("/api/features")).data.features.find((x) => x.name === "compress.contextGuru").on, true, "flags kept after restart");
    const off = (await e.call("/api/features/disable-all", "POST")).data;
    assert.ok(off.features.every((x) => !x.on));
  } finally {
    await e.stop().catch(() => {});
    model.close();
  }
});
