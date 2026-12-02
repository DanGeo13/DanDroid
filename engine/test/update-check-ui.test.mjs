// Updates screen: Check now shows live status and installs straight away.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const src = readFileSync(new URL("../../ui/src/settings.tsx", import.meta.url), "utf8");
const section = src.slice(src.indexOf("<h2>Updates</h2>"), src.indexOf("<Versions"));

test("Check now installs automatically after a ready result", () => {
  const start = src.indexOf("const checkNow");
  const fn = src.slice(start, src.indexOf("const t = setInterval", start));
  assert.match(fn, /api\("update\/check"/);
  assert.match(fn, /st === "ready"[\s\S]*api\("update\/apply"/);
});

test("status texts exist", () => {
  for (const t of ["Checking for an update", "Downloading", "Installing", "You're up to date"]) assert.ok(src.includes(t), t);
});

test("status line is role=status, before the Check now button; errors use role=alert", () => {
  const status = section.indexOf('role="status"');
  assert.ok(status >= 0);
  assert.ok(status < section.indexOf("Check now"));
  assert.ok(section.includes('role="alert"'));
  assert.ok(section.indexOf("<h2>Updates</h2>") < status);
});
