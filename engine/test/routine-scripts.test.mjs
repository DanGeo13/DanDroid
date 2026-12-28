// Script routines: a job that worked once with AI is turned into a saved script, runs with no AI,
// falls back to AI when the script breaks, and can never do more than the helpers allow.
import { test } from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { load } from "./_load.mjs";
import { fakeModel, startEngine, useModel } from "./_engine.mjs";

process.env.MAUSDROID_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "md-scr-"));
const m = await load("test/_scripts-entry.ts");
const GOOD = 'await notify("Hello", "from the script"); return "Notified the person.";';
const BAD = 'throw new Error("page changed");';

/** A stand-in AI: script-writing requests get `script()`; everything else is an ordinary routine run. */
function ai(script) {
  return fakeModel((body) => {
    const text = JSON.stringify(body.messages);
    return /without AI|stopped working/.test(text) ? { text: script(text) } : { text: "Checked, all fine." };
  });
}
const asking = (m) => m.seen.filter((b) => /without AI/.test(JSON.stringify(b.messages))).length;

async function setup(handler) {
  const model = await ai(handler);
  const e = await startEngine();
  await useModel(e, model.url);
  const bot = (await e.call("/api/state")).data.bots[0];
  const make = async (title, prompt, extra = {}) => (await e.call("/api/routines", "POST", { botId: bot.id, title, prompt, schedule: { kind: "daily", time: "03:00" }, ...extra })).data;
  const detail = async (id) => (await e.call("/api/routines")).data.find((x) => x.id === id);
  const runs = async (id) => (await e.call(`/api/routines/${id}/runs`)).data;
  /** Runs it now and waits until that run is finished (and any rewrite that follows has settled). */
  const runOnce = async (id) => {
    const before = (await runs(id)).length;
    await e.call(`/api/routines/${id}/run`, "POST", {});
    const done = await e.until(async () => {
      const r = (await runs(id))[0];
      return (await runs(id)).length > before && ["succeeded", "failed", "timed_out"].includes(r.status) ? r : null;
    }, "run finished");
    await new Promise((r) => setTimeout(r, 400));
    return done;
  };
  return { model, e, make, detail, runs, runOnce, stop: async () => (await e.stop(), model.close()) };
}

test("a routine that succeeds once gets a script written once and switches to script mode", async () => {
  const s = await setup(() => GOOD);
  try {
    const r = await s.make("Page check", "Fetch the status page and tell me if it is up.");
    await s.runOnce(r.id);
    const d = await s.e.until(async () => ((await s.detail(r.id)).mode === "script" ? await s.detail(r.id) : null), "script mode");
    assert.equal(d.script, GOOD);
    assert.equal(asking(s.model), 1, "the AI was asked once");
    assert.equal((await s.runs(r.id))[0].via, "ai");
    await s.runOnce(r.id);
    assert.equal(asking(s.model), 1, "never asked again");
  } finally {
    await s.stop();
  }
});

test("a script run makes no AI call, records 'script', and its notify reaches notifications", async () => {
  const s = await setup(() => GOOD);
  try {
    const r = await s.make("Page check", "Fetch the status page and tell me if it is up.");
    await s.runOnce(r.id);
    await s.e.until(async () => (await s.detail(r.id)).mode === "script", "script mode");
    const calls = s.model.seen.length;
    const run = await s.runOnce(r.id);
    assert.equal(s.model.seen.length, calls, "no AI call at all");
    assert.equal(run.via, "script");
    assert.equal(run.status, "succeeded");
    assert.equal(run.result, "Notified the person.");
    const alerts = (await s.e.call("/api/alerts")).data;
    const list = Array.isArray(alerts) ? alerts : alerts.alerts;
    assert.ok(list.some((a) => a.title === "Hello" && a.body === "from the script"), "notification delivered");
    assert.equal((await s.e.call("/api/routines/script-stats")).data.scriptRunsThisWeek, 1);
    assert.equal((await s.detail(r.id)).scriptRunsThisWeek, 1);
  } finally {
    await s.stop();
  }
});

test("a failing script falls back to AI once, a bad rewrite is refused, and 3 failures in a row pause the code", async () => {
  let writes = 0;
  // Works in the trial and on its first real run, then breaks.
  const s = await setup(() => (++writes, 'if (await loadState()) throw new Error("page changed"); await saveState(1); return "Fine.";'));
  try {
    const r = await s.make("Page check", "Fetch the status page and tell me if it is up.");
    await s.runOnce(r.id);
    await s.e.until(async () => (await s.detail(r.id)).mode === "script", "script mode");
    assert.equal(writes, 1);
    assert.equal((await s.runOnce(r.id)).via, "script");

    const f1 = await s.runOnce(r.id);
    assert.equal(f1.status, "succeeded", "the AI did the job");
    assert.equal(f1.via, "ai");
    assert.match(f1.note, /^Script failed: page changed; used AI/);
    await s.e.until(async () => writes === 3, "rewritten, tried, and repaired once");
    const d1 = await s.e.until(async () => { const d = await s.detail(r.id); return /No script saved/.test(d.scriptNote) ? d : null; }, "the bad rewrite was refused");
    assert.equal(d1.mode, "script", "the old code stays after one failure: it may work again");

    await s.runOnce(r.id);
    const f3 = await s.runOnce(r.id);
    assert.match(f3.note, /3 times in a row/);
    const d = await s.detail(r.id);
    assert.equal(d.mode, "ai");
    assert.equal(d.paused, true);
    assert.match(d.runLine, /^Saved code is being fixed \(next try /);
    assert.equal(writes, 3, "refused drafts aren't tried again straight away");
    const after = await s.runOnce(r.id);
    assert.equal(after.via, "ai");
    assert.equal(after.note, undefined, "no script was tried");

    // "Try writing the code again" does it now, from the last good AI run.
    assert.equal((await s.e.call(`/api/routines/${r.id}/write-code`, "POST", {})).status, 200);
    await s.e.until(async () => writes > 3, "written again");
    assert.equal((await s.e.call(`/api/routines/nope/write-code`, "POST", {})).status, 409);
  } finally {
    await s.stop();
  }
});

test("a draft that returns nothing is never saved", async () => {
  const s = await setup(() => "const x = 1;");
  try {
    const r = await s.make("Page check", "Fetch the status page and tell me if it is up.");
    await s.runOnce(r.id);
    const d = await s.e.until(async () => { const x = await s.detail(r.id); return x.scriptNote ? x : null; }, "the draft was checked");
    assert.match(d.scriptNote, /No script saved: it returned nothing/);
    assert.equal(d.script, null);
  } finally {
    await s.stop();
  }
});

test("a 'needs judgement' routine is never scripted; forcing AI keeps it on AI", async () => {
  let reply = "NOT SCRIPTABLE";
  const s = await setup(() => reply);
  try {
    // Obvious judgement work is skipped without even asking.
    const sum = await s.make("Notices", "Summarise any new notices from the school.");
    await s.runOnce(sum.id);
    await s.runOnce(sum.id);
    await s.runOnce(sum.id);
    assert.equal(asking(s.model), 0, "never asked");
    assert.equal((await s.detail(sum.id)).mode, "ai");

    // Otherwise the AI says so itself.
    const odd = await s.make("Mood check", "Look at the status page and see how things are going.");
    await s.runOnce(odd.id);
    await s.runOnce(odd.id);
    await s.e.until(async () => asking(s.model) === 1, "asked once");
    await s.runOnce(odd.id);
    await s.runOnce(odd.id);
    assert.equal(asking(s.model), 1);
    assert.equal((await s.detail(odd.id)).mode, "ai");
    assert.equal((await s.detail(odd.id)).script, null);

    // The person said "always AI": it never switches, even when a script would be fine.
    reply = GOOD;
    const forced = await s.make("Page check", "Fetch the status page and tell me if it is up.");
    await s.e.call(`/api/routines/${forced.id}`, "PATCH", { forceAi: true });
    const asked = asking(s.model);
    await s.runOnce(forced.id);
    await s.runOnce(forced.id);
    await s.runOnce(forced.id);
    assert.equal(asking(s.model), asked, "not asked");
    const d = await s.detail(forced.id);
    assert.equal(d.mode, "ai");
    assert.equal(d.forceAi, true);

    // Switching a script routine to "always AI" stops script runs; switching back brings the script back.
    const ok = await s.make("Page two", "Fetch the second status page and tell me if it is up.");
    await s.runOnce(ok.id);
    await s.runOnce(ok.id);
    await s.e.until(async () => (await s.detail(ok.id)).mode === "script", "script mode");
    await s.e.call(`/api/routines/${ok.id}`, "PATCH", { forceAi: true });
    assert.equal((await s.runOnce(ok.id)).via, "ai");
    await s.e.call(`/api/routines/${ok.id}`, "PATCH", { forceAi: false });
    assert.equal((await s.detail(ok.id)).mode, "script");

    // The API can't write scripts directly.
    const sneaky = await s.make("Sneaky", "Fetch a page.", { script: 'return "hi";', mode: "script" });
    assert.equal(sneaky.mode, "ai");
    assert.equal(sneaky.script, null);
  } finally {
    await s.stop();
  }
});

test("a script containing a key-like string is refused (and not saved)", async () => {
  assert.ok(m.scriptProblem('const k = "sk-abcdefghijklmnopqrstuvwx"; return k;'));
  assert.ok(m.scriptProblem('const password = "hunter2hunter2"; return 1;'));
  assert.ok(m.scriptProblem('return await fetchText("https://example.com/x?api_key=abcd1234efgh5678");'));
  assert.ok(m.scriptProblem('return await fetchText("https://bob:secret@example.com/");'));
  assert.ok(m.scriptProblem('const t = "' + "a1B2c3D4".repeat(5) + '"; return t;'));
  assert.equal(m.scriptProblem('const d = await fetchJson("https://example.com/status.json"); return d.ok ? "Up" : "Down";'), null);

  const s = await setup(() => 'const apiKey = "sk-abcdefghijklmnopqrstuvwx"; return apiKey;');
  try {
    const r = await s.make("Page check", "Fetch the status page and tell me if it is up.");
    await s.runOnce(r.id);
    await s.runOnce(r.id);
    await s.e.until(async () => asking(s.model) === 1, "asked");
    await new Promise((x) => setTimeout(x, 500));
    const d = await s.detail(r.id);
    assert.equal(d.script, null);
    assert.equal(d.mode, "ai");
    assert.match(d.scriptNote ?? "", /key or password/);
  } finally {
    await s.stop();
  }
});

test("the sandbox blocks require, process, fs, eval and direct network; helpers work", async () => {
  const run = (code, helpers = {}, ms) => m.runSandboxed(code, helpers, ms);
  await assert.rejects(run('return typeof require === "undefined" ? (() => { throw new Error("no require"); })() : "has require";'), /no require/);
  assert.equal(await run('return typeof require + "," + typeof process + "," + typeof fs + "," + typeof fetch + "," + typeof module + "," + typeof setTimeout;'), "undefined,undefined,undefined,undefined,undefined,undefined");
  await assert.rejects(run('return require("fs").readFileSync("/etc/passwd", "utf8");'), /require is not defined/);
  await assert.rejects(run('return process.env.HOME;'), /process is not defined/);
  await assert.rejects(run('return await fetch("http://127.0.0.1:1/");'), /fetch is not defined/);
  await assert.rejects(run('return eval("1+1");'), /code generation|eval/i);
  await assert.rejects(run('return new Function("return 1")();'), /code generation|Function/i);
  // The usual ways out of a vm: climbing to the host's Function through a helper or an error.
  const probe = 'let r = "none"; try { const f = (async () => {}).constructor("return process")(); r = typeof (await f); } catch (e) { r = "blocked"; } return r;';
  assert.equal(await run(probe), "blocked");
  const viaHelper = 'try { const P = fetchText.constructor("return process"); return typeof P(); } catch (e) { return "blocked"; }';
  assert.equal(await run(viaHelper, { fetchText: async () => "x" }), "blocked");
  const viaError = 'try { await boom(); } catch (e) { try { return typeof e.constructor.constructor("return process")(); } catch (e2) { return "blocked"; } }';
  assert.equal(await run(viaError, { boom: async () => { throw new Error("x"); } }), "blocked");
  // Helpers are called with plain data and return plain data.
  assert.equal(await run('const d = await add(2, 3); return "sum " + d.total;', { add: async (a, b) => ({ total: a + b }) }), "sum 5");
  // Results are capped.
  assert.equal((await run('return "x".repeat(50000);')).length <= 2000, true);
  // Non-string results, thrown errors and "nothing" are handled.
  assert.equal(await run("return { up: true };"), '{"up":true}');
  await assert.rejects(run("return;"), /returned nothing/);
  await assert.rejects(run('throw new Error("page changed");'), /page changed/);
});

test("an infinite loop is stopped by the time limit (before and after waiting on a helper)", () => {
  // Runs in its own process, the way the engine runs it (the test runner's own bookkeeping can't be interrupted mid-loop).
  const out = spawnSync(process.execPath, [new URL("./_loop-check.mjs", import.meta.url).pathname], { encoding: "utf8", timeout: 60_000 });
  assert.equal(out.status, 0, out.stderr);
  const r = JSON.parse(out.stdout.trim().split("\n").pop());
  assert.match(r.sync.error, /longer than 1 seconds/);
  assert.ok(r.sync.ms < 4000, "stopped promptly");
  assert.match(r.afterWait.error, /longer than 1 seconds/);
  assert.ok(r.afterWait.ms < 4000, "a loop after a helper call is stopped too");
  assert.match(r.slowHelper.error, /temporarily unavailable/, "waiting on a slow service is an outage, not broken code");
  assert.ok(r.slowHelper.ms < 3000, "a slow helper is cut off");
  assert.match(r.neverSettles.error, /never finished/);
  assert.equal(r.fine.ok, "ok");
});

test("a slow service is never blamed on the saved code, however busy the phone is", async () => {
  // A busy phone: any check given only a moment at the end runs out of time.
  const real = vm.Script.prototype.runInContext;
  vm.Script.prototype.runInContext = function (ctx, options) {
    if (options?.timeout <= 1) throw Object.assign(new Error("Script execution timed out after 1ms"), { code: "ERR_SCRIPT_EXECUTION_TIMEOUT" });
    return real.call(this, ctx, options);
  };
  try {
    const slow = () => new Promise((r) => setTimeout(r, 1000));
    await assert.rejects(m.runSandboxed("await slow(); return 'late';", { slow }, 200), /temporarily unavailable/);
  } finally {
    vm.Script.prototype.runInContext = real;
  }
});

test("the helpers only read, notify and suggest tasks: no sending, and only GET fetches", async () => {
  const bot = m.createBot({ name: "Scripty" });
  const rt = m.createRoutine({ botId: bot.id, title: "T", prompt: "p", schedule: { kind: "daily", time: "03:00" } });
  const names = Object.keys(m.makeHelpers(rt)).sort();
  assert.deepEqual(names, ["alert", "bills", "calendarBusy", "calendarEvents", "calendarList", "describeFile", "emailSearch", "fetchJson", "fetchText", "fmtLong", "forecast", "loadState", "localParts", "messages", "notify", "now", "phoneNotifications", "readFile", "saveState", "suggestTask", "tasks", "weatherWarnings"]);
  // Reading messages and searching email is fine; nothing may send, reply, move or change them.
  assert.ok(!names.some((n) => /send|post|pay|delete|reply|draft|forward|archive|move|mark|label|setting|write|create|update/i.test(n)));
  const out = await m.runSandboxed('const p = await localParts("2026-03-04T10:15:00"); await notify("Direct", "check"); return p.ymd + " " + typeof (await now());', m.makeHelpers(rt));
  assert.equal(out, "2026-03-04 string");
  assert.ok(m.listAlerts().some((a) => a.title === "Direct" && a.routineId === rt.id));
  await assert.rejects(m.runSandboxed('return await fetchText("file:///etc/passwd");', m.makeHelpers(rt)), /http\(s\)/);
  await assert.rejects(m.runSandboxed('return await readFile("../../etc/passwd");', m.makeHelpers(rt)), /No such file/);
  assert.equal(m.extractCode("Here:\n```js\nreturn 1;\n```\nbye"), "return 1;");
});
