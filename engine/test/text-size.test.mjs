// The text-size setting scales the root font size (html). No other rule may set font-size on html, or the setting
// silently stops working (it did after the redesign: "Now: 130%" but nothing got bigger).
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

const css = fs.readFileSync(new URL("../../ui/public/app.css", import.meta.url), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");

test("only the text-size rule sets the root font size", () => {
  const rules = [...css.matchAll(/([^{}]+)\{([^}]*)\}/g)]
    .filter(([, sel, body]) => sel.split(",").some((s) => /^\s*(html|:root)\s*$/.test(s)) && /(^|;)\s*font-size\s*:/.test(body))
    .map(([, , body]) => body.trim());
  assert.deepEqual(rules, ["font-size: calc(16px * var(--scale, 1));"]);
});
