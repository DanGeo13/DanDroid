// Approvals from any bot can be acted on from every screen, and a card in a long chat is never squeezed.
import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";

const read = (p) => fs.readFileSync(new URL(`../../${p}`, import.meta.url), "utf8");

test("approval tray: any bot's card on every screen, with Approve and Deny; hidden only in that bot's chat", () => {
  const main = read("ui/src/main.tsx");
  const chat = read("ui/src/chat.tsx");
  const css = read("ui/public/app.css");
  assert.match(main, /function ApprovalTray\(/);
  assert.match(main, /<ApprovalTray cards=\{cards\} bots=\{bots\} hideBotId=\{view\.kind === "chat" \? view\.botId : undefined\}/, "rendered for every view, hidden only in the asking bot's chat");
  assert.match(main, /needs your OK/);
  assert.match(chat, />\s*Approve\s*</);
  assert.match(chat, />\s*Deny\s*</);
  assert.match(css, /\.approval-tray \{ position: fixed;/);
  assert.match(css, /\.messages > \* \{ flex-shrink: 0; \}/, "cards in the chat are never squeezed (that hid the buttons)");
});
