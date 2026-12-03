/**
 * Support / rollback: turn every update-plan feature flag off, restoring DanDroid's pre-update behaviour.
 * The usage ledger is left alone (it only records numbers).
 *
 * On the phone, the easy ways are Settings → AI → Token savings → "Turn all off", or POST /api/features/disable-all.
 * This script is for a copy of the engine's data folder (a developer machine, or a backup):
 *   node --experimental-strip-types scripts/disable-all-features.ts <data-dir>
 * Restart the engine afterwards.
 */
import fs from "node:fs";
import path from "node:path";

const dir = process.argv[2] ?? process.env.MAUSDROID_DATA_DIR;
if (!dir || !fs.existsSync(dir)) {
  console.error("Usage: node --experimental-strip-types scripts/disable-all-features.ts <engine data folder>");
  process.exit(1);
}
const file = path.join(dir, "features.json");
const tmp = `${file}.tmp`;
fs.writeFileSync(tmp, JSON.stringify({ flags: {}, cacheTTLSeconds: 300 }));
fs.renameSync(tmp, file);
console.log(`All update-plan features are off (${file}). Restart the engine.`);
