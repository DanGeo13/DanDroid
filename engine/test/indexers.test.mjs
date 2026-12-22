// Engine 0.17.88: Torznab indexers kept in DanDroid (address + API key), and Prowlarr's indexers managed from
// DanDroid (a Prowlarr on another device, or Prowlarr inside DanDroid as an experiment). Uses a stand-in Prowlarr:
// no real indexers, searches or downloads.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { startEngine } from "./_engine.mjs";
import { fakeProwlarr } from "./fixtures/fake-prowlarr.mjs";

const KEY = "0123456789abcdef0123456789abcdef";
const FIXTURE = fileURLToPath(new URL("./fixtures/fake-prowlarr.mjs", import.meta.url));
// The engine is still saving: a temporary file can be renamed between listing and reading, so only a vanished file is skipped.
const allFiles = (dir) => fs.readdirSync(dir, { recursive: true }).flatMap((f) => { try { return [[f, fs.readFileSync(path.join(dir, f), "utf8")]]; } catch (e) { if (e.code === "ENOENT" || e.code === "EISDIR") return []; throw e; } });

test("your own Torznab list: add, test, switch off, change key and remove; the API key is never shown or saved in plain text", { timeout: 60000 }, async () => {
  const pr = await fakeProwlarr({ key: KEY });
  pr.indexers.push({ id: 1, name: "Example Public" });
  const e = await startEngine();
  try {
    // Bad addresses are refused with a plain reason.
    assert.match((await e.call("/api/indexers", "POST", { url: "ftp://x.example" })).data.error, /http/);
    assert.match((await e.call("/api/indexers", "POST", { url: `${pr.url}/1/api?apikey=${KEY}` })).data.error, /\?/);
    assert.match((await e.call("/api/indexers", "POST", { url: "http://alex:pw@x.example/1" })).data.error, /own box/);

    // A pasted feed link ending in /api is cut back to the address.
    const add = await e.call("/api/indexers", "POST", { name: "Public", url: `${pr.url}/1/api`, apiKey: KEY });
    assert.equal(add.status, 201);
    const ix = add.data;
    assert.equal(ix.url, `${pr.url}/1`);
    assert.equal((await e.call("/api/indexers", "POST", { url: `${pr.url}/1`, apiKey: KEY })).status, 400, "duplicate refused");

    const t = (await e.call(`/api/indexers/${ix.id}/test`, "POST")).data;
    assert.equal(t.ok, true, t.detail);
    assert.match(t.detail, /Prowlarr.*2 categories.*search available/);
    const listed = (await e.call("/api/indexers")).data.indexers;
    assert.equal(listed.length, 1);
    assert.equal(listed[0].hasKey, true);
    assert.equal(listed[0].lastTest.ok, true);
    assert.ok(!JSON.stringify(listed).includes(KEY), "the key never comes back");

    // Wrong key: the feed's own error, with no key in it.
    await e.call(`/api/indexers/${ix.id}`, "PUT", { apiKey: "wrong-key-abc" });
    const bad = (await e.call(`/api/indexers/${ix.id}/test`, "POST")).data;
    assert.equal(bad.ok, false);
    assert.match(bad.detail, /Invalid API Key/);
    assert.ok(!bad.detail.includes("wrong-key-abc"));
    // An empty key box keeps the saved key.
    await e.call(`/api/indexers/${ix.id}`, "PUT", { apiKey: KEY });
    await e.call(`/api/indexers/${ix.id}`, "PUT", { apiKey: "", enabled: false });
    const after = (await e.call("/api/indexers")).data.indexers[0];
    assert.equal(after.enabled, false);
    assert.equal((await e.call(`/api/indexers/${ix.id}/test`, "POST")).data.ok, true);

    // A feed that can't be reached.
    const gone = (await e.call("/api/indexers", "POST", { url: "http://127.0.0.1:9/7", apiKey: "k" })).data;
    const down = (await e.call(`/api/indexers/${gone.id}/test`, "POST")).data;
    assert.equal(down.ok, false);
    assert.match(down.detail, /Couldn't reach it/);

    // The key isn't in any of DanDroid's files in plain text.
    for (const [f, text] of allFiles(e.dir)) assert.ok(!text.includes(KEY), `key found in ${f}`);

    // Removing deletes the saved key too.
    assert.equal((await e.call(`/api/indexers/${ix.id}`, "DELETE")).status, 200);
    const again = (await e.call("/api/indexers", "POST", { url: `${pr.url}/1` })).data;
    assert.equal((await e.call("/api/indexers")).data.indexers.find((x) => x.id === again.id).hasKey, false);
    assert.equal((await e.call("/api/indexers/ix_nope", "DELETE")).status, 400);
  } finally {
    await e.stop();
    await pr.close();
  }
});

test("a Prowlarr on another device: connect, browse the catalogue, add, test, switch, save to your list and remove", { timeout: 60000 }, async () => {
  const pr = await fakeProwlarr({ key: KEY });
  const e = await startEngine();
  try {
    assert.match((await e.call("/api/prowlarr/indexers")).data.error, /Connect to Prowlarr first/);
    assert.match((await e.call("/api/prowlarr/connect", "POST", { url: pr.url, apiKey: "nope" })).data.error, /refused the API key/);
    const c = await e.call("/api/prowlarr/connect", "POST", { url: `${pr.url}/`, apiKey: KEY });
    assert.equal(c.status, 200, JSON.stringify(c.data));
    assert.deepEqual(c.data, { mode: "remote", url: pr.url, hasKey: true });

    // The catalogue, searchable.
    const cat = (await e.call("/api/prowlarr/catalogue?q=public")).data;
    assert.equal(cat.total, 3);
    assert.deepEqual(cat.items.map((x) => x.definition), ["examplepublic"]);
    const entry = (await e.call("/api/prowlarr/catalogue/examplepublic")).data;
    assert.equal(entry.needsLogin, false);
    assert.deepEqual(entry.fields.map((f) => f.name), ["baseUrl", "sort"], "hidden and info fields left out");

    // Indexers that sign in with a password: DanDroid never takes the password.
    const priv = (await e.call("/api/prowlarr/catalogue/exampleprivate")).data;
    assert.equal(priv.needsLogin, true);
    assert.ok(!priv.fields.some((f) => f.name === "password"));
    const refused = await e.call("/api/prowlarr/indexers", "POST", { definition: "exampleprivate", values: { username: "alex", password: "hunter2-example" } });
    assert.equal(refused.status, 400);
    assert.match(refused.data.error, /passwords|password or cookie/);
    assert.ok(!pr.received.some((b) => b.includes("hunter2-example")), "the password never reached Prowlarr");
    assert.equal((await e.call("/api/prowlarr/indexers", "POST", { definition: "exampleprivate", values: {} })).status, 400);

    // Test a new one first (Prowlarr's own reason when it fails), then add it.
    assert.match((await e.call("/api/prowlarr/indexers/test-new", "POST", { definition: "examplepublic", name: "Broken mirror" })).data.error, /Unable to connect to indexer/);
    assert.equal((await e.call("/api/prowlarr/indexers/test-new", "POST", { definition: "examplepublic", values: { baseUrl: "https://mirror.example/" } })).data.ok, true);
    const added = await e.call("/api/prowlarr/indexers", "POST", { definition: "examplepublic", values: { baseUrl: "https://mirror.example/" } });
    assert.equal(added.status, 201, JSON.stringify(added.data));
    const sent = pr.indexers[0];
    assert.equal(sent.appProfileId, 1, "a sync profile is filled in");
    assert.equal(sent.enable, true);
    assert.equal(sent.fields.find((f) => f.name === "baseUrl").value, "https://mirror.example/");
    // One with an API key field (allowed: that's what Torznab uses).
    assert.equal((await e.call("/api/prowlarr/indexers", "POST", { definition: "examplekeyed", values: { apiKey: "site-key-example" } })).status, 201);

    const list = (await e.call("/api/prowlarr/indexers")).data.indexers;
    assert.equal(list.length, 2);
    assert.deepEqual(list[0], { id: 1, name: "Example Public", definition: "examplepublic", protocol: "torrent", privacy: "public", enabled: true, torznab: `${pr.url}/1`, inMyList: false });
    assert.equal((await e.call("/api/prowlarr/indexers/1/test", "POST")).data.ok, true);
    await e.call("/api/prowlarr/indexers/1", "PUT", { enabled: false });
    assert.equal(pr.indexers[0].enable, false);
    assert.equal((await e.call("/api/prowlarr/indexers/abc/test", "POST")).status, 400);

    // Save to your list: through its Torznab feed, with Prowlarr's key; then it tests from your list.
    const saved = await e.call("/api/prowlarr/indexers/1/save", "POST");
    assert.equal(saved.status, 201, JSON.stringify(saved.data));
    assert.equal(saved.data.url, `${pr.url}/1`);
    assert.equal(saved.data.source, "prowlarr");
    assert.equal((await e.call(`/api/indexers/${saved.data.id}/test`, "POST")).data.ok, true);
    assert.equal((await e.call("/api/prowlarr/indexers")).data.indexers[0].inMyList, true);
    assert.match((await e.call("/api/prowlarr/indexers/1/save", "POST")).data.error, /already/);

    await e.call("/api/prowlarr/indexers/2", "DELETE");
    assert.deepEqual(pr.indexers.map((x) => x.id), [1]);
    for (const [f, text] of allFiles(e.dir)) assert.ok(!text.includes(KEY), `key found in ${f}`);

    await e.call("/api/prowlarr/disconnect", "POST");
    assert.deepEqual((await e.call("/api/prowlarr")).data.connection, { mode: null, hasKey: false });
  } finally {
    await e.stop();
    await pr.close();
  }
});

test("Prowlarr inside DanDroid: off by default; when on, DanDroid starts it (phone-only, own key) and manages it", { timeout: 60000 }, async () => {
  const e = await startEngine({
    env: { MAUSDROID_BRIDGE_TOKEN: "test", MausDroid_Test: "test", NODE_OPTIONS: "--no-warnings" },
  });
  try {
    const st = (await e.call("/api/prowlarr")).data.builtin;
    assert.equal(st.enabled, false);
    assert.equal(st.stage, "not-installed");
    assert.match((await e.call("/api/prowlarr/builtin/install", "POST")).data.error, /Optional features/);
    assert.match((await e.call("/api/prowlarr/builtin/start", "POST")).data.error, /Optional features/);

    await e.call("/api/features", "PUT", { name: "prowlarr.builtin", on: true });
    // A stand-in for the downloaded program (the real download is Prowlarr's ARM64 Linux build).
    const prog = path.join(e.dir, "prowlarr", "app", "Prowlarr", "Prowlarr");
    fs.mkdirSync(path.dirname(prog), { recursive: true });
    const namesFile = path.join(e.dir, "env-names.json");
    fs.writeFileSync(prog, `#!/usr/bin/env node
require("node:fs").writeFileSync(${JSON.stringify(namesFile)}, JSON.stringify(Object.keys(process.env)));
import(${JSON.stringify(FIXTURE)});
`, { mode: 0o755 });
    assert.equal((await e.call("/api/prowlarr")).data.builtin.stage, "installed");

    await e.call("/api/prowlarr/builtin/start", "POST");
    const running = await e.until(async () => {
      const b = (await e.call("/api/prowlarr")).data;
      return b.builtin.stage === "running" ? b : b.builtin.stage === "error" ? assert.fail(JSON.stringify(b.builtin)) : null;
    }, "Prowlarr running", 30000);
    assert.equal(running.connection.mode, "builtin");
    assert.equal(running.connection.url, running.builtin.url);
    assert.match(running.builtin.url, /^http:\/\/127\.0\.0\.1:\d+$/);

    const data = path.join(e.dir, "prowlarr", "data");
    const xml = fs.readFileSync(path.join(data, "config.xml"), "utf8");
    assert.match(xml, /<BindAddress>127\.0\.0\.1<\/BindAddress>/);
    assert.match(xml, /<ApiKey>[0-9a-f]{32}<\/ApiKey>/);
    assert.match(xml, /<UpdateMechanism>External<\/UpdateMechanism>/);
    const names = JSON.parse(fs.readFileSync(namesFile, "utf8"));
    assert.deepEqual(names.filter(name => /^MAUSDROID_/i.test(name)), []);
    assert.ok(!names.includes("NODE_OPTIONS"));
    assert.ok(names.includes("HTTPS_PROXY"));
    assert.ok(names.includes("HOME"));
    const how = JSON.parse(fs.readFileSync(path.join(data, "started-with.json"), "utf8"));
    assert.deepEqual(how.args, ["-nobrowser", `-data=${data}`]);
    assert.equal(how.invariant, "1");
    assert.equal(how.cwd, path.join(e.dir, "prowlarr", "work"));

    // Managed through the same screen.
    assert.equal((await e.call("/api/prowlarr/indexers", "POST", { definition: "examplepublic" })).status, 201);
    assert.equal((await e.call("/api/prowlarr/indexers")).data.indexers.length, 1);
    const saved = (await e.call("/api/prowlarr/indexers/1/save", "POST")).data;
    assert.equal((await e.call(`/api/indexers/${saved.id}/test`, "POST")).data.ok, true);

    // Stopping keeps it installed and its settings.
    const stopped = (await e.call("/api/prowlarr/builtin/stop", "POST")).data;
    assert.equal(stopped.stage, "installed");
    assert.equal((await e.call("/api/prowlarr")).data.connection.mode, null);
    await e.until(async () => {
      try {
        await fetch(`${running.builtin.url}/ping`);
        return false;
      } catch {
        return true;
      }
    }, "Prowlarr stopped", 10000);
    assert.ok(fs.existsSync(path.join(data, "config.xml")));

    // Removing deletes the program and its data; your own list is kept.
    assert.equal((await e.call("/api/prowlarr/builtin/uninstall", "POST")).data.stage, "not-installed");
    assert.ok(!fs.existsSync(prog) && !fs.existsSync(data), "program and its data are gone");
    assert.equal((await e.call("/api/indexers")).data.indexers.length, 1);
  } finally {
    await e.stop();
  }
});
