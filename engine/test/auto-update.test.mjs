// The engine asks the phone app to check for updates every 15 minutes (shortened here) and installs a ready one
// when nothing is happening; nothing is applied when there is no update.
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import test from "node:test";
import { startEngine, wait } from "./_engine.mjs";

async function fakeBridge(st) {
  const server = http.createServer((req, res) => {
    let b = "";
    req.on("data", (d) => (b += d));
    req.on("end", () => {
      const body = b ? JSON.parse(b) : {};
      st.calls.push(req.url);
      const send = (o) => (res.writeHead(200, { "content-type": "application/json" }), res.end(JSON.stringify(o)));
      if (req.url === "/secret/encrypt") return send({ cipher: Buffer.from(body.plain).toString("base64") });
      if (req.url === "/secret/decrypt") return send({ plain: Buffer.from(body.cipher, "base64").toString() });
      if (req.url === "/update/check") return send(st.ready ? { state: "ready", available: "0.17.99" } : { state: "up to date" });
      if (req.url === "/update/apply") return send({ restarting: true });
      send({});
    });
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  return { url: `http://127.0.0.1:${server.address().port}`, close: () => server.close() };
}

test("auto update: checks often, installs a ready update when idle, does nothing when up to date", async (t) => {
  const st = { calls: [], ready: false };
  const br = await fakeBridge(st);
  const e = await startEngine({ env: { MAUSDROID_BRIDGE_URL: br.url, MAUSDROID_BRIDGE_TOKEN: "x", MAUSDROID_AUTO_UPDATE_MS: "400" } });
  t.after(async () => {
    await e.stop();
    br.close();
    fs.rmSync(e.dir, { recursive: true, force: true });
  });
  await e.until(async () => st.calls.filter((c) => c === "/update/check").length >= 2, "checks", 8000);
  assert.equal(st.calls.filter((c) => c === "/update/apply").length, 0, "nothing applied when up to date");
  st.ready = true;
  await e.until(async () => st.calls.includes("/update/apply"), "installs a ready update", 8000);
  await wait(100);
});
