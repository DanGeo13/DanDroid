import { checkEnv, fakeEnv, recorder } from "./_program-env.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import { setTimeout as wait } from "node:timers/promises";
import { load } from "./_load.mjs";

test("ChatGPT model discovery, cache and failures", async t => {
  const dir = fs.mkdtempSync(os.tmpdir() + "/model-list-");
  t.after(async () => { await wait(250); fs.rmSync(dir, { recursive: true, force: true }); });
  const bin = dir + "/subs/bin";
  fs.mkdirSync(bin, { recursive: true });
  fs.writeFileSync(bin + "/codex", `#!${process.execPath}
const fs = require("node:fs");
const dir = ${JSON.stringify(dir)};
require(${JSON.stringify(recorder)})(dir + "/program.json");
fs.appendFileSync(dir + "/calls", process.pid + "\\n");
const mode = fs.readFileSync(dir + "/mode", "utf8");
if (process.argv[2] !== "app-server") process.exit(1);
const send = obj => fs.writeSync(1, JSON.stringify(obj) + "\\n");
let ready = false;
require("node:readline").createInterface({ input: fs.createReadStream(null, { fd: 0 }) }).on("line", line => {
  const { id, method, params } = JSON.parse(line);
  if (mode === "hang") return;
  if (method === "initialize" && id === 1 && params.clientInfo.name === "dandroid" && params.clientInfo.version) {
    fs.writeSync(1, "starting\\n");
    send({ method: "notice" });
    send({ id, result: {} });
  } else if (method === "initialized") ready = true;
  else if (ready && method === "model/list" && id === 2) {
    if (mode === "error") return send({ id, error: { code: -32601, message: "unknown method" } });
    if (params.cursor === "second") return send({ id, result: { data: [{ id: "model-b" }], nextCursor: null } });
    if (Object.keys(params).length) process.exit(1);
    send({ id, result: { data: [{ id: "model-a", displayName: "A", description: "First",
      supportedReasoningEfforts: [{ reasoningEffort: "custom", description: "Think" }],
      defaultReasoningEffort: "custom", inputModalities: ["text", "image"], isDefault: true },
      { id: "model-hidden", hidden: true }], nextCursor: "second" } });
  } else process.exit(1);
});
`, { mode: 0o755 });
  const mode = value => fs.writeFileSync(dir + "/mode", value);
  const calls = () => fs.readFileSync(dir + "/calls", "utf8").trim().split("\n");
  for (const [key, value] of Object.entries({ ...fakeEnv, MAUSDROID_DATA_DIR: dir, MAUSDROID_PORT: "8737" })) {
    const previous = process.env[key];
    process.env[key] = value;
    t.after(() => {
      if (previous === undefined) delete process.env[key];
      else process.env[key] = previous;
    });
  }
  const { modelList, modelListStatus, supportsEffort } = await load("src/routing/model-list.ts");
  const get = async (refresh = false) => {
    const models = await modelList(refresh);
    const status = modelListStatus();
    assert.deepEqual(models, status.models);
    const { failedAt, ...rest } = status;
    if (status.error) assert.ok(failedAt);
    return rest;
  };
  assert.equal(supportsEffort("model-a", "custom"), false);
  assert.deepEqual(await get(), { models: [], error: "ChatGPT isn't signed in" });
  assert.equal(fs.existsSync(dir + "/calls"), false);
  const home = dir + "/subs/home/chatgpt/.codex";
  fs.mkdirSync(home, { recursive: true });
  fs.writeFileSync(home + "/auth.json", "{}");
  mode("ok");
  assert.ok((await get()).error);
  const first = await get(true);
  assert.ok(first.at, JSON.stringify(first));
  checkEnv(dir, 8737);
  assert.deepEqual(first.models, [
    { id: "model-a", name: "A", description: "First", defaultEffort: "custom",
      efforts: [{ effort: "custom", description: "Think" }], inputs: ["text", "image"], isDefault: true },
    { id: "model-b", name: "model-b", defaultEffort: undefined, description: "", efforts: [], inputs: [], isDefault: false },
  ]);
  assert.deepEqual(await get(), first);
  assert.equal(calls().length, 1);
  mode("error");
  assert.deepEqual(await get(true), { ...first, error: "This version of ChatGPT's program can't list models" });
  assert.equal(calls().length, 2);
  mode("hang");
  assert.deepEqual(await get(true), { ...first, error: "It took too long" });
  await wait(100);
  assert.equal(calls().length, 3);
  assert.throws(() => process.kill(Number(calls().at(-1)), 0), { code: "ESRCH" });
  assert.equal(supportsEffort("model-a", "custom"), true);
  assert.equal(supportsEffort("model-a", "other"), false);
  assert.equal(supportsEffort("unknown", "custom"), false);
});
