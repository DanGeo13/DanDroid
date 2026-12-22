// Phase 1 (token savings): flags, golden no-regression, each saving step, the usage ledger.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { load } from "./_load.mjs";
import { GOLDEN } from "./_golden-set.mjs";

process.env.MAUSDROID_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "md-savings-"));
fs.writeFileSync(path.join(process.env.MAUSDROID_DATA_DIR, "features.json"), JSON.stringify({ flags: { "memory.cognee": true } }));
const m = await load("test/_savings-entry.ts");
const golden = JSON.parse(fs.readFileSync(new URL("./fixtures/golden-requests.json", import.meta.url), "utf8"));

async function capture(fn) {
  const real = globalThis.fetch;
  let body;
  globalThis.fetch = async (_u, init) => {
    body = init.body;
    throw new Error("captured");
  };
  try {
    await fn().catch(() => {});
  } finally {
    globalThis.fetch = real;
  }
  return body;
}

test("every flag is off by default; removed ones can't be turned on; disable-all resets", () => {
  const all = m.listFeatures().features;
  assert.equal(all.length, 21);
  assert.ok(all.every((f) => f.available === true));
  assert.ok(!all.some((f) => f.name === "memory.cognee"));
  assert.equal(m.feature("memory.cognee"), false);
  assert.ok(all.every((f) => f.on === false));
  assert.throws(() => m.setFeature("memory.cognee", true), /Unknown feature/);
  assert.throws(() => m.setFeature("nope", true), /Unknown feature/);
  m.setFeature("compress.layerCache", true);
  assert.equal(m.feature("compress.layerCache"), true);
  assert.throws(() => m.setCacheTTL(1), /between/);
  m.setCacheTTL(120);
  assert.equal(m.cacheTTLSeconds(), 120);
  m.disableAllFeatures();
  assert.equal(m.feature("compress.layerCache"), false);
  assert.equal(m.cacheTTLSeconds(), 300);
});

test("golden set, all flags off: request bodies are byte-for-byte what DanDroid sent before the update", async () => {
  for (const [i, g] of GOLDEN.entries()) {
    const req = { ...g, signal: undefined, onText() {} };
    assert.equal(await capture(() => m.anthropicTurn(req, "k")), golden.anthropic[i], `anthropic #${i}`);
    assert.equal(await capture(() => m.openaiTurn(req, "http://x/v1", "k")), golden.openai[i], `openai #${i}`);
    assert.equal(await capture(() => m.openaiTurn({ ...req, maxTokens: 4000 }, "https://openrouter.ai/api/v1", "k")), golden.openrouter[i], `openrouter #${i}`);
  }
});

test("layerCache: Claude gets 3 cache markers (tools, system, newest message); nothing else changes", () => {
  const g = { ...GOLDEN[2], signal: undefined, onText() {} };
  const plain = JSON.parse(m.anthropicBody(g));
  const cached = JSON.parse(m.anthropicBody({ ...g, cache: true }));
  assert.deepEqual(cached.tools.at(-1).cache_control, { type: "ephemeral" });
  assert.equal(cached.tools.filter((t) => t.cache_control).length, 1);
  assert.deepEqual(cached.system, [{ type: "text", text: plain.system, cache_control: { type: "ephemeral" } }]);
  assert.deepEqual(cached.messages.at(-1).content.at(-1).cache_control, { type: "ephemeral" });
  // Strip the markers: identical to the plain request.
  const strip = (o) => JSON.parse(JSON.stringify(o, (k, v) => (k === "cache_control" ? undefined : v)));
  assert.deepEqual({ ...strip(cached), system: plain.system }, plain);
  assert.equal(JSON.stringify(JSON.parse(m.anthropicBody({ ...GOLDEN[0], cache: true })).tools), "[]");
});

test("contextGuru: superseded and very long results in earlier turns shrink; this turn's work is untouched", () => {
  const long = "x".repeat(5000);
  const msgs = [
    { role: "user", content: [{ type: "text", text: "check the weather" }] },
    { role: "assistant", content: [{ type: "tool_use", id: "a", name: "weather", input: { city: "Parramatta" } }] },
    { role: "user", content: [{ type: "tool_result", toolUseId: "a", content: "22C sunny" }] },
    { role: "assistant", content: [{ type: "tool_use", id: "b", name: "read_page", input: { url: "u" } }] },
    { role: "user", content: [{ type: "tool_result", toolUseId: "b", content: long }] },
    { role: "user", content: [{ type: "text", text: "and again?" }] },
    { role: "assistant", content: [{ type: "tool_use", id: "c", name: "weather", input: { city: "Parramatta" } }] },
    { role: "user", content: [{ type: "tool_result", toolUseId: "c", content: long }] },
  ];
  const before = JSON.stringify(msgs);
  const r = m.compactToolResults(msgs);
  assert.equal(JSON.stringify(msgs), before, "the input isn't changed");
  assert.match(r.messages[2].content[0].content, /Same call made again later/);
  assert.match(r.messages[4].content[0].content, /3800 more characters left out/);
  assert.equal(r.messages[7].content[0].content, long, "this turn's result is kept in full");
  assert.ok(r.savedTokens > 900);
  const noop = [{ role: "user", content: [{ type: "text", text: "hi" }] }];
  assert.equal(m.compactToolResults(noop).messages, noop);
});

test("responseCache: reuses only finished text answers, within the time limit", () => {
  const k = m.cacheKey({ provider: "p", model: "x", system: "s", messages: [], tools: [] });
  assert.notEqual(k, m.cacheKey({ provider: "p", model: "y", system: "s", messages: [], tools: [] }));
  assert.equal(m.rememberTurn(k, { blocks: [{ type: "tool_use", id: "1", name: "t", input: {} }], stopReason: "tool_use" }), false);
  assert.equal(m.rememberTurn(k, { blocks: [{ type: "text", text: "hi" }], stopReason: "max_tokens" }), false);
  assert.equal(m.rememberTurn(k, { blocks: [{ type: "text", text: "hi" }], stopReason: "end", usage: { input: 500 } }, 1000), true);
  assert.equal(m.cachedTurn(k, 300, 1000 + 299_000).tokensIn, 500);
  assert.equal(m.cachedTurn(k, 300, 1000 + 301_000), null);
});

test("usage ledger: numbers only, summary with billed-equivalent input and savings per step", () => {
  m.recordUsage({ turnId: "t1", bot: "Maus", provider: "anthropic", model: "c", tier: "light", tokensIn: 10_000, tokensOut: 200, cacheRead: 8_000, cacheWrite: 1_000, responseCacheHit: false, savings: { layerCache: 7200, contextGuru: 300 }, flags: ["compress.layerCache"] });
  m.recordUsage({ turnId: "t2", bot: "Maus", provider: "anthropic", model: "c", responseCacheHit: true, savings: { responseCache: 900 }, flags: [] });
  const s = m.ledgerSummary(30);
  assert.equal(s.calls, 2);
  assert.equal(s.responseCacheHits, 1);
  assert.equal(s.billedEquivalentIn, 1000 + 800 + 1250);
  assert.deepEqual(s.savings, { layerCache: 7200, contextGuru: 300, responseCache: 900 });
  const keys = new Set(m.ledgerRows().flatMap((r) => Object.keys(r)));
  assert.deepEqual([...keys].sort(), ["at", "bot", "cacheRead", "cacheWrite", "flags", "model", "provider", "responseCacheHit", "savings", "tier", "tokensIn", "tokensOut", "turnId"], "numbers and names only");
});

/**
 * Representative workload: a 6-turn chat with 12 tools, tool calls and results. For each AI call we count what's
 * sent, then apply Claude's caching rules to the markers: everything the previous call sent (up to its last marker)
 * is read from cache at 10%, the new part is written at 125%. Estimates (4 characters ≈ 1 token).
 */
export function simulateWorkload() {
  const tools = Array.from({ length: 12 }, (_, i) => ({ name: `tool_${i}`, description: `Does task ${i}. `.repeat(12), inputSchema: { type: "object", properties: { a: { type: "string", description: "what to use ".repeat(6) } } } }));
  const system = "You are Maus, Dan's helpful assistant on his phone. ".repeat(40);
  const msgs = [];
  const calls = [];
  for (let turn = 0; turn < 6; turn++) {
    msgs.push({ role: "user", content: [{ type: "text", text: `Question ${turn}: please check my calendar and notes for ${"something ".repeat(20)}` }] });
    calls.push(structuredClone(msgs));
    msgs.push({ role: "assistant", content: [{ type: "tool_use", id: `u${turn}`, name: "tool_1", input: { a: "today" } }] });
    msgs.push({ role: "user", content: [{ type: "tool_result", toolUseId: `u${turn}`, content: `Result line for turn ${turn}. `.repeat(turn === 1 ? 300 : 25) }] });
    calls.push(structuredClone(msgs));
    msgs.push({ role: "assistant", content: [{ type: "text", text: "Here's what I found. ".repeat(10) }] });
  }
  const tok = (o) => m.estimateTokens(JSON.stringify(o));
  let base = 0;
  let cachedBilled = 0;
  let guruBilled = 0;
  let prev = 0;
  let prevGuru = 0;
  for (const c of calls) {
    const full = tok({ system, tools, messages: c });
    base += full;
    const read = Math.min(prev, full);
    cachedBilled += read * 0.1 + (full - read) * 1.25;
    prev = full;
    const g = tok({ system, tools, messages: m.compactToolResults(c).messages });
    const readG = Math.min(prevGuru, g);
    guruBilled += readG * 0.1 + (g - readG) * 1.25;
    prevGuru = g;
  }
  return { calls: calls.length, base, cachedBilled: Math.round(cachedBilled), guruBilled: Math.round(guruBilled) };
}

test("representative workload: all Phase 1 flags on cut billed-equivalent input by at least 40%", () => {
  const w = simulateWorkload();
  const cut = 1 - w.guruBilled / w.base;
  console.log(`[workload] calls=${w.calls} flags_off=${w.base} layerCache=${w.cachedBilled} layerCache+contextGuru=${w.guruBilled} reduction=${(cut * 100).toFixed(1)}%`);
  assert.ok(cut >= 0.4, `reduction ${cut}`);
});
