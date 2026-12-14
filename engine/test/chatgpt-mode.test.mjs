// Engine 0.17.87: ChatGPT does the online answering and tasks (in ChatGPT mode, no coding agent), Claude Code is
// gone everywhere (old settings move to ChatGPT without breaking), and task code is written in TypeScript.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { load } from "./_load.mjs";
import { fakeModel, startEngine } from "./_engine.mjs";

const ts = await load("src/task-code/typescript.ts");
const rs = await load("src/routine-scripts.ts");
const router = await load("src/intelligence/router.ts");

const helpers = () => ({ now: async () => "2026-12-14T09:00:00.000Z", notify: async () => true, loadState: async () => null, saveState: async () => true });

test("TypeScript task code: the types are removed and it runs in the same sandbox; JavaScript still runs", async () => {
  const source = `async ({ now, notify }: Helpers): Promise<string> => {
  interface Seen { at: string }
  const at: string = await now();
  const seen = { at } as Seen;
  if (!seen.at) throw new Error("No time came back.");
  await notify("Checked", \`At \${seen.at}\`);
  return \`Checked at \${seen.at}.\`;
}`;
  assert.equal(ts.isTypeScript(source), true);
  const js = ts.toJavaScript(source);
  assert.ok(!/: Helpers|Promise<string>|interface|as Seen/.test(js), "types removed");
  assert.equal(await rs.runSandboxed(rs.asBody(js), helpers()), "Checked at 2026-12-14T09:00:00.000Z.");
  // Scripts saved as JavaScript by earlier versions: unchanged, and they still run.
  const old = "async ({ now }) => { await now(); return 'ran'; }";
  assert.equal(ts.isTypeScript(old), false);
  assert.equal(ts.toJavaScript(old), old);
  assert.equal(await rs.runSandboxed(rs.asBody(ts.toJavaScript('return "old body";')), helpers()), "old body");
  // Code that can't be read gives a short, plain reason.
  assert.throws(() => ts.toJavaScript("async ({ now }: => {"), /The TypeScript couldn't be read/);
  // The sandbox stays locked: types don't open a way out.
  await assert.rejects(rs.runSandboxed(rs.asBody(ts.toJavaScript("async (): Promise<string> => (require as any)('fs')")), helpers()), /require/);
  // DanDroid asks for TypeScript.
  assert.match(rs.TASK_CODE_RULES[0], /TypeScript/);
});

test("'ask ChatGPT' goes to ChatGPT; 'ask Claude' is no longer a request for an outside AI", () => {
  for (const t of ["Ask ChatGPT what a good Term 1 timetable looks like", "please use chatgpt to rewrite this", "ask codex to explain this"]) assert.ok(router.EXTERNAL_REQUEST.test(t), t);
  for (const t of ["ask claude to check this", "use Claude Code to fix it", "switch to claude"]) assert.ok(!router.EXTERNAL_REQUEST.test(t), t);
});

test("a routine's saved code is learned as TypeScript, kept as written, and runs with no AI", { timeout: 60000 }, async () => {
  const SCRIPT = "```ts\nasync ({ now }: Helpers): Promise<string> => {\n  const at: string = await now();\n  if (!at) throw new Error(\"No time.\");\n  return \"Yellow bin tonight.\";\n}\n```";
  let asked = "";
  const ai = await fakeModel((body) => {
    const all = JSON.stringify(body.messages);
    if (/without AI/.test(all)) return (asked = all), { text: SCRIPT };
    return { text: "Done by the AI." };
  });
  const e = await startEngine();
  try {
    await e.call("/api/settings/providers/cloud", "PUT", { kind: "openai", label: "Cloud", baseUrl: ai.url, defaultModel: "fake", enabled: true });
    await e.call("/api/settings/general", "PUT", { defaultProvider: "cloud" });
    const main = (await e.call("/api/state")).data.bots.find((b) => b.name === "Main");
    const r = (await e.call("/api/routines", "POST", { botId: main.id, title: "Bin night check", prompt: "Say which bin goes out.", schedule: { kind: "daily", time: "03:00" } })).data;
    await e.call(`/api/routines/${r.id}/run`, "POST", {});
    const saved = await e.until(async () => { const x = (await e.call("/api/routines")).data.find((y) => y.id === r.id); return x.mode === "script" && x; }, "script mode", 20000);
    assert.match(asked, /Write a small TypeScript script/, "DanDroid asked for TypeScript");
    assert.match(saved.script, /: Helpers\): Promise<string>/, "saved as the TypeScript that was written");
    const calls = ai.seen.length;
    await e.call(`/api/routines/${r.id}/run`, "POST", {});
    const run = await e.until(async () => { const l = (await e.call(`/api/routines/${r.id}/runs`)).data; return l.length >= 2 && l[0].status === "succeeded" && l[0]; }, "script run", 20000);
    assert.equal(run.via, "script");
    assert.equal(ai.seen.length, calls, "no AI was asked");
  } finally {
    await e.stop();
    ai.close();
  }
});

test("Claude Code settings from earlier versions move to ChatGPT on start; nothing breaks", { timeout: 60000 }, async () => {
  let e = await startEngine();
  const dir = e.dir;
  const bots = (await e.call("/api/state")).data.bots;
  await e.stop();
  // Make the saved data look like an earlier version that used Claude Code.
  const read = (n) => JSON.parse(fs.readFileSync(path.join(dir, `${n}.json`), "utf8"));
  const write = (n, v) => fs.writeFileSync(path.join(dir, `${n}.json`), JSON.stringify(v));
  const b = read("bots");
  Object.assign(b.find((x) => x.id === bots[0].id), { providerId: "claude", model: "opus", cliSession: "c1", cliSessionSub: "claude" });
  Object.assign(b.find((x) => x.id === bots[1].id), { providerId: "chatgpt", model: "my-model" });
  write("bots", b);
  const s = read("settings");
  s.providers.unshift({ id: "claude", label: "Claude", kind: "subscription", subId: "claude", defaultModel: "default", models: ["default", "opus"], enabled: true, needsKey: false });
  s.defaultProvider = "claude";
  s.providerOrder = ["claude", "chatgpt", "groq"];
  write("settings", s);
  write("improve-settings", { ...(fs.existsSync(path.join(dir, "improve-settings.json")) ? read("improve-settings") : {}), codingPlatform: "github-claude" });
  fs.mkdirSync(path.join(dir, "subs", "bin"), { recursive: true });
  fs.writeFileSync(path.join(dir, "subs", "bin", "claude"), "#!/bin/sh\n", { mode: 0o755 });

  e = await startEngine({ dir });
  try {
    const st = (await e.call("/api/state")).data;
    const moved = st.bots.find((x) => x.id === bots[0].id);
    assert.deepEqual([moved.providerId, moved.model], ["chatgpt", "auto"], "a Claude bot uses ChatGPT with Smart choice");
    assert.equal(moved.cliSession, undefined, "Claude's old conversation isn't sent to ChatGPT");
    const kept = st.bots.find((x) => x.id === bots[1].id);
    assert.deepEqual([kept.providerId, kept.model], ["chatgpt", "my-model"], "a ChatGPT bot is left alone");
    const set = (await e.call("/api/settings")).data;
    assert.ok(!set.providers.some((p) => p.id === "claude"), "no Claude in Settings → AI");
    assert.equal(set.defaultProvider, "chatgpt");
    assert.deepEqual(set.providerOrder, ["chatgpt", "groq"]);
    assert.equal((await e.call("/api/improve")).data.settings.codingPlatform, "github-codex", "program changes are built with ChatGPT");
    await e.until(async () => !fs.existsSync(path.join(dir, "subs", "bin", "claude")), "Claude Code's program removed");
    const improver = st.bots.find((x) => x.name === "Improver");
    assert.equal(improver.providerId, "chatgpt");
  } finally {
    await e.stop();
  }
});
