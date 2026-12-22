import type { ExecProvider } from "./activity.ts";
import type { ProviderConfig } from "./settings.ts";

export type Domain = "operational" | "development" | "setup";

/** On this phone or on your own network (another of your devices): no outside AI company sees the request. */
export function isOwnDevice(baseUrl: string | undefined): boolean {
  if (!baseUrl) return false;
  let h: string;
  try {
    h = new URL(baseUrl).hostname.toLowerCase().replace(/^\[|\]$/g, "");
  } catch {
    return false;
  }
  if (h === "localhost" || h === "::1" || /^127\./.test(h)) return true;
  if (/^10\./.test(h) || /^192\.168\./.test(h) || /^172\.(1[6-9]|2\d|3[01])\./.test(h)) return true;
  // Tailscale addresses and names: the person's own devices.
  if (/^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(h) || h.endsWith(".ts.net")) return true;
  return false;
}

export function isLocalProvider(p: ProviderConfig): boolean {
  return p.kind !== "subscription" && isOwnDevice(p.baseUrl);
}

/** The provider class recorded for a model call in a domain. */
export function providerClass(p: ProviderConfig, domain: Domain): ExecProvider {
  if (isLocalProvider(p)) return "local-model";
  if (domain === "development" && p.kind === "subscription") return "codex-dev";
  return "remote-ai";
}

/** Turns "improvement" (applying a DanDroid change) are development; everything else a bot does is operational. */
export const domainForSource = (source: string | undefined): Domain => (source === "improvement" ? "development" : "operational");
