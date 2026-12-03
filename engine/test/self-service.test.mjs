// Any bot can change DanDroid when asked — install a skill, update, build a feature — and every such change from
// a bot other than Improver shows an approval card first, whatever that bot's approval setting is.
import { test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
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

test("any bot: update and skill install from chat, each behind an approval card even with approvals off", { timeout: 60000 }, async () => {
  const ph = await fakePhone();
  const queue = [];
  const m = await fakeModel((body) => {
    const last = body.messages.at(-1);
    if (last.role === "tool" || last.role === "user") return queue.shift() ?? { text: "Done." };
    return { text: "Done." };
  });
  const e = await startEngine({ env: { MAUSDROID_BRIDGE_URL: ph.url, MAUSDROID_BRIDGE_TOKEN: "x", MAUSDROID_INSTALL_POLL_MS: "100" } });
  try {
    await useModel(e, m.url);
    const st = (await e.call("/api/state")).data;
    const researcher = st.bots.find((b) => b.name === "Researcher");
    // Even a bot set to never ask must ask before changing DanDroid.
    await e.call(`/api/bots/${researcher.id}`, "PATCH", { approvalMode: "auto" });
    const msgs = async () => (await e.call(`/api/bots/${researcher.id}/messages`)).data;

    // Checking is free; installing asks, and then installs once the reply is done.
    queue.push({ tool: "app_update", args: {} }, { tool: "app_update", args: { install: true } }, { text: "Installing." });
    await e.call(`/api/bots/${researcher.id}/messages`, "POST", { text: "update yourself" });
    const card = await e.until(async () => (await e.call("/api/cards")).data.find((c) => c.botId === researcher.id), "approval card for the install");
    assert.match(card.title, /Install the waiting DanDroid update/);
    assert.match((await msgs()).find((x) => x.tool?.name === "app_update" && x.tool.status !== "pending")?.tool?.result ?? "", /0\.17\.32 is ready/);
    assert.equal(ph.st.applied, 0, "nothing installed before you approve");
    await e.call(`/api/cards/${card.id}`, "POST", { allow: true });
    await e.until(async () => ph.st.applied === 1, "installed after approval, once the bot finished", 15000);

    // Skill install: refused card = nothing installed, and the bot is told.
    queue.push({ tool: "skill_install", args: { repo: "mattpocock/skills", skills: ["setup-matt-pocock-skills"] } }, { text: "OK, not installed." });
    await e.call(`/api/bots/${researcher.id}/messages`, "POST", { text: "/setup-matt-pocock-skills" });
    const c2 = await e.until(async () => (await e.call("/api/cards")).data.find((c) => c.botId === researcher.id), "approval card for the skill");
    assert.match(c2.title, /Install skills setup-matt-pocock-skills from github\.com\/mattpocock\/skills \(instructions written by someone else\)/);
    await e.call(`/api/cards/${c2.id}`, "POST", { allow: false });
    await e.until(async () => (await msgs()).some((x) => x.tool?.name === "skill_install" && x.tool.status === "denied"), "denied");
    assert.ok(!(await e.call("/api/skills")).data.some?.((s) => s.name === "setup-matt-pocock-skills"));

    // A new feature request from an ordinary bot asks too.
    queue.push({ tool: "improve_build", args: { title: "Battery widget", spec: "Show battery on the home screen." } }, { text: "Asked." });
    await e.call(`/api/bots/${researcher.id}/messages`, "POST", { text: "add a battery widget" });
    const c3 = await e.until(async () => (await e.call("/api/cards")).data.find((c) => c.botId === researcher.id), "approval card for the build");
    assert.match(c3.title, /Change DanDroid: improve build/);
    await e.call(`/api/cards/${c3.id}`, "POST", { allow: false });
  } finally {
    await e.stop();
    m.close();
    ph.close();
  }
});
