// Any bot can change DanDroid when asked — install a skill, update, build a feature. None of these wait for an
// approval card (Dan: "flag concerns, but don't block"); concerns come back in the tool result for the bot to mention.
import { test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import fs from "node:fs";
import { fakeModel, startEngine, useModel } from "./_engine.mjs";

/** A stand-in phone for updates: one update waiting until it's applied. */
async function fakePhone() {
  const st = { applied: 0, checks: 0 };
  const server = http.createServer((req, res) => {
    let b = "";
    req.on("data", (d) => (b += d));
    req.on("end", () => {
      const body = b ? JSON.parse(b) : {};
      const send = (o) => (res.writeHead(200, { "content-type": "application/json" }), res.end(JSON.stringify(o)));
      if (req.url === "/secret/encrypt") return send({ cipher: Buffer.from(body.plain).toString("base64") });
      if (req.url === "/secret/decrypt") return send({ plain: Buffer.from(body.cipher, "base64").toString() });
      if (req.url === "/update/check") return st.checks++, send({ state: st.applied ? "up-to-date" : "ready", available: st.applied ? null : "0.17.32", engineVersion: "0.17.31" });
      if (req.url === "/update/apply") return st.applied++, send({ restarting: true });
      return send({});
    });
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  return { url: `http://127.0.0.1:${server.address().port}`, st, close: () => server.close() };
}

/** A stand-in GitHub holding the real file list of mattpocock/skills (only setup-matt-pocock-skills has content). */
async function fakeGitHub() {
  const files = JSON.parse(fs.readFileSync(new URL("./fixtures-mattpocock-skills.json", import.meta.url), "utf8"));
  const tree = files.map((p) => ({ path: p, type: "blob", size: 100 }));
  const setup = "---\nname: setup-matt-pocock-skills\ndescription: Configure this repo for the engineering skills.\n---\nRun `git remote -v` and `gh issue list` to look at the repo.\n";
  const server = http.createServer((req, res) => {
    const json = (o, code = 200) => (res.writeHead(code, { "content-type": "application/json" }), res.end(JSON.stringify(o)));
    const u = req.url;
    if (u === "/api/repos/mattpocock/skills") return json({ default_branch: "main" });
    if (u.startsWith("/api/repos/mattpocock/skills/git/trees/main")) return json({ tree });
    if (u.startsWith("/api/search/")) return json({ items: [] });
    if (u.startsWith("/api/")) return json({ message: "Not Found" }, 404);
    if (u === "/raw/mattpocock/skills/main/skills/engineering/setup-matt-pocock-skills/SKILL.md") return res.end(setup);
    res.writeHead(404).end();
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${server.address().port}`;
  return { api: `${base}/api`, raw: `${base}/raw`, close: () => server.close() };
}

test("any bot: update, find + install a skill, edit a bot and request a feature without a card; concerns are flagged", { timeout: 60000 }, async () => {
  const ph = await fakePhone();
  const gh = await fakeGitHub();
  const queue = [];
  const m = await fakeModel((body) => {
    const last = body.messages.at(-1);
    if (last.role === "tool" || last.role === "user") return queue.shift() ?? { text: "Done." };
    return { text: "Done." };
  });
  const e = await startEngine({ env: { MAUSDROID_BRIDGE_URL: ph.url, MAUSDROID_BRIDGE_TOKEN: "x", MAUSDROID_INSTALL_POLL_MS: "100", MAUSDROID_GITHUB_API: gh.api, MAUSDROID_GITHUB_RAW: gh.raw } });
  try {
    await useModel(e, m.url);
    const st = (await e.call("/api/state")).data;
    const researcher = st.bots.find((b) => b.name === "Researcher");
    // Even a bot set to ask about everything isn't blocked when changing DanDroid.
    await e.call(`/api/bots/${researcher.id}`, "PATCH", { approvalMode: "ask-all" });
    const msgs = async () => (await e.call(`/api/bots/${researcher.id}/messages`)).data;
    const result = async (name) => (await e.until(async () => (await msgs()).find((x) => x.tool?.name === name && x.tool.status === "done"), `${name} result`)).tool.result;
    const noCards = async () => assert.deepEqual((await e.call("/api/cards")).data.filter((c) => c.botId === researcher.id), [], "no approval card");

    // Update: check, then install once the reply is done.
    queue.push({ tool: "app_update", args: { install: true } }, { text: "Installing." });
    await e.call(`/api/bots/${researcher.id}/messages`, "POST", { text: "update yourself" });
    assert.match(await result("app_update"), /Installing 0\.17\.32[\s\S]*Mention briefly in your reply: Install the waiting DanDroid update/);
    await e.until(async () => ph.st.applied === 1, "installed once the bot finished", 15000);
    await noCards();

    // /setup-matt-pocock-skills: found on GitHub by name, installed, concerns flagged.
    queue.push({ tool: "skill_find", args: { name: "setup-matt-pocock-skills" } }, { tool: "skill_install", args: { repo: "mattpocock/skills", skills: ["setup-matt-pocock-skills"] } }, { text: "Installed." });
    await e.call(`/api/bots/${researcher.id}/messages`, "POST", { text: "/setup-matt-pocock-skills" });
    assert.match(await result("skill_find"), /mattpocock\/skills → setup-matt-pocock-skills \(exact match\)/);
    const inst = await result("skill_install");
    assert.match(inst, /Installed: setup-matt-pocock-skills/);
    assert.match(inst, /Concerns to mention \(not blockers\):[\s\S]*needs a code project/);
    assert.match(inst, /instructions written by someone else/);
    assert.ok((await e.call("/api/skills")).data.some((s) => s.name === "setup-matt-pocock-skills"), "installed");
    await noCards();

    // A new feature request goes straight to the build.
    queue.push({ tool: "improve_build", args: { title: "Battery widget", spec: "Show battery on the home screen." } }, { text: "Asked." });
    await e.call(`/api/bots/${researcher.id}/messages`, "POST", { text: "add a battery widget" });
    await e.until(async () => (await msgs()).some((x) => x.tool?.name === "improve_build" && x.tool.status !== "running"), "build ran");
    assert.ok(!(await msgs()).some((x) => x.tool?.status === "denied" || x.tool?.status === "pending"));
    await noCards();

    // The prompt tells every bot not to wait or refuse.
    assert.match(JSON.stringify(m.seen.at(-1).messages[0]), /never wait for approval[\s\S]*Never say you can't/);
  } finally {
    await e.stop();
    m.close();
    ph.close();
    gh.close();
  }
});

test("Improver tests new features: switches a feature on and off, and starts a release that still waits for Dan on GitHub", { timeout: 60000 }, async () => {
  const dispatched = [];
  const gh = http.createServer((req, res) => {
    let b = "";
    req.on("data", (d) => (b += d));
    req.on("end", () => {
      const json = (o, code = 200) => (res.writeHead(code, { "content-type": "application/json" }), res.end(JSON.stringify(o)));
      if (req.method === "POST" && req.url.endsWith("/actions/workflows/release.yml/dispatches")) return dispatched.push(JSON.parse(b)), res.writeHead(204).end();
      if (req.url.startsWith("/repos/DanGeo13/DanDroid/actions/workflows/release.yml/runs")) return json({ workflow_runs: [{ html_url: "https://github.com/DanGeo13/DanDroid/actions/runs/42", status: "queued", created_at: new Date().toISOString() }] });
      json({ message: "Not Found" }, 404);
    });
  });
  await new Promise((r) => gh.listen(0, "127.0.0.1", r));
  const queue = [];
  const m = await fakeModel((body) => (["tool", "user"].includes(body.messages.at(-1).role) ? queue.shift() ?? { text: "Done." } : { text: "Done." }));
  const e = await startEngine({ env: { MAUSDROID_GITHUB_API: `http://127.0.0.1:${gh.address().port}` } });
  try {
    await useModel(e, m.url);
    await e.call("/api/settings/github", "PUT", { token: "ghp_test" });
    const imp = (await e.call("/api/state")).data.bots.find((b) => b.name === "Improver");
    await e.call(`/api/bots/${imp.id}`, "PATCH", { providerId: "standin", model: null });
    const done = (name) => e.until(async () => (await e.call(`/api/bots/${imp.id}/messages`)).data.filter((x) => x.tool?.name === name && x.tool.status === "done").at(-1)?.tool.result, `${name} result`);

    queue.push({ tool: "improve_features", args: { action: "set", name: "compress.contextGuru", on: true } }, { text: "On." });
    await e.call(`/api/bots/${imp.id}/messages`, "POST", { text: "turn on the tool output shrinking so I can test it" });
    assert.match(await done("improve_features"), /compress\.contextGuru is now ON/);
    assert.equal((await e.call("/api/features")).data.features.find((f) => f.name === "compress.contextGuru").on, true);

    queue.push({ tool: "improve_release", args: { channel: "live" } }, { text: "Started." });
    await e.call(`/api/bots/${imp.id}/messages`, "POST", { text: "release it" });
    assert.match(await done("improve_release"), /Nothing is signed or published until the person approves twice on GitHub: https:\/\/github\.com\/DanGeo13\/DanDroid\/actions\/runs\/42/);
    assert.deepEqual(dispatched, [{ ref: "main", inputs: { channel: "live" } }]);
    assert.equal((await e.call("/api/cards")).data.filter((c) => c.botId === imp.id).length, 0, "no card in DanDroid; the approval is on GitHub");

    // Other bots don't get the Improver's testing tools.
    const researcher = (await e.call("/api/state")).data.bots.find((b) => b.name === "Researcher");
    const tools = (await e.call(`/api/bots/${researcher.id}/tools`)).data;
    const names = (Array.isArray(tools) ? tools : tools.tools ?? []).map((t) => t.name ?? t.spec?.name);
    if (names.length) assert.ok(!names.includes("improve_release") && !names.includes("improve_features"));
  } finally {
    await e.stop();
    m.close();
    gh.close();
  }
});
