// Phase 3 (layered memory): flags off = unchanged; the per-message block never exceeds 500 tokens; recall / deep search
// find what isn't in the block; bots can't read each other's notes; the graph; prompt-cache split; history; MCP.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { load } from "./_load.mjs";

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "md-memory-"));
process.env.MAUSDROID_DATA_DIR = dataDir;
const m = await load("test/_memory-entry.ts");
m.ensureDefaultBots();
const T = { timeout: 20000 };
const [a] = m.listBots();
const b = m.createBot({ name: "Other" });
const names = async (bot) => (await m.toolsFor(bot)).map((t) => t.spec.name);

test("flags off: memory sent and tools are exactly as before", T, async () => {
  m.disableAllFeatures();
  m.writeMemory("about-me", "- 2026-01-01: My name is Dan\n");
  assert.equal(m.memoryContext(a.id), "\n\n# What you know about the person\n- 2026-01-01: My name is Dan\n");
  const t = await names(a);
  for (const n of ["memory_recall", "memory_deep", "memory_link", "core_memory_update"]) assert.ok(!t.includes(n), n);
  const save = (await m.toolsFor(a)).find((x) => x.spec.name === "memory_save");
  assert.deepEqual(Object.keys(save.spec.inputSchema.properties), ["note", "scope"]);
  const sys = m.systemPrompt(a);
  assert.ok(!sys.includes(m.VOLATILE_HEADING));
  assert.match(sys, /running on their Android phone\. It is /);
});

test("the per-message block is capped at 500 tokens however much is saved; open loops and decisions come first", T, () => {
  m.disableAllFeatures();
  m.setFeature("memory.eidetic", true);
  const lines = Array.from({ length: 400 }, (_, i) => `- 2026-02-${String((i % 27) + 1).padStart(2, "0")}: Detail number ${i} about the garden, the car and the dog ${"x".repeat(40)}`);
  m.writeMemory("about-me", `- 2026-01-01: My name is Dan\n${lines.join("\n")}\n`);
  m.appendMemory("about-me", "Follow up with the plumber about the leaking tap");
  m.setKind("me", "Follow up with the plumber about the leaking tap", "open-loop");
  const blk = m.coreBlock(a.id);
  assert.ok(blk.tokens <= 500, `block is ${blk.tokens} tokens`);
  assert.ok(m.estimateTokens(m.memoryContext(a.id)) <= 500);
  assert.ok(blk.more > 300, "the rest is left for search");
  assert.match(blk.text, /# Memory \(core\)\nSaved:\n- Follow up with the plumber/, "open loops first");
  assert.match(blk.text, /memory_recall finds them/);
  assert.ok(m.memoryContext(a.id).length < 2100, "versus ~10,000 characters before");

  // Pinned sections share the same cap, even when every section is full.
  m.setFeature("memory.lettaCoreBlock", true);
  for (const s of ["profile", "projects", "openLoops", "decisions"]) m.updateCore(s, "y".repeat(590));
  const full = m.coreBlock(a.id);
  assert.ok(full.tokens <= 500, `pinned + saved is ${full.tokens} tokens`);
  assert.match(full.text, /About the person: y+/);
  assert.equal(m.coreBlock(a.id, 120).tokens <= 120, true, "any cap holds");
  assert.throws(() => m.updateCore("profile", "z".repeat(700)), /keep each under 600/);
  assert.throws(() => m.updateCore("nope", "x"), /Section must be one of/);
  m.updateCore("profile", "Dan, teacher in Parramatta");
  m.updateCore("openLoops", "y".repeat(10));
  m.updateCore("openLoops", "Book the car service", "append");
  m.updateCore("openLoops", "y".repeat(10), "remove");
  assert.equal(m.coreSections().openLoops, "Book the car service");
  for (const s of ["projects", "decisions"]) m.updateCore(s, "");
});

test("with layered memory on: new tools, the clock moves to the end, and the prompt cache stops just before it", T, async () => {
  m.disableAllFeatures();
  m.setFeature("memory.eidetic", true);
  m.setFeature("memory.lettaCoreBlock", true);
  const t = await names(a);
  for (const n of ["memory_recall", "memory_deep", "memory_link", "core_memory_update"]) assert.ok(t.includes(n), n);
  const save = (await m.toolsFor(a)).find((x) => x.spec.name === "memory_save");
  assert.ok(save.spec.inputSchema.properties.kind.enum.includes("open-loop"));
  const sys = m.systemPrompt(a);
  assert.ok(sys.endsWith(")."));
  const cut = sys.lastIndexOf(m.VOLATILE_HEADING);
  assert.ok(cut > 0);
  assert.match(sys.slice(cut), /^\n\n# Right now\nIt is .+\.$/);
  assert.doesNotMatch(sys.slice(0, cut), /It is \w{3} \d/, "nothing before the heading changes with the time");
  const body = m.withAnthropicCache({ system: sys, tools: [{ name: "x" }], messages: [] });
  assert.equal(body.system.length, 2);
  assert.ok(body.system[0].cache_control);
  assert.equal(body.system[1].cache_control, undefined);
  assert.equal(body.system[0].text + body.system[1].text, sys, "same words, split in two");
  const plain = m.withAnthropicCache({ system: "no heading", tools: [], messages: [] });
  assert.deepEqual(plain.system, [{ type: "text", text: "no heading", cache_control: { type: "ephemeral" } }], "old behaviour without the heading");
});

test("recall finds what isn't in the block; each bot's own notes stay private", T, async () => {
  m.setFeature("memory.eidetic", true);
  m.appendMemory("about-me", "Leo's school uniform shop is in Westmead");
  m.appendMemory(a.id, "The person prefers short morning summaries");
  m.appendMemory(b.id, "Secret project codename Bluebird");
  m.addFact("cars", "The Corolla rego is due in March");
  const hit = m.recall(a.id, "uniform shop")[0];
  assert.match(hit.text, /Westmead/);
  assert.equal(hit.layer, "structured");
  assert.match(m.recall(a.id, "rego Corolla")[0].text, /cars: The Corolla rego/);
  assert.match(m.recall(a.id, "morning summaries")[0].text, /short morning/);
  assert.equal(m.recall(a.id, "Bluebird").length, 0, "another bot's notes are private");
  assert.equal(m.recall(b.id, "Bluebird").length, 1);
  assert.equal(m.recall(null, "morning summaries").length, 0, "shared-only search has no bot notes");
  assert.match(m.recall(a.id, "Parramatta teacher")[0].id, /^core:profile/, "the pinned block is searchable too");
  // A tool call through the bot's own tool list.
  const tool = (await m.toolsFor(a)).find((x) => x.spec.name === "memory_recall");
  assert.match(await tool.run({ bot: a }, { query: "uniform" }), /Westmead/);
});

test("deep search fuses notes, day scenes, past chats and the graph", T, async () => {
  m.setFeature("memory.eidetic", true);
  m.addMessage(a.id, { role: "user", text: "Can you find a vet for Biscuit's vaccination near Castle Hill?" });
  m.addMessage(a.id, { role: "assistant", text: "Castle Hill Vet Clinic has Saturday appointments." });
  m.addMessage(b.id, { role: "user", text: "Bluebird budget spreadsheet please" });
  m.appendMemory("about-me", "Sam is my partner and Biscuit is our dog");
  m.appendMemory("about-me", "Leo goes to St Mary's");
  m.addLink("Biscuit", "is looked after by", "Castle Hill Vet Clinic");
  const r = m.deep(a.id, "Biscuit vet vaccination");
  assert.ok(r.hits.some((h) => h.layer === "chat" && /Castle Hill/.test(h.text)), "past chats");
  assert.ok(r.hits.some((h) => h.layer === "scene"), "day scenes");
  assert.ok(r.graph.some((g) => g.text === "Biscuit — is looked after by — Castle Hill Vet Clinic"));
  assert.ok(r.searched.chats >= 2);
  assert.ok(!JSON.stringify(m.deep(a.id, "Bluebird budget")).includes("spreadsheet"), "another bot's chats are private");
  const g = m.graph(a.id);
  assert.ok(g.some((e) => e.from === "Sam" && e.rel === "is my" && e.to === "partner"));
  assert.ok(g.some((e) => e.from === "me" && e.rel === "partner" && e.to === "Sam"));
  assert.ok(g.some((e) => e.from === "Leo" && e.rel === "goes to" && e.to === "St Mary's"));
  assert.match(m.graphHits(a.id, "Who is Sam")[0].text, /Sam/);
  assert.equal(m.bm25([{ text: "apples and pears" }, { text: "pears" }], "pears")[0].text, "pears", "shorter match ranks first");
  assert.equal(m.buildScenes(), 0, "scenes are only rebuilt when a day changes");
});

test("Markdown memory with history: a version only when something changes, with a diff", T, async () => {
  m.setFeature("memory.gbrain", true);
  const first = await m.mirrorNow();
  assert.equal(first.changed, true);
  assert.equal((await m.mirrorNow()).changed, false, "no change, no new version");
  m.appendMemory("about-me", "Dentist is Dr Lee in Baulkham Hills");
  await new Promise((r) => setTimeout(r, 1100));
  const second = await m.mirrorNow();
  assert.equal(second.changed, true);
  const v = m.listVersions();
  assert.equal(v.length, 2);
  const read = m.readVersion(v[0].name);
  assert.ok(read.diff.some((l) => l.startsWith("+ ") && l.includes("Dr Lee")));
  assert.ok(!read.diff.some((l) => l.startsWith("- ") && l.includes("Dr Lee")));
  assert.match(fs.readFileSync(path.join(dataDir, "memory-mirror", "MEMORY.md"), "utf8"), /## Core memory[\s\S]*Dan, teacher in Parramatta/);
  assert.match(m.memoryMarkdown(), /## Connections[\s\S]*Biscuit — is looked after by — Castle Hill Vet Clinic/);
  assert.throws(() => m.readVersion("../../etc/passwd"), /No such version/);
  assert.deepEqual(m.lineDiff("a\nb\nc", "a\nc\nd"), ["- b", "+ d"]);
});

test("memory MCP: lists tools, searches SHARED memory only, saves to shared notes", T, async () => {
  m.setFeature("memory.mcpService", true);
  const init = await m.handleMemoryMcp({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} });
  assert.equal(init.body.result.serverInfo.name, "dandroid-memory");
  const list = await m.handleMemoryMcp({ jsonrpc: "2.0", id: 2, method: "tools/list" });
  assert.deepEqual(list.body.result.tools.map((t) => t.name), ["memory_recall", "memory_deep", "memory_save", "memory_link", "core_memory_view"]);
  const call = async (name, args) => (await m.handleMemoryMcp({ jsonrpc: "2.0", id: 3, method: "tools/call", params: { name, arguments: args } })).body;
  assert.match((await call("memory_recall", { query: "uniform shop" })).result.content[0].text, /Westmead/);
  assert.doesNotMatch((await call("memory_recall", { query: "morning summaries" })).result.content[0].text, /short morning/, "bot notes stay private");
  assert.doesNotMatch((await call("memory_deep", { query: "Biscuit vet" })).result.content[0].text, /Saturday appointments/, "chats stay private");
  assert.equal((await call("memory_save", { note: "Prefers aisle seats", kind: "preference" })).result.content[0].text, "Saved.");
  assert.match(m.readMemory("about-me"), /Prefers aisle seats/);
  assert.equal(m.structured(null).find((i) => i.text === "Prefers aisle seats").kind, "preference");
  assert.match((await call("memory_save", { note: "" })).error.message, /note is needed/);
  assert.equal((await call("nope", {})).error.code, -32601);
  assert.match((await call("core_memory_view", {})).result.content[0].text, /Parramatta/);
});
