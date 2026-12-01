// Usage-limit warnings: one alert near 90% (where reported), one when the limit is hit, each once per reset period.
import { test } from "node:test";
import assert from "node:assert/strict";
import { fakeModel, startEngine, useModel, wait } from "./_engine.mjs";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { load } from "./_load.mjs";

process.env.MAUSDROID_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "md-usage-"));

const U = await load("src/usage-limits.ts");
const C = await load("src/providers/cli.ts");
const W = await load("test/_usage-entry.ts");

test("reset times are read from limit messages", () => {
  const now = Date.parse("2026-01-01T00:00:00Z");
  assert.equal(U.parseResetTime("Claude AI usage limit reached|1767268800", now), 1767268800_000);
  assert.equal(U.parseResetTime("You've hit your usage limit. Try again in 2 hours 5 minutes.", now), now + 125 * 60_000);
  assert.equal(U.parseResetTime("limit reset at 2026-01-01T05:00:00Z", now), Date.parse("2026-01-01T05:00:00Z"));
  assert.equal(U.parseResetTime("something else", now), undefined);
  assert.ok(U.isLimitError("Claude AI usage limit reached|1767268800"));
  assert.ok(U.isLimitError("Model endpoint: HTTP 429 slow down"));
  assert.ok(!U.isLimitError("HTTP 500 server error"));
});

test("Claude Code's rate-limit event becomes a usage report", () => {
  const line = JSON.stringify({ type: "rate_limit_event", rate_limit_info: { status: "allowed_warning", resetsAt: 1767268800, rateLimitType: "five_hour", utilization: 0.92 } });
  const [ev] = C.parseCliLine("claude", line, { text: "" });
  assert.equal(ev.kind, "usage");
  assert.deepEqual(ev.usage, { used: 0.92, resetsAt: 1767268800_000, window: "five_hour", limited: false, warning: true });
  const [hit] = C.parseCliLine("claude", JSON.stringify({ type: "rate_limit_event", rate_limit_info: { status: "rejected" } }), { text: "" });
  assert.equal(hit.usage.limited, true);
});

test("a hit usage limit sends one alert with the reset time and next option, once per period", async () => {
  const m = await fakeModel(() => ({ status: 429, error: "You have hit your usage limit. Try again in 3 hours." }));
  const e = await startEngine();
  try {
    await useModel(e, m.url);
    const bot = (await e.call("/api/state")).data.bots[0];
    await e.call(`/api/bots/${bot.id}/messages`, "POST", { text: "hi" });
    await e.until(async () => (await e.call("/api/alerts")).data.some((a) => a.type === "usage-limit"), "limit alert");
    await e.call(`/api/bots/${bot.id}/messages`, "POST", { text: "again" });
    await wait(1500);
    const found = (await e.call("/api/alerts")).data.filter((a) => a.type === "usage-limit");
    assert.equal(found.length, 1, "only one per reset period");
    assert.match(found[0].title, /hit its usage limit/);
    assert.match(found[0].body, /Resets .* \(in (about 3|3) hours\)/);
    assert.match(found[0].body, /Next option/);
    assert.equal(found[0].tier, "act", "it reaches the phone");
  } finally {
    await e.stop();
    m.close();
  }
});

test("near-limit warning: once at about 90%, with the routines due before the reset", async () => {
  const now = Date.now();
  const bot = W.createBot({ name: "Tester" });
  W.updateSettings((s) => {
    for (const p of s.providers) p.enabled = p.id === "claude" || p.id === "groq";
    s.defaultProvider = "claude";
  });
  W.createRoutine({ botId: bot.id, title: "Morning brief", prompt: "brief", schedule: { kind: "custom", custom: { mode: "interval", minutes: 60 } } });
  const claude = W.provider("claude");
  const resetsAt = now + 3 * 3600_000;
  await W.noteUsage(claude, { used: 0.5, resetsAt, window: "five_hour" }, now);
  assert.equal(W.listAlerts().filter((a) => a.type === "usage-limit").length, 0, "nothing below 90%");
  await W.noteUsage(claude, { used: 0.91, resetsAt, window: "five_hour" }, now);
  await W.noteUsage(claude, { used: 0.95, resetsAt, window: "five_hour" }, now + 60_000);
  let list = W.listAlerts().filter((a) => a.type === "usage-limit");
  assert.equal(list.length, 1, "one warning per reset period");
  assert.match(list[0].title, /Claude is nearly out/);
  assert.match(list[0].body, /about 91%/);
  assert.match(list[0].body, /Morning brief/);
  assert.equal(list[0].tier, "act");
  // The limit is then hit: one more alert, naming the next option; repeats stay quiet.
  await W.noteUsage(claude, { limited: true, resetsAt, window: "five_hour" }, now + 120_000);
  await W.noteUsage(claude, { limited: true, resetsAt, window: "five_hour" }, now + 180_000);
  list = W.listAlerts().filter((a) => a.type === "usage-limit");
  assert.equal(list.length, 2);
  assert.match(list[0].title, /hit its usage limit/);
  assert.match(list[0].body, /switch to Groq/);
  // After the reset a new period starts and can warn again.
  await W.noteUsage(claude, { used: 0.9, resetsAt: resetsAt + 5 * 3600_000, window: "five_hour" }, resetsAt + 1000);
  assert.equal(W.listAlerts().filter((a) => a.type === "usage-limit").length, 3);
});

test("an AI that reports no usage only sends the limit-hit alert", async () => {
  const now = Date.now();
  const chatgpt = W.provider("chatgpt");
  await W.noteFailure(chatgpt, "ChatGPT (Codex) error: You've hit your usage limit.");
  const list = W.listAlerts().filter((a) => a.type === "usage-limit" && a.source === chatgpt.label);
  assert.equal(list.length, 1);
  assert.match(list[0].body, /Reset time unknown/);
  assert.ok(now);
});
