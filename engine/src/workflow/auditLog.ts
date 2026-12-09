import { collection } from "../store.ts";
import { clip, id, now } from "../util.ts";
import type { predictWorkflowStep, checkWorkflowEffect } from "./prediction.ts";
import { CREDENTIAL_WORDS } from "./permissions.ts";

/**
 * Every workflow action, in order: { time, goalId, step, tool, input, output, approvedBy }.
 * Shown on the Activity screen. Credentials can't get in: inputs and outputs are shortened and any field
 * whose name looks like a password, code, cookie or token is hidden. Sign-in steps record only
 * time, site, workflowId, userApproved and loginSucceeded.
 */
export type ApprovedBy = "auto" | "person" | "denied" | "blocked" | "skipped" | "failed" | "planned";
export interface AuditEntry {
  id: string;
  time: string;
  goalId: string;
  runId: string;
  step: string;
  tool: string;
  input: string;
  output: string;
  approvedBy: ApprovedBy;
  prediction?: ReturnType<typeof predictWorkflowStep>;
  verification?: ReturnType<typeof checkWorkflowEffect>;
}

const log = collection<AuditEntry[]>("wf-audit", []);

function redact(v: unknown, depth = 0): unknown {
  if (depth > 4) return "…";
  if (Array.isArray(v)) return v.slice(0, 20).map((x) => redact(x, depth + 1));
  if (v && typeof v === "object") return Object.fromEntries(Object.entries(v as Record<string, unknown>).map(([k, x]) => [k, CREDENTIAL_WORDS.test(k) ? "[hidden]" : redact(x, depth + 1)]));
  return typeof v === "string" ? clip(v, 300) : v;
}
const show = (v: unknown) => (v === undefined ? "" : clip(JSON.stringify(redact(v)) ?? "", 500));

export function audit(e: { goalId: string; runId: string; step: string; tool: string; input?: unknown; output?: unknown; approvedBy: ApprovedBy; prediction?: AuditEntry["prediction"]; verification?: AuditEntry["verification"] }): AuditEntry {
  let input = e.input;
  let output = e.output;
  if (e.tool === "openLoggedInSite") {
    // Only the site, the approval and whether the sign-in worked. Never anything about the login itself.
    const o = (output ?? {}) as { site?: string; loginSucceeded?: boolean };
    input = { site: (o.site ?? String((e.input as any)?.url ?? "").replace(/^https?:\/\//, "").split("/")[0]).replace(/^www\./, "") };
    output = { workflowId: e.goalId, userApproved: e.approvedBy === "person", loginSucceeded: o.loginSucceeded ?? null };
  }
  const entry: AuditEntry = { id: id("aud"), time: now(), goalId: e.goalId, runId: e.runId, step: e.step, tool: e.tool, input: show(input), output: show(output), approvedBy: e.approvedBy, prediction: e.prediction, verification: e.verification };
  log.update((all) => {
    all.push(entry);
    if (all.length > 2000) all.splice(0, all.length - 2000);
  });
  return entry;
}

export const listAudit = (limit = 200) => log.get().slice(-limit).reverse();
