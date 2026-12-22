// Counting uses: a rolling week, older days dropped, plain words from the action's name.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { load } from "./_load.mjs";
process.env.MAUSDROID_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "md-uses-"));
const m = await load("test/_app-uses-entry.ts");

test("a rolling week, and plain words", () => {
  const at = (d) => new Date(2026, 11, d, 12);
  for (const d of [1, 9, 10, 16]) m.recordUse("GMAIL_FETCH_EMAILS", true, "", at(d));
  assert.equal(m.usesThisWeek(at(16)).GMAIL_FETCH_EMAILS.ok, 2, "10 to 16 December");
  assert.equal(m.usesThisWeek(at(16)).GMAIL_FETCH_EMAILS.last, at(16).toISOString());
  const w = (s, a) => m.inWords(s, a);
  assert.equal(w("GMAIL_SEND_DRAFT", "gmail"), "Sent emails");
  assert.equal(w("GMAIL_CREATE_EMAIL_DRAFT", "gmail"), "Drafted emails");
  assert.equal(w("GOOGLECALENDAR_DELETE_EVENT", "googlecalendar"), "Deleted events");
  assert.equal(w("GOOGLESHEETS_BATCH_GET", "googlesheets"), "Read spreadsheets");
  assert.equal(m.removesConnection({ toolkits: ["gmail"], reinitiate_all: false }), false);
  assert.equal(m.removesConnection({ toolkits: [{ name: "gmail", action: "remove" }] }), true);
  assert.equal(m.removesConnection({ remove_connection_ids: ["x"] }), true);
});
