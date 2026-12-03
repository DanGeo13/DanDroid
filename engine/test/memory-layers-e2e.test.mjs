// Phase 3 end to end on the built engine: memory survives a normal restart AND a hard kill (SIGKILL, no shutdown code
// runs); what the AI receives each message is the capped block only; deep search never runs unless asked; routes.
import { test } from "node:test";
import assert from "node:assert/strict";
import { fakeModel, startEngine, useModel } from "./_engine.mjs";

const memoryPart = (system) => {
  const i = system.indexOf("# Memory (core)");
  if (i < 0) return "";
  const end = system.indexOf("\n\n#", i + 5);
  return system.slice(i, end < 0 ? undefined : end);
};

test("layered memory: survives restart and hard kill; per-message memory ≤ 500 tokens; deep only on demand", { timeout: 90000 }, async () => {
  const model = await fakeModel(() => ({ text: "Noted." }));
  let e = await startEngine();
  try {
    await useModel(e, model.url);
    const bot = (await e.call("/api/state")).data.bots[0];
    const big = Array.from({ length: 300 }, (_, i) => `- 2026-03-01: Old detail ${i} ${"z".repeat(60)}`).join("\n");
    await e.call("/api/memory/about-me", "PUT", { text: `- 2026-01-01: My name is Dan\n${big}\n- 2026-03-02: The spare key is with Margaret next door\n` });
    for (const name of ["memory.eidetic", "memory.lettaCoreBlock", "memory.gbrain", "memory.mcpService"]) assert.equal((await e.call("/api/features", "PUT", { name, on: true })).status, 200, name);
    assert.equal((await e.call("/api/features", "PUT", { name: "memory.cognee", on: true })).status, 400, "not built");
    assert.equal((await e.call("/api/memory/core", "PUT", { section: "profile", text: "Dan, teacher" })).status, 200);
    assert.equal((await e.call("/api/memory/core", "PUT", { section: "nope", text: "x" })).status, 400);
    assert.equal((await e.call("/api/memory/core", "GET")).status, 200, "GET /api/memory/core is still the old notes route");
    assert.equal((await e.call("/api/memory/links", "POST", { from: "Margaret", relation: "lives next door to", to: "me" })).status, 201);
    assert.equal((await e.call("/api/memory/links", "POST", { from: "Temp", relation: "is", to: "removable" })).status, 201);
    assert.equal((await e.call("/api/memory/links", "DELETE", { from: "Temp", rel: "is", to: "removable" })).data.ok, true, "removing a connection works over HTTP");
    const lay = (await e.call(`/api/memory/layers?bot=${bot.id}`)).data;
    assert.ok(lay.block.tokens <= 500);
    assert.ok(lay.counts.saved > 300);

    // A message: what the AI gets.
    await e.call(`/api/bots/${bot.id}/messages`, "POST", { text: "Hi" });
    await e.until(() => model.seen.length >= 1, "model called");
    const req = model.seen[0];
    const system = req.messages.find((x) => x.role === "system").content;
    const mem = memoryPart(system);
    assert.ok(mem.length > 50, "memory block sent");
    assert.ok(Math.ceil(mem.length / 4) <= 500, `memory block is ${Math.ceil(mem.length / 4)} tokens`);
    assert.ok(!system.includes("# What you know about the person"), "the old full notes aren't sent");
    assert.ok(!system.includes("Old detail 250"), "older notes wait for search");
    assert.match(system, /About the person: Dan, teacher/);
    assert.match(system, /\n\n# Right now\nIt is .+\.$/, "the clock is last");
    const toolNames = (req.tools ?? []).map((t) => t.function?.name ?? t.name);
    assert.ok(toolNames.includes("memory_recall") && toolNames.includes("memory_deep"));
    await e.until(async () => (await e.call(`/api/bots/${bot.id}/messages`)).data.some((x) => x.role === "assistant" && x.text === "Noted."), "reply");
    assert.ok(!(await e.call(`/api/bots/${bot.id}/messages`)).data.some((x) => x.role === "tool"), "no search ran by itself");

    // Search over HTTP finds what wasn't sent.
    const found = (await e.call(`/api/memory/search?q=${encodeURIComponent("spare key")}&bot=${bot.id}`)).data.hits;
    assert.match(found[0].text, /Margaret/);
    const deep = (await e.call(`/api/memory/search?q=Margaret&bot=${bot.id}&deep=1`)).data;
    assert.ok(deep.graph.some((g) => /Margaret — lives next door to — me/.test(g.text)));
    assert.equal((await e.call("/api/memory/mirror", "POST")).data.changed, true);
    assert.equal((await e.call("/api/memory/history")).data.versions.length, 1);
    const mcp = await e.call("/api/mcp/memory", "POST", { jsonrpc: "2.0", id: 1, method: "tools/list" });
    assert.equal(mcp.data.result.tools.length, 5);
    assert.equal((await fetch(`${e.base}/api/mcp/memory`, { method: "POST", body: "{}" })).status, 401, "needs sign-in");

    // Normal restart.
    await e.stop();
    e = await startEngine({ dir: e.dir });
    let after = (await e.call(`/api/memory/layers?bot=${bot.id}`)).data;
    assert.equal(after.core.profile, "Dan, teacher");
    assert.ok(after.links.some((l) => l.from === "Margaret"));
    assert.equal(after.on.layered, true, "switches kept");

    // Hard kill straight after saving: nothing is lost (memory writes go to disk at once).
    await e.call("/api/memory/core", "PUT", { section: "openLoops", text: "Return Margaret's ladder" });
    await e.call("/api/memory/links", "POST", { from: "Leo", relation: "plays", to: "soccer" });
    await e.kill();
    e = await startEngine({ dir: e.dir });
    after = (await e.call(`/api/memory/layers?bot=${bot.id}`)).data;
    assert.equal(after.core.openLoops, "Return Margaret's ladder");
    assert.ok(after.links.some((l) => l.from === "Leo" && l.to === "soccer"));
    assert.match(after.block.text, /Open loops: Return Margaret's ladder/);
    assert.equal((await e.call("/api/memory/history")).data.versions.length, 1, "history kept");
    assert.match((await e.call(`/api/memory/search?q=spare%20key&bot=${bot.id}`)).data.hits[0].text, /Margaret/);

    // All off: back to the old notes and the MCP endpoint disappears.
    await e.call("/api/features/disable-all", "POST");
    assert.equal((await e.call("/api/mcp/memory", "POST", { jsonrpc: "2.0", id: 1, method: "tools/list" })).status, 404);
    assert.equal((await e.call(`/api/memory/layers?bot=${bot.id}`)).data.block.text, "");
  } finally {
    await e.stop().catch(() => {});
    model.close();
  }
});
