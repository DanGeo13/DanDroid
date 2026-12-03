import { bridge, bridgeAvailable } from "./bridge.ts";
import { busyBots } from "./agent.ts";
import { anyLiveCall } from "./call-session.ts";

/**
 * Background update checks. The Android app only checks every 6 hours, so the engine asks it to check every
 * 15 minutes and installs a ready engine update straight away when nothing is happening (no bot working, no call).
 * Updates are still only accepted if they carry the DanDroid signature (the app checks that).
 */
const everyMs = () => Number(process.env.MAUSDROID_AUTO_UPDATE_MS ?? 15 * 60_000);
export const idle = () => busyBots().length === 0 && !anyLiveCall();

let running = false;
export async function checkAndInstall(): Promise<"not-android" | "busy" | "up-to-date" | "installing" | "waiting" | "error"> {
  if (!bridgeAvailable()) return "not-android";
  if (running) return "busy";
  running = true;
  try {
    const s = await bridge<{ state?: string; available?: string }>("/update/check", {}, 300_000).catch(() => null);
    if (!s) return "error";
    if (s.state !== "ready" || !s.available) return "up-to-date";
    if (!idle()) return "waiting";
    const r = await bridge<{ restarting?: boolean }>("/update/apply", {}, 60_000).catch(() => null);
    return r?.restarting ? "installing" : "waiting";
  } finally {
    running = false;
  }
}

let timer: ReturnType<typeof setInterval> | null = null;
export function startAutoUpdate() {
  if (timer || !bridgeAvailable()) return;
  timer = setInterval(() => void checkAndInstall().catch(() => {}), everyMs());
  (timer as any).unref?.();
}

/** What the phone knows about updates right now (asks it to check first). */
export async function checkNow(): Promise<{ state: string; available: string | null; engineVersion?: string; message?: string } | null> {
  if (!bridgeAvailable()) return null;
  const s = await bridge<{ state?: string; available?: string | null; engineVersion?: string; message?: string }>("/update/check", {}, 300_000).catch(() => null);
  return s ? { state: s.state ?? "unknown", available: s.available ?? null, engineVersion: s.engineVersion, message: s.message } : null;
}

let pendingInstall: Promise<string> | null = null;
/**
 * Installs a ready (signed) engine update as soon as nothing is happening: no bot working and no call — so the
 * bot that asked can finish its reply first. Gives up after maxMs. DanDroid restarts when it installs.
 */
export function installWhenIdle(maxMs = 10 * 60_000, pollMs = Number(process.env.MAUSDROID_INSTALL_POLL_MS ?? 2000)): Promise<string> {
  if (pendingInstall) return pendingInstall;
  pendingInstall = (async () => {
    const end = Date.now() + maxMs;
    // Let the asking bot's turn end first.
    await new Promise((r) => setTimeout(r, pollMs));
    while (Date.now() < end && !idle()) await new Promise((r) => setTimeout(r, pollMs));
    if (!idle()) return "still busy";
    const r = await bridge<{ restarting?: boolean }>("/update/apply", {}, 60_000).catch(() => null);
    return r?.restarting ? "installing" : "not installed";
  })().finally(() => (pendingInstall = null));
  return pendingInstall;
}
