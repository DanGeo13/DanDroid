// Reply Desk: the visible Send button on email cards. The screen is checked from its source
// (no real email is sent); the approval rule itself is tested in reply-desk.test.mjs.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const src = readFileSync(new URL("../../ui/src/reply.tsx", import.meta.url), "utf8");
const css = readFileSync(new URL("../../ui/public/app.css", import.meta.url), "utf8");
const sendBlock = src.slice(src.indexOf('it.source?.kind === "email" && text.trim() ?'), src.indexOf("{review ? ("));
const reviewBlock = src.slice(src.indexOf("{review ? ("), src.indexOf('<div class="reply-buttons">\n            {!compact'));
const sendCalls = src.split('api(`replies/${id}/send`').length - 1;

test("an email card with a draft shows a Send button; no draft or other apps show none", () => {
  assert.match(sendBlock, /it\.source\?\.kind === "email" && text\.trim\(\)/);
  assert.match(sendBlock, /<button[^>]*class="btn reply-send"/);
  assert.match(sendBlock, /\n\s*Send\n/);
  assert.match(sendBlock, /: null\}/, "nothing is rendered without a draft");
  assert.doesNotMatch(src, /Review &amp; send/);
});

test("tapping Send only opens the confirm step with recipient, subject and full text", () => {
  assert.doesNotMatch(sendBlock, /replies\/\$\{id\}\/(send|approve)/);
  assert.match(sendBlock, /replies\/\$\{id\}\/preview/);
  for (const t of ["Send this reply?", "To:", "Subject:", "{review.body}"]) assert.ok(reviewBlock.includes(t), t);
});

test("only the confirm button sends, and Don't send / editing closes it without sending", () => {
  assert.equal(sendCalls, 1, "a single place sends");
  assert.ok(src.indexOf("/send`") > src.indexOf("Yes, send") - 600 && src.indexOf("/send`") < src.indexOf("Yes, send"));
  assert.match(reviewBlock, /Don’t send[\s\S]*$/);
  assert.match(reviewBlock, /onClick=\{\(\) => setReview\(null\)\}>\s*Don’t send/);
});

test("editing the text or recipient drops the review and approval, so Send asks again", () => {
  const edit = src.slice(src.indexOf("const edit ="), src.indexOf("const save ="));
  assert.equal((edit.match(/setApproved\(null\)/g) ?? []).length, 2);
  assert.equal((edit.match(/setReview\(null\)/g) ?? []).length, 2);
  // The approval is requested fresh from the confirm step, for the exact text shown.
  assert.match(reviewBlock, /replies\/\$\{id\}\/approve`, \{ body: \{ text: review\.text, to: review\.to \}/);
});

test("WhatsApp and copy cards keep their buttons", () => {
  for (const t of ["Open in WhatsApp", "Copy reply", "Open conversation"]) assert.ok(src.includes(t), t);
  assert.match(src, /it\.service === "whatsapp" \?/);
  assert.match(src, /svc\.reply === "copy" \|\| \(svc\.reply === "send" && it\.source\?\.kind !== "email"\)/);
});

test("the Send button is at least 48px tall", () => {
  const rule = /\.btn\.reply-send \{[^}]*min-height: (\d+(?:\.\d+)?)rem/.exec(css);
  assert.ok(rule && Number(rule[1]) * 16 >= 48);
});
