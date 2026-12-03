import { execFile } from "node:child_process";

/** Termux:API notifications and wake lock. Quietly does nothing outside Termux (and in tests). */
const off = () => process.env.TRACKER_NO_TERMUX === "1";
const run = (cmd, args) => new Promise((resolve) => execFile(cmd, args, { timeout: 15_000 }, (e) => resolve(!e)));

export function notify(title, content, id = "ww-tracker") {
  if (off()) return Promise.resolve(false);
  return run("termux-notification", ["--id", id, "--title", title, "--content", content, "--action", "termux-open-url http://127.0.0.1:8377/"]);
}

let held = 0;
/** Keep the phone awake while fn runs (termux-wake-lock), then release it. */
export async function withWakeLock(fn) {
  if (held++ === 0 && !off()) await run("termux-wake-lock", []);
  try {
    return await fn();
  } finally {
    if (--held === 0 && !off()) await run("termux-wake-unlock", []);
  }
}

export const openUrl = (url) => (off() ? Promise.resolve(false) : run("termux-open-url", [url]));
