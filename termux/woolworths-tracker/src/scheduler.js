import fs from "node:fs";
import { pathToFileURL } from "node:url";
import { paths as getPaths, loadConfig, localParts } from "./config.js";
import { openDb, getMeta, setMeta } from "./db.js";
import { createRun } from "./log.js";
import { notify, withWakeLock } from "./notify.js";
import { SessionExpired } from "./session.js";
import { fetchReceipts, reparseAll } from "./fetch-receipts.js";
import { fetchPrices } from "./fetch-prices.js";
import { buildView } from "./build-view.js";
import { startDashboard } from "./dashboard.js";

/**
 * Receipts every 6 hours; prices every Wednesday 07:00 (catalogue day); the view is rebuilt after each.
 * Android can pause Termux while the phone sleeps and a cron time can be missed, so every 15 minutes
 * a catch-up check runs anything that's overdue.
 */

let queue = Promise.resolve();
const serial = (fn) => (queue = queue.then(fn, fn));

const sessionMtime = (p) => (fs.existsSync(p.session) ? String(fs.statSync(p.session).mtimeMs) : "missing");

export async function runJob(kind, { root, fetchImpl = fetch, now = () => new Date() } = {}) {
  const p = getPaths(root);
  const cfg = loadConfig(p.root);
  const db = openDb(p.db);
  const run = createRun(kind, p.logs, cfg.timezone);
  try {
    return await withWakeLock(async () => {
      if (kind === "receipts" || kind === "check-session") {
        // Signed out earlier and session.json hasn't changed since: don't call the site again.
        if (getMeta(db, "session_expired_mtime") === sessionMtime(p)) {
          run.error("session", "SESSION_EXPIRED (waiting for a fresh sign-in in Chrome and new values in data/session.json)");
          return run.finish("SESSION_EXPIRED");
        }
        await fetchReceipts({ db, paths: p, cfg, run, fetchImpl });
        setMeta(db, "session_expired_mtime", null);
        setMeta(db, "last_receipts_run", now().toISOString());
        await fetchPrices({ db, cfg, run, fetchImpl, onlyFailed: true, maxAttempts: 5, now: now() }); // retry only items that failed
      } else if (kind === "prices") {
        await fetchPrices({ db, cfg, run, fetchImpl, now: now() });
        setMeta(db, "last_prices_run", now().toISOString());
      } else if (kind === "reparse") {
        run.stats.receipts_new = reparseAll({ db, paths: p });
      } else if (kind !== "view") throw new Error(`unknown job ${kind}`);
      buildView({ db, cfg, now: now() });
      const s = run.finish();
      if (kind === "receipts" && (s.receipts_new || s.errors.length)) await notify("Woolworths receipts", `${s.receipts_new} new receipt(s)${s.errors.length ? `, ${s.errors.length} problem(s): see logs` : ""}`);
      if (kind === "prices") await notify("Woolworths prices", `${s.prices_checked} checked, ${s.prices_failed} failed${s.variants_found ? `, ${s.variants_found} other-brand specials` : ""}. Open the list.`);
      return s;
    });
  } catch (e) {
    if (e instanceof SessionExpired) {
      setMeta(db, "session_expired_mtime", sessionMtime(p));
      run.error("session", `SESSION_EXPIRED: ${e.message}`);
      const s = run.finish("SESSION_EXPIRED");
      await notify("Woolworths: sign in again", "Everyday Rewards signed you out. Sign in once in Chrome, then copy fresh values into data/session.json (see README). Nothing was retried.", "ww-tracker-session");
      return s;
    }
    run.error(kind, e.message);
    const s = run.finish("failed");
    await notify(`Woolworths ${kind} failed`, String(e.message).slice(0, 120));
    return s;
  } finally {
    db.close();
  }
}

/** Is a Wednesday-07:00 snapshot overdue? (Last Wednesday 07:00 has passed and no run since.) */
export function pricesDue(lastRunIso, now, tz) {
  const lp = localParts(now, tz);
  let back = (lp.weekday - 3 + 7) % 7;
  if (back === 0 && lp.hour < 7) back = 7;
  const boundary = new Date(Date.parse(`${lp.date}T00:00:00Z`) - back * 86_400_000).toISOString().slice(0, 10);
  if (!lastRunIso) return true;
  const last = localParts(new Date(lastRunIso), tz);
  return last.date < boundary || (last.date === boundary && last.hour < 7);
}
export const receiptsDue = (lastRunIso, now) => !lastRunIso || now - Date.parse(lastRunIso) >= 6 * 3_600_000 - 60_000;

function catchUp(p, cfg) {
  const db = openDb(p.db);
  const lastR = getMeta(db, "last_receipts_run");
  const lastP = getMeta(db, "last_prices_run");
  db.close();
  if (receiptsDue(lastR, Date.now())) serial(() => runJob("receipts", { root: p.root }));
  if (pricesDue(lastP, new Date(), cfg.timezone)) serial(() => runJob("prices", { root: p.root }));
}

async function main() {
  const p = getPaths();
  const cfg = loadConfig(p.root);
  const once = process.argv.indexOf("--once");
  if (once > 0) {
    const s = await runJob(process.argv[once + 1] ?? "view", { root: p.root });
    console.log(JSON.stringify(s, null, 2));
    process.exitCode = s.status === "ok" ? 0 : 1;
    return;
  }
  // One scheduler at a time (Termux:Boot and a manual start could both try).
  fs.mkdirSync(p.data, { recursive: true });
  if (fs.existsSync(p.pid)) {
    const old = Number(fs.readFileSync(p.pid, "utf8"));
    try {
      if (old && old !== process.pid) {
        process.kill(old, 0);
        console.log(`Already running (pid ${old}).`);
        return;
      }
    } catch {
      /* stale pid file */
    }
  }
  fs.writeFileSync(p.pid, String(process.pid));
  const { default: cron } = await import("node-cron");
  cron.schedule(cfg.schedule.receipts, () => serial(() => runJob("receipts", { root: p.root })), { timezone: cfg.timezone });
  cron.schedule(cfg.schedule.prices, () => serial(() => runJob("prices", { root: p.root })), { timezone: cfg.timezone });
  setInterval(() => catchUp(p, cfg), 15 * 60_000);
  catchUp(p, cfg);
  startDashboard({ dbFile: p.db });
  console.log(`Woolworths tracker running. Dashboard: http://${cfg.dashboard.host}:${cfg.dashboard.port}/`);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) main();
