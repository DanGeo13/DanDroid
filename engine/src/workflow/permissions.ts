/**
 * The guard (no AI): every tool has a fixed permission level. The runner asks this file, and only this
 * file, whether a step may run by itself, needs the person's tap, or is never allowed.
 */

export type Risk = "low" | "medium" | "high";

export interface Permission {
  risk: Risk;
  autoApprove: boolean;
  /** The workflow's `permissions` must include this key for the tool to be used. */
  scope: string;
  /** Purchases: the largest amount allowed. 0 = never. */
  maxAmount?: number;
  /** A person must confirm in DanDroid AND in Android's own prompt (sign-in). */
  requiresUserConfirm?: boolean;
  /** Things this tool must never do; checked by the validator on step inputs. */
  forbidden?: string[];
}

export const PERMISSIONS: Record<string, Permission> = {
  readEmail: { risk: "low", autoApprove: true, scope: "readEmail" },
  extractFlight: { risk: "low", autoApprove: true, scope: "readEmail" },
  readCalendar: { risk: "low", autoApprove: true, scope: "readCalendar" },
  checkCalendarConflict: { risk: "low", autoApprove: true, scope: "readCalendar" },
  getFacts: { risk: "low", autoApprove: true, scope: "readMemory" },
  buildChecklist: { risk: "low", autoApprove: true, scope: "makeList" },
  saveList: { risk: "low", autoApprove: true, scope: "makeList" },
  notifyUser: { risk: "low", autoApprove: true, scope: "notify" },
  draftEmail: { risk: "medium", autoApprove: true, scope: "draftEmail" },
  readOrderPage: { risk: "medium", autoApprove: true, scope: "readLoggedInSite" },
  addCalendarEvent: { risk: "medium", autoApprove: false, scope: "writeCalendar" },
  sendEmail: { risk: "high", autoApprove: false, scope: "sendEmail" },
  purchase: { risk: "high", autoApprove: false, scope: "purchase", maxAmount: 0 },
  openLoggedInSite: {
    risk: "high",
    autoApprove: false,
    scope: "openLoggedInSite",
    requiresUserConfirm: true,
    forbidden: ["readPassword", "readOTP", "logCredentials", "sendCredentialsToLLM"],
  },
};

/** Input names no step may ever carry: credentials only live in Android / Google Password Manager. */
export const CREDENTIAL_WORDS = /pass(word|code|wd)?|otp|one.?time|2fa|totp|passkey|cookie|session|token|secret|cvv|card.?number|pin\b/i;

export type Decision = { action: "run" } | { action: "ask"; reason: string } | { action: "deny"; reason: string };

/** What the guard says about one step. `approvedAlready` = the person tapped Approve for this step of this run. */
export function decide(tool: string, inputs: Record<string, unknown>, step: { needsApproval?: boolean }): Decision {
  const p = PERMISSIONS[tool];
  if (!p) return { action: "deny", reason: `"${tool}" isn't an allowed tool.` };
  if (tool === "purchase") {
    const amount = Number(inputs.amount ?? 0);
    if (!(amount <= (p.maxAmount ?? 0)) || (p.maxAmount ?? 0) === 0) return { action: "deny", reason: "Purchases are blocked (limit $0)." };
  }
  if (!p.autoApprove || p.requiresUserConfirm || step.needsApproval) return { action: "ask", reason: `${tool} is ${p.risk} risk` };
  return { action: "run" };
}
