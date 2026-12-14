import { collection } from "../store.ts";
import { emit } from "../events.ts";
import { clip, now } from "../util.ts";
import { isolatedSubscription } from "../agent.ts";
import { prefs } from "../intelligence/lifecycle.ts";
import { listAudit } from "./auditLog.ts";
import { getWorkflow, loadVersion, recordReview, supervisionOf, suspendVersion, REVIEW_RUNS } from "./registry.ts";
import { pendingItems, resolveItem } from "./approvalQueue.ts";
import { getRun, listRuns } from "./runner.ts";
import { draftRepair } from "./authoring.ts";
import { TOOLS } from "./tools.ts";

type Reviewer = "claude" | "chatgpt";
const inReview = new Set<string>();
const attempts = collection<Record<string, { version: number; at: string; provider: Reviewer; status: "passed" | "needs-attention" }>>("wf-supervision-attempts", {});

const candidates = (wfId: string, version: number) =>
  listRuns(300).filter((run) => run.workflowId === wfId && run.version === version);

export function reviewStatus(wfId: string) {
  const wf = getWorkflow(wfId);
  if (!wf) return null;
  const state = supervisionOf(wf);
  if (!state) return null;
  const target = candidates(wfId, wf.activeVersion).find((run) =>
    run.supervised && run.status === "done" && !state.reviews.some((r) => r.runId === run.id));
  const latest = attempts.get()[wfId];
  return {
    completed: state.reviews.length, suspended: Boolean(state.suspendedAt),
    reviewRun: state.reviews.length < REVIEW_RUNS ? target?.id : undefined,
    ...(latest?.version === wf.activeVersion ? { latest } : {}),
  };
}

function shape(text: string): unknown {
  try {
    const body: unknown = JSON.parse(text);
    if (Array.isArray(body)) return { type: "array", count: body.length };
    if (body !== null && typeof body === "object") return { type: "object", types: Object.values(body).map((v) => Array.isArray(v) ? "array" : typeof v) };
    return { type: body === null ? "null" : typeof body };
  } catch {
    return { type: text ? "truncated" : "unavailable" };
  }
}

const evidence = (runId: string) => listAudit(2000).filter((row) => row.runId === runId).reverse().map((row) => ({
  tool: row.tool === "supervision" || Object.hasOwn(TOOLS, row.tool) ? row.tool : "unrecognised tool",
  input: shape(row.input), output: shape(row.output), outcome: row.approvedBy, verification: row.verification ?? "no state change",
}));

/** ChatGPT reviews (Claude Code was removed in 0.17.87: an old "claude" choice also means ChatGPT). */
function reviewer(value: unknown): "chatgpt" {
  if (value !== "claude" && value !== "chatgpt") throw new Error("Choose your ChatGPT subscription.");
  if (prefs().external === "blocked") throw new Error("External inference is blocked in specialist settings.");
  return "chatgpt";
}

export async function superviseRun(wfId: string, runId: string, external: unknown) {
  const provider = reviewer(external);
  const wf = getWorkflow(wfId);
  const run = getRun(runId);
  const state = wf ? supervisionOf(wf) : undefined;
  if (!wf || !run || run.workflowId !== wfId || run.version !== wf.activeVersion || run.status !== "done" || !run.supervised ||
      !state || state.suspendedAt || state.reviews.length >= REVIEW_RUNS || state.reviews.some((r) => r.runId === runId)) throw new Error("Choose an unreviewed successful supervised run of the active version.");
  if (inReview.has(wfId)) throw new Error("A review is already running.");
  const steps = evidence(runId);
  if (!steps.some((row) => row.outcome === "auto" || row.outcome === "person") ||
      steps.some((row) => ["failed", "blocked", "denied"].includes(row.outcome) || row.verification === "mismatch")) {
    throw new Error("The recorded run has no successful step evidence or has an unresolved error.");
  }
  inReview.add(wfId);
  const note = (status: "passed" | "needs-attention") => {
    attempts.update((all) => void (all[wfId] = { version: run.version, at: now(), provider, status }));
    emit("workflow.review", { workflowId: wfId, status, provider });
  };
  try {
    const definition = loadVersion(wfId).json;
    const { text } = await isolatedSubscription(provider, JSON.stringify({
      stepCount: definition.steps.length, triggerType: definition.trigger.type, runtimeStatus: run.status, steps,
    }), "Review this redacted DanDroid workflow run. Assess input and output structure, execution, outcomes, errors, edge cases, permissions, security and unintended effects. Report PASS only if the available evidence supports a successful supervised execution. Report INSUFFICIENT when real-world effects cannot be checked from the evidence. Return JSON with verdict (PASS, FAIL or INSUFFICIENT) and a short summary. Use only the data supplied.",
    AbortSignal.timeout(75_000));
    let parsed: { verdict?: string; summary?: unknown };
    try { parsed = JSON.parse(text.replace(/^\x60\x60\x60(?:json)?\s*|\s*\x60\x60\x60$/g, "")); }
    catch { throw new Error("The external review did not return a valid verdict."); }
    if (parsed.verdict !== "PASS" || typeof parsed.summary !== "string" || !parsed.summary.trim()) {
      throw new Error("The external reviewer did not verify this run. Autonomous execution remains paused.");
    }
    recordReview(wfId, run.version, { runId, provider, at: now() });
    note("passed");
    return { supervision: reviewStatus(wfId), provider, summary: clip(parsed.summary, 500) };
  } catch (e) {
    note("needs-attention");
    throw e;
  } finally {
    inReview.delete(wfId);
  }
}

export function reportFailure(wfId: string) {
  const wf = getWorkflow(wfId);
  if (!wf) throw new Error("The workflow no longer exists.");
  suspendVersion(wfId, wf.activeVersion);
  const running = new Set(candidates(wfId, wf.activeVersion).map((run) => run.id));
  for (const pending of pendingItems()) if (running.has(pending.runId)) resolveItem(pending.id, "denied");
  return reviewStatus(wfId);
}

export async function investigateFailure(wfId: string, description: string, external: unknown) {
  const provider = reviewer(external);
  const wf = getWorkflow(wfId);
  const current = wf ? supervisionOf(wf) : undefined;
  if (!wf || !current?.suspendedAt) throw new Error("Report the workflow failure first.");
  const latest = candidates(wfId, wf.activeVersion)[0];
  return draftRepair(wfId, clip(description, 500), provider, latest ? evidence(latest.id) : []);
}

export async function reviewAutomatically(wfId: string, runId: string) {
  const { workflowReviewer, external } = prefs();
  if (!workflowReviewer || external === "blocked") return;
  try { await superviseRun(wfId, runId, workflowReviewer); } catch { /* The run stays uncredited and can be reviewed in Goals. */ }
}
