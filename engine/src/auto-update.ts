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
