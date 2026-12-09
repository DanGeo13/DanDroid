/**
 * Who may think for DanDroid (requirements 32, 33 and 45).
 *
 * Two domains:
 *  - operational: everyday help (chat, routines, drafts, calls, summaries). With "Local AI only" on, only the phone's
 *    own AI or plain code may do this. An online AI is refused here, at the point the call would be made, so no path
 *    can quietly fall back to one.
 *  - development: building or reviewing DanDroid's own code (improvements, skill reviews). Claude Code and Codex
 *    belong here and stay allowed.
 *  "setup" is the connection check in Settings → AI, which only proves a sign-in works.
 *
 * Information services (web search, transport, weather) are not AI and are never limited by this.
 */
import type { ExecProvider } from "./activity.ts";
import { countUsage } from "./activity.ts";
import { settings } from "./settings.ts";
import type { ProviderConfig } from "./settings.ts";

export type Domain = "operational" | "development" | "setup";

export class PolicyBlocked extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PolicyBlocked";
  }
}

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
  if (domain === "development" && p.kind === "subscription") return p.subId === "chatgpt" ? "codex-dev" : "claude-dev";
  return "remote-ai";
}

/** "Local AI only" (Settings → AI). Off until switched on: the phone's AI must be working first. */
export const localOnly = () => settings().policy?.localOnly === true;

/** Turns "improvement" (applying a DanDroid change) are development; everything else a bot does is operational. */
export const domainForSource = (source: string | undefined): Domain => (source === "improvement" ? "development" : "operational");

export const BLOCKED_TEXT = "Local AI only is on, so DanDroid didn't send this to an online AI. Turn on the on-phone AI (Settings → AI → On-phone AI), or switch Local AI only off.";

/**
 * Checks a model call before it is made. Throws PolicyBlocked for an online AI doing operational work while
 * "Local AI only" is on. Every refusal is counted, so the Usage screen shows them.
 */
export function checkInference(p: ProviderConfig, domain: Domain): void {
  if (domain !== "operational" || !localOnly() || isLocalProvider(p)) return;
  countUsage("blocked");
  throw new PolicyBlocked(BLOCKED_TEXT);
}
