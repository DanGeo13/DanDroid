// The app is called DanDroid. Nothing the person can see should still say MausDroid.
// Internal names (the au.mausdroid package id, MAUSDROID_* settings, MausDroidShell,
// storage folders, the "mausdroid" MCP server) stay as they are so existing installs keep working.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

const root = new URL("../../", import.meta.url).pathname;
const read = (p) => fs.readFileSync(path.join(root, p), "utf8");

const walk = (dir) =>
  fs.readdirSync(path.join(root, dir), { withFileTypes: true }).flatMap((e) => {
    const rel = path.join(dir, e.name);
    return e.isDirectory() ? walk(rel) : /\.(ts|tsx|html|json)$/.test(e.name) ? [rel] : [];
  });

test("the page title and launcher label say DanDroid", () => {
  assert.match(read("ui/public/index.html"), /<title>DanDroid<\/title>/);
  const manifest = read("android/app/src/main/AndroidManifest.xml");
  assert.match(manifest, /<application[^>]*android:label="DanDroid"/s);
  assert.doesNotMatch(manifest, /android:label="[^"]*MausDroid/i);
});

test("the Settings screen names the app DanDroid", () => {
  const settings = read("ui/src/settings.tsx");
  assert.match(settings, /DanDroid reads notifications/);
  assert.match(settings, /DanDroid \(notifications you choose\)/);
});

test("no user-visible text still says MausDroid", () => {
  // Strip internal identifiers: env vars, bridge/global names, ids, folders, repo and relay names, paths.
  const internal = /MAUSDROID_[A-Z_]+|MausDroidShell|mausdroid[A-Za-z_]*|au\.mausdroid[\w.]*|\.mausdroid[\w-]*|mausdroid-[\w-]+|mausdroid\/[\w-]+|mcp__mausdroid\w*|x-mausdroid-via/gi;
  const leftovers = [];
  for (const f of [...walk("engine/src"), ...walk("ui/src"), "ui/public/index.html"]) {
    read(f).split("\n").forEach((line, i) => {
      // Only words written as the app's name: "MausDroid" / "Maus Droid" with a capital M.
      if (/\bMaus ?Droid\b/.test(line.replace(internal, ""))) leftovers.push(`${f}:${i + 1}: ${line.trim().slice(0, 120)}`);
    });
  }
  assert.deepEqual(leftovers, []);
});
