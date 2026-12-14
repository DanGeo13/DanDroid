import { collection } from "../store.ts";
import { clip, errorText, id, now } from "../util.ts";
import { complete } from "./llm.ts";
import { buildAuthoringPrompt, buildEditPrompt } from "./promptBuilder.ts";
import { validateWorkflow } from "./validator.ts";
import { describeWorkflow } from "./workflowEditor.ts";
import { changedSteps } from "./codegen.ts";
import { getWorkflow, loadVersion, saveVersion } from "./registry.ts";
import { relevantFacts } from "./facts.ts";
import { TOOLS } from "./tools.ts";
import type { ProposedTool, WorkflowJson } from "./types.ts";
import { listBots } from "../bots.ts";
import { requestNeed, settle } from "../approvals.ts";

const draftCards = new Map<string, string>(); // draft id -> card id

/**
 * Authoring (one AI call per new workflow, or per change):
 *   goal -> ONE AI call -> workflow JSON -> validator -> plain-words preview -> person approves -> codegen -> saved module.
 * Nothing runs until the person approves. Tools the AI wished it had go to the Proposed Tools queue;
 * they are never created automatically.
 */
export interface Draft {
  id: string;
  goal: string;
  json: WorkflowJson | null;
  errors: string[];
  preview: ReturnType<typeof describeWorkflow> | null;
  proposedTools: ProposedTool[];
  /** For changes to an existing workflow. */
  baseVersion?: number;
  diff?: ReturnType<typeof changedSteps>;
  cached: boolean;
  createdAt: string;
}
export interface ProposedToolItem extends ProposedTool {
  id: string;
  fromGoal: string;
  status: "pending" | "approved" | "rejected";
  createdAt: string;
}

const drafts = collection<Draft[]>("wf-drafts-authoring", []);
const proposed = collection<ProposedToolItem[]>("wf-proposed-tools", []);

export const listDrafts = () => drafts.get().slice().reverse();
export const listProposedTools = () => proposed.get().slice().reverse();

/** Pull the JSON object out of the AI's answer (tolerates code fences or a sentence around it). */
export function parseAnswer(text: string): { workflow: unknown; proposedTools: ProposedTool[] } {
  const t = text.replace(/```(?:json)?/g, "");
  const start = t.indexOf("{");
  const end = t.lastIndexOf("}");
  if (start < 0 || end <= start) throw new Error("The AI didn't return a workflow.");
  const o = JSON.parse(t.slice(start, end + 1));
  const wf = o && typeof o === "object" && "workflow" in o ? o.workflow : o;
  const tools = Array.isArray(o?.proposedTools) ? o.proposedTools : [];
  const proposedTools = tools
    .filter((p: any) => p && typeof p.name === "string" && /^[a-z][A-Za-z0-9]{2,40}$/.test(p.name) && !TOOLS[p.name])
    .slice(0, 5)
    .map((p: any) => ({ name: p.name, purpose: clip(String(p.purpose ?? ""), 200), inputs: p.inputs && typeof p.inputs === "object" ? Object.fromEntries(Object.entries(p.inputs).slice(0, 8).map(([k, v]) => [clip(k, 30), clip(String(v), 30)])) : undefined }));
  return { workflow: wf, proposedTools };
}

/** A clean draft also shows as a card (Approve / Deny) so it can be approved hands-free; the Goals screen shows it too. */
function offerApproval(d: Draft) {
  if (!d.json || d.errors.length || !d.preview) return;
  const bots = listBots();
  const owner = (bots.find((b) => b.pinned && !b.hidden) ?? bots[0])?.id ?? "";
  const { cardId, result } = requestNeed(owner, {
    kind: "approval",
    title: `${d.baseVersion ? "Update" : "New"} workflow: ${d.json.name}`,
    detail: [d.preview.sentence, d.proposedTools.length ? `Needs new tools first: ${d.proposedTools.map((p) => p.name).join(", ")}` : ""].filter(Boolean).join("\n"),
  });
  draftCards.set(d.id, cardId);
  void result.then((r) => {
    draftCards.delete(d.id);
    if (!r.allow || !drafts.get().some((x) => x.id === d.id)) return;
    try {
      approveDraft(d.id);
    } catch {
      /* stays on the Goals screen with its reason */
    }
  });
}

function keepDraft(d: Draft) {
  drafts.update((all) => {
    all.push(d);
    if (all.length > 30) all.splice(0, all.length - 30);
  });
  for (const p of d.proposedTools) {
    if (proposed.get().some((x) => x.name === p.name && x.status !== "rejected")) continue;
    proposed.update((all) => void all.push({ ...p, id: id("ptool"), fromGoal: clip(d.goal, 200), status: "pending", createdAt: now() }));
  }
  return d;
}

function makeDraft(goal: string, answer: string, cached: boolean, base?: WorkflowJson & { version: number }): Draft {
  let json: WorkflowJson | null = null;
  let errors: string[] = [];
  let proposedTools: ProposedTool[] = [];
  try {
    const parsed = parseAnswer(answer);
    proposedTools = parsed.proposedTools;
    const v = validateWorkflow(parsed.workflow);
    json = parsed.workflow as WorkflowJson;
    errors = v.errors;
    if (base && json && json.id !== base.id) errors.push(`A change must keep the id "${base.id}".`);
  } catch (e) {
    errors = [errorText(e)];
  }
  if (json && errors.length === 0 && !base && getWorkflow(json.id)) errors.push(`There's already a workflow called "${json.id}". Change that one instead.`);
  return {
    id: id("wfd"),
    goal: clip(goal, 500),
    json,
    errors,
    preview: json && typeof json === "object" ? safePreview(json) : null,
    proposedTools,
    baseVersion: base?.version,
    diff: base && json && !errors.length ? changedSteps(base, json) : undefined,
    cached,
    createdAt: now(),
  };
}
const safePreview = (j: WorkflowJson) => {
  try {
    return describeWorkflow(j);
  } catch {
    return null;
  }
};

/** A new workflow from a goal: one AI call (or a cached answer), then checks. Nothing is saved as runnable yet. */
export async function draftWorkflow(goal: string): Promise<Draft> {
  const g = String(goal ?? "").trim();
  if (g.length < 5) throw new Error("Describe the goal in a sentence.");
  const prompt = buildAuthoringPrompt(g, relevantFacts(g));
  const { text, cached } = await complete("author", prompt);
  const d = keepDraft(makeDraft(g, text, cached));
  offerApproval(d);
  return d;
}

/** A change to an existing workflow: one AI call with the current JSON; becomes the next version once approved. */
export async function draftChange(wfId: string, change: string): Promise<Draft> {
  const c = String(change ?? "").trim();
  if (c.length < 3) throw new Error("Say what should change.");
  const { json } = loadVersion(wfId);
  const { text, cached } = await complete("edit", buildEditPrompt(json, c, relevantFacts(`${json.name} ${c}`)));
  const d = keepDraft(makeDraft(c, text, cached, json));
  offerApproval(d);
  return d;
}

/** External review receives tool structure without the workflow's personal literals. */
export async function draftRepair(wfId: string, description: string, provider: "claude" | "chatgpt", evidence: unknown[]) {
  const { json } = loadVersion(wfId);
  const { isolatedSubscription } = await import("../agent.ts");
  const structure = json.steps.map((step, index) => ({
    index, tool: step.tool, fields: Object.keys(step.inputs), conditional: Boolean(step.runIf), approval: step.needsApproval === true,
  }));
  void provider; // Always ChatGPT now (Claude Code was removed in 0.17.87).
  const result = await isolatedSubscription("chatgpt", JSON.stringify({ description, structure, evidence }),
    "Independently investigate this DanDroid workflow. Propose only safe changes to the existing structure. Return JSON with a diagnosis string, optional stepOrder listing each step index exactly once, and optional extraApprovals listing step indexes. Do not request tools or invent inputs. Leave stepOrder absent unless the order is the root problem.",
    AbortSignal.timeout(75_000));
  const start = result.text.indexOf("{");
  const end = result.text.lastIndexOf("}");
  const plan = JSON.parse(result.text.slice(start, end + 1)) as { diagnosis?: unknown; stepOrder?: unknown; extraApprovals?: unknown };
  if (typeof plan.diagnosis !== "string" || !plan.diagnosis.trim()) throw new Error("The external reviewer did not return a diagnosis.");
  const indexes = structure.map(({ index }) => index);
  const order = plan.stepOrder ?? indexes;
  const approvals = plan.extraApprovals ?? [];
  if (!Array.isArray(order) || order.length !== indexes.length || new Set(order).size !== indexes.length ||
      !order.every((n) => indexes.includes(n)) || !Array.isArray(approvals) || !approvals.every((n) => indexes.includes(n))) {
    throw new Error("The repair plan does not match the available steps.");
  }
  const steps = order.map((index) => {
    const step = json.steps[index];
    return approvals.includes(index) ? { ...step, needsApproval: true } : step;
  });
  if (JSON.stringify(steps) === JSON.stringify(json.steps)) return { provider: result.provider, diagnosis: clip(plan.diagnosis, 500), draft: null };
  const draft = keepDraft(makeDraft("Repair after a supervised investigation", JSON.stringify({ ...json, steps }), false, json));
  offerApproval(draft);
  return { provider: result.provider, diagnosis: clip(plan.diagnosis, 500), draft };
}

/** The person approved the preview: generate the module and save it as the next version. */
export function approveDraft(draftId: string) {
  const d = drafts.get().find((x) => x.id === draftId);
  if (!d) throw new Error("That draft has gone.");
  if (!d.json || d.errors.length) throw new Error("This draft didn't pass the checks, so it can't be approved.");
  const recheck = validateWorkflow(d.json);
  if (!recheck.ok) throw new Error(recheck.errors[0]);
  const waiting = d.proposedTools.filter((p) => proposed.get().find((x) => x.name === p.name)?.status !== "approved" || !TOOLS[p.name]);
  if (waiting.some((p) => (d.json!.steps ?? []).some((s) => s.tool === p.name))) throw new Error("This workflow uses a tool that doesn't exist yet.");
  if (d.baseVersion !== undefined && getWorkflow(d.json.id)?.activeVersion !== d.baseVersion) throw new Error("The workflow changed since this draft was made. Ask for the change again.");
  const saved = saveVersion(d.json);
  drafts.update((all) => void all.splice(all.findIndex((x) => x.id === draftId), 1));
  closeCard(draftId, true);
  return saved;
}

/** The draft was decided on the Goals screen: close its card too. */
function closeCard(draftId: string, allow: boolean) {
  const cardId = draftCards.get(draftId);
  draftCards.delete(draftId);
  if (cardId) settle(cardId, { allow });
}

export function discardDraft(draftId: string) {
  closeCard(draftId, false);
  drafts.update((all) => {
    const i = all.findIndex((x) => x.id === draftId);
    if (i >= 0) all.splice(i, 1);
  });
}

/**
 * The person's decision on a proposed tool. Approving records it for a developer build (Improver);
 * it does NOT create code here. It becomes usable only once it's in the allow-list in a released update.
 */
export function decideProposedTool(itemId: string, approve: boolean) {
  const item = proposed.get().find((x) => x.id === itemId);
  if (!item || item.status !== "pending") throw new Error("That proposed tool isn't waiting for a decision.");
  proposed.update((all) => void (all.find((x) => x.id === itemId)!.status = approve ? "approved" : "rejected"));
  return proposed.get().find((x) => x.id === itemId)!;
}
