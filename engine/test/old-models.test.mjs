import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { load } from "./_load.mjs";

async function fixture(t, platform = "android") {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "old-models-"));
  const data = path.join(root, "engine-data");
  const folder = path.join(root, "models");
  fs.mkdirSync(data);
  const env = { MAUSDROID_DATA_DIR: data, MAUSDROID_PLATFORM: platform };
  for (const [key, value] of Object.entries(env)) {
    const previous = process.env[key];
    process.env[key] = value;
    t.after(() => {
      if (previous === undefined) delete process.env[key];
      else process.env[key] = previous;
    });
  }
  t.after(async () => {
    await delay(250); // Let the store finish its batched writes.
    fs.rmSync(root, { recursive: true, force: true });
  });
  return { data, folder, ...await load("src/old-models.ts") };
}

const empty = { files: [], bytes: 0 };

test("only direct regular model files are counted, deleted and logged together", async t => {
  const { data, folder, oldModelFiles, deleteOldModelFiles } = await fixture(t);
  const file = name => path.join(folder, name);
  fs.mkdirSync(file("nested.gguf"), { recursive: true });
  fs.writeFileSync(file("nested.gguf/c.gguf"), "keep");
  fs.writeFileSync(file("a.gguf"), "abc");
  fs.writeFileSync(file("b.gguf.part"), "de");
  fs.writeFileSync(file("notes.txt"), "keep");
  const outside = path.join(data, "outside.gguf");
  fs.writeFileSync(outside, "keep");
  fs.symlinkSync(outside, file("link.gguf"));
  const { files, bytes } = oldModelFiles();
  assert.equal(bytes, 5);
  assert.deepEqual(files.sort((a, b) => a.name.localeCompare(b.name)), [
    { name: "a.gguf", bytes: 3 }, { name: "b.gguf.part", bytes: 2 },
  ]);
  assert.deepEqual(deleteOldModelFiles(), { deleted: 2, freedBytes: 5 });
  assert.deepEqual(fs.readdirSync(folder).sort(), ["link.gguf", "nested.gguf", "notes.txt"]);
  assert.equal(fs.readFileSync(file("nested.gguf/c.gguf"), "utf8"), "keep");
  assert.equal(fs.readFileSync(outside, "utf8"), "keep");
  await delay(250);
  const log = JSON.parse(fs.readFileSync(path.join(data, "process-log.json"), "utf8"));
  assert.equal(log.length, 1);
  assert.equal(log[0].who, "you");
  assert.equal(log[0].why, "Freed space from the removed on-phone AI");
});

test("missing and linked folders are ignored, empty folder is removed", async t => {
  const { data, folder, oldModelFiles, deleteOldModelFiles } = await fixture(t);
  assert.deepEqual(oldModelFiles(), empty);
  fs.writeFileSync(path.join(data, "outside.gguf"), "keep");
  fs.symlinkSync(data, folder);
  assert.deepEqual(oldModelFiles(), empty);
  assert.equal(deleteOldModelFiles().deleted, 0);
  assert.ok(fs.lstatSync(folder).isSymbolicLink());
  fs.unlinkSync(folder);
  fs.mkdirSync(folder);
  fs.writeFileSync(path.join(folder, "A.GGUF.PART"), "x");
  assert.equal(deleteOldModelFiles().deleted, 1);
  assert.ok(!fs.existsSync(folder));
});

test("desktop ignores the folder", async t => {
  const { folder, oldModelFiles, deleteOldModelFiles } = await fixture(t, "desktop-dev");
  fs.mkdirSync(folder);
  fs.writeFileSync(path.join(folder, "a.gguf"), "keep");
  assert.deepEqual(oldModelFiles(), empty);
  assert.equal(deleteOldModelFiles().deleted, 0);
  assert.deepEqual(fs.readdirSync(folder), ["a.gguf"]);
});
