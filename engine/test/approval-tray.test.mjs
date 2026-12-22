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
  assert.match(main, /view\.kind !== "foryou" && <ApprovalTray cards=\{cards\} bots=\{bots\} hideBotId=\{activeId\}/, "rendered for every view, except For you (which shows the cards itself) and the asking bot's chat");
  assert.match(main, /const activeId = showingChat\(view, mainId\.current\)/);
  assert.match(read("ui/src/foryou.tsx"), /cards\.map\(\(card\) => [\s\S]*?<CardView card=\{card\}/, "For you shows every waiting card");
  assert.match(main, /needs your OK/);
  assert.match(chat, />\s*Approve\s*</);
  assert.match(chat, />\s*Deny\s*</);
  assert.match(css, /\.approval-tray \{ position: fixed;/);
  assert.match(css, /\.messages > \* \{ flex-shrink: 0; \}/, "cards in the chat are never squeezed (that hid the buttons)");
});
