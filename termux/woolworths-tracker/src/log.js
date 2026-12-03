import fs from "node:fs";
import path from "node:path";
import { localDate } from "./config.js";
import { redact } from "./session.js";

/**
 * One JSON line per run in logs/<date>.log:
 * start_time, end_time, receipts_new, receipts_skipped_as_duplicates, prices_checked, prices_failed, errors, status.
 */
export function createRun(kind, logsDir, tz) {
  const stats = {
    kind,
    start_time: new Date().toISOString(),
    end_time: null,
    receipts_new: 0,
    receipts_skipped_as_duplicates: 0,
    prices_checked: 0,
    prices_failed: 0,
    variants_found: 0,
    errors: [],
    status: "running",
  };
  return {
    stats,
    error(id, message) {
      stats.errors.push({ id: String(id), error: redact(message) });
    },
    finish(status = stats.errors.length ? "finished_with_errors" : "ok") {
      stats.status = status;
      stats.end_time = new Date().toISOString();
      fs.mkdirSync(logsDir, { recursive: true });
      fs.appendFileSync(path.join(logsDir, `${localDate(new Date(), tz)}.log`), JSON.stringify(stats) + "\n");
      return stats;
    },
  };
}
