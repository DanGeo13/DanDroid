import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { load } from "./_load.mjs";

process.env.MAUSDROID_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "md-world-"));
const { recallWorld, rememberWorld, worldOverview } = await load("src/intelligence/world.ts");

test("shared world memory keeps where facts came from and forgets stale ones", () => {
  rememberWorld("upcoming_bills", { source: "upcoming_bills", data: "x".repeat(4000), freshForMs: 60_000, verification: "verified", permissions: ["upcoming_bills"], uncertainties: [] });
  rememberWorld("weather_warnings", { source: "weather_warnings", data: "none", freshForMs: 1000, verification: "verified", permissions: [], uncertainties: [], retrievedAt: new Date(Date.now() - 5000).toISOString() });
  rememberWorld("web_search:abc", { source: "web_search", data: "result", freshForMs: 60_000, verification: "reported", permissions: [], uncertainties: ["may be stale"] });
  const bills = recallWorld(["upcoming_bills"]);
  assert.equal(bills.length, 1);
  assert.equal(bills[0].data.length, 1500, "large results are clipped");
  assert.equal(bills[0].verification, "verified");
  assert.ok(bills[0].retrievedAt);
  assert.deepEqual(recallWorld(["weather_warnings"]), [], "stale facts are fetched again, not reused");
  assert.equal(recallWorld(["web_search"])[0].key, "web_search:abc");
  const overview = worldOverview();
  assert.equal(overview.find((x) => x.key === "weather_warnings").fresh, false);
  assert.equal(overview.find((x) => x.key === "upcoming_bills").fresh, true);
});
