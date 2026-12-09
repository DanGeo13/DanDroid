import vm from "node:vm";
import { collection } from "../store.ts";
import { clip, errorText, id, now } from "../util.ts";
import { localParts } from "../time.ts";
import { generate, hashOf } from "./codegen.ts";
import { loadVersion, getWorkflow, supervisionOf, suspendVersion, REVIEW_RUNS } from "./registry.ts";
import { TOOLS, isPause, type ToolCtx } from "./tools.ts";
import { decide } from "./permissions.ts";
import { audit } from "./auditLog.ts";
import { checkWorkflowEffect, predictWorkflowStep } from "./prediction.ts";
import { enqueue, onSettled, type QueueItem } from "./approvalQueue.ts";
import { addSummary } from "./facts.ts";
import { validateWorkflow } from "./validator.ts";
import { check, guardsOn, type ActionKind } from "../proactive/policy.ts";
import { linkDecision, recordResponse, type Source } from "../proactive/decisions.ts";
import { getDraft, editDraft } from "./tools.ts";

/**
 * Execution (every run, forever): trigger -> generated module -> tools -> Approval Queue.
 * No AI is called here. Before a module runs it's regenerated from its approved JSON and must match
 * byte for byte (and the approved hash); it then runs in an empty sandbox whose only names are the
 * allow-listed tools. A risky step pauses the run in the Approval Queue; the run is saved and carries on
 * after the person taps Approve, even after a restart. When a run finishes, a one-line summary is kept
 * and the step outputs are dropped.
 */
export interface Run {
  id: string;
  workflowId: string;
  version: number;
  status: "running" | "waiting" | "done" | "failed" | "denied";
  supervised?: boolean;
  stepIndex: number;
  outputs: Record<string, unknown>;
  approved: string[];
  answers: Record<string, string>;
  trigger: Record<string, unknown>;
  startedAt: string;
  endedAt?: string;
  waitingFor?: string;
  /** Held by quiet hours until this time (then it carries on by itself). */
  resumeAt?: string;
  /** Your edits to a step, made when you approved it. */
  edits?: Record<string, Record<string, string>>;
  summary?: string;
  error?: string;
}

// ---------------- Guard rails (features.proactive.codo) ----------------

/** What kind of action each acting tool is. Read-only tools aren't checked. */
const KIND_OF: Partial<Record<string, ActionKind>> = { notifyUser: "notify", saveList: "save", draftEmail: "draft", sendEmail: "send", addCalendarEvent: "calendar", openLoggedInSite: "sign-in", purchase: "purchase" };
/** Fields you can change before approving. */
const EDITABLE: Partial<Record<string, string[]>> = { sendEmail: ["to", "subject", "body"], addCalendarEvent: ["title", "start", "location"], notifyUser: ["title", "body"], saveList: ["title"], draftEmail: ["to", "subject"] };

const isManual = (t: Record<string, unknown>) => t.manual === true || typeof t.request === "string";
function sourceOf(t: Record<string, unknown>): Source {
  if (t.webhook !== undefined) return "webhook";
  if (t.fileName !== undefined) return "file";
  return "workflow";
}
function whyOf(t: Record<string, unknown>): string {
  if (typeof t.scheduledFor === "string") return `Scheduled for ${t.scheduledFor.replace("T", " ").slice(0, 16)}`;
  if (typeof t.subject === "string") return `Email from ${clip(String(t.from ?? "?"), 60)}: ${clip(t.subject, 80)}`;
  if (typeof t.start === "string" && typeof t.title === "string") return `Calendar: ${clip(t.title, 60)} at ${t.start.replace("T", " ").slice(0, 16)}`;
  if (t.webhook !== undefined) return "A webhook call";
  if (typeof t.fileName === "string") return `New file: ${clip(t.fileName, 80)}`;
  return "Started automatically";
}
function editableFor(tool: string, input: Record<string, unknown>): Record<string, string> | undefined {
  const fields = EDITABLE[tool];
  if (!fields) return undefined;
  if (tool === "sendEmail") {
    const d = getDraft(String(input.draftId ?? ""));
    return d ? { to: d.to, subject: d.subject, body: d.body } : undefined;
  }
  return Object.fromEntries(fields.map((f) => [f, typeof input[f] === "string" ? (input[f] as string) : ""]));
}

const runs = collection<Run[]>("wf-runs", []);
const save = (r: Run) =>
  runs.update((all) => {
    const i = all.findIndex((x) => x.id === r.id);
    if (i >= 0) all[i] = r;
    else all.push(r);
    if (all.length > 300) all.splice(0, all.length - 300);
  });
export const getRun = (runId: string) => runs.get().find((r) => r.id === runId);
export const listRuns = (limit = 50) => runs.get().slice(-limit).reverse();

// ---------------- Templates ----------------

function lookup(path: string, scope: Record<string, unknown>): unknown {
  return path.split(".").reduce<any>((o, k) => (o === null || o === undefined ? undefined : o[k]), scope);
}
export function resolve(v: unknown, scope: Record<string, unknown>): unknown {
  if (typeof v === "string") {
    const whole = /^\{\{\s*([\w.]+)\s*\}\}$/.exec(v);
    if (whole) return lookup(whole[1], scope);
    return v.replace(/\{\{\s*([\w.]+)\s*\}\}/g, (_m, p) => {
      const x = lookup(p, scope);
      return x === undefined || x === null ? "" : typeof x === "object" ? JSON.stringify(x) : String(x);
    });
  }
  if (Array.isArray(v)) return v.map((x) => resolve(x, scope));
  if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, resolve(x, scope)]));
  return v;
}
const truthy = (x: unknown) => Boolean(x) && !(Array.isArray(x) && !x.length);

// ---------------- Loading a module ----------------

type StepDef = { id: string; tool: string; needsApproval: boolean; runIf: string | null; inputs: Record<string, unknown>; call: (input: unknown, ctx: ToolCtx) => Promise<unknown> };
const cache = new Map<string, { steps: StepDef[]; run: (ctx: any) => Promise<unknown> }>();

/** Turns the generated ES module into a script for the sandbox (the import becomes the tools object). */
function toScript(code: string): string {
  const out = code
    .replace(/^import \{ ([\w, ]+) \} from '\.\.\/tools\/index\.js';$/m, "const { $1 } = __tools;")
    .replace(/^export const workflow = /m, "const workflow = __exports.workflow = ")
    .replace(/^export const steps = /m, "const steps = __exports.steps = ")
    .replace(/^export async function run\(ctx\) \{$/m, "__exports.run = async function run(ctx) {");
  if (/^\s*(import|export)\b/m.test(out)) throw new Error("The workflow module has an unexpected import or export.");
  return out;
}

export function loadModule(wfId: string, version?: number) {
  const { json, code, hash } = loadVersion(wfId, version);
  const key = `${wfId}@v${json.version}`;
  const hit = cache.get(key);
  if (hit) return { json, ...hit };
  const v = validateWorkflow(json);
  if (!v.ok) throw new Error(`${key} no longer passes the checks: ${v.errors[0]}`);
  if (generate(json) !== code || hashOf(code) !== hash) throw new Error(`${key} was changed after it was approved, so it won't run.`);
  const tools = Object.freeze(Object.fromEntries(Object.entries(TOOLS).map(([n, t]) => [n, (input: unknown, ctx: ToolCtx) => t.run(input, ctx)])));
  const sandbox = vm.createContext({ __tools: tools, __exports: {} }, { codeGeneration: { strings: false, wasm: false } });
  new vm.Script(toScript(code), { filename: `${key}.js` }).runInContext(sandbox, { timeout: 1000 });
  const ex = (sandbox as any).__exports;
  if (!Array.isArray(ex.steps) || typeof ex.run !== "function") throw new Error(`${key} is missing its steps.`);
  const mod = { steps: ex.steps as StepDef[], run: ex.run as (ctx: any) => Promise<unknown> };
  cache.set(key, mod);
  return { json, ...mod };
}

// ---------------- Running ----------------

let chain = Promise.resolve();
const serial = <T>(fn: () => Promise<T>) => {
  const p = chain.then(fn, fn);
  chain = p.then(() => undefined, () => undefined);
  return p;
};

export function startRun(wfId: string, trigger: Record<string, unknown> = {}): Promise<Run> {
  const rec = getWorkflow(wfId);
  if (!rec) return Promise.reject(new Error(`No workflow called ${wfId}.`));
  const supervision = supervisionOf(rec);
  if (supervision?.suspendedAt) return Promise.reject(new Error("This workflow is suspended until a repaired version is approved."));
  const supervised = Boolean(supervision && supervision.reviews.length < REVIEW_RUNS);
  if (supervised) {
    const open = runs.get().some((r) => r.workflowId === wfId && r.version === rec.activeVersion &&
      (r.status === "running" || r.status === "waiting"));
    if (open) return Promise.reject(new Error("A supervised run is already in progress."));
  }
  const run: Run = { id: id("wfr"), workflowId: wfId, version: rec.activeVersion, status: "running", stepIndex: 0, outputs: {}, approved: [], answers: {}, trigger: trimTrigger(trigger), startedAt: now() };
  if (supervised) run.supervised = true;
  if (supervised && !isManual(trigger)) {
    const q = enqueue({ runId: run.id, workflowId: wfId, step: "supervision", tool: "supervision", kind: "approve",
      title: `${rec.name} · Supervised run`, detail: "Run once for validation. Each action still uses its usual approval checks." });
    run.status = "waiting";
    run.waitingFor = q.id;
    save(run);
    return Promise.resolve(run);
  }
  save(run);
  return serial(() => execute(run.id));
}

function trimTrigger(t: Record<string, unknown>) {
  return Object.fromEntries(Object.entries(t).slice(0, 20).map(([k, v]) => [k, typeof v === "string" ? clip(v, 6000) : v]));
}

async function execute(runId: string): Promise<Run> {
  const run = getRun(runId)!;
  if (run.status !== "running") return run;
  try {
    const record = getWorkflow(run.workflowId);
    if (!record || supervisionOf(record, run.version)?.suspendedAt ||
        (run.supervised && record.activeVersion !== run.version)) {
      finish(run, "denied", record?.name, "The workflow was suspended or replaced.");
      return getRun(runId)!;
    }
    const mod = loadModule(run.workflowId, run.version);
    await mod.run({ runSteps: (steps: StepDef[]) => runSteps(run, steps, mod.json.name) });
  } catch (e) {
    finish(run, "failed", undefined, errorText(e));
  }
  return getRun(runId)!;
}

async function runSteps(run: Run, steps: StepDef[], name: string) {
  const ctx: ToolCtx = { workflowId: run.workflowId, runId: run.id, trigger: run.trigger };
  for (let i = run.stepIndex; i < steps.length; i++) {
    const record = getWorkflow(run.workflowId);
    if (!record || supervisionOf(record, run.version)?.suspendedAt) return finish(run, "denied", name, "The workflow was suspended.");
    const step = steps[i];
    const scope: Record<string, unknown> = { trigger: run.trigger };
    for (const [k, v] of Object.entries(run.outputs)) scope[k] = { output: v };
    const watched = Boolean(supervisionOf(record, run.version));
    const prediction = watched ? predictWorkflowStep(step.tool, run.approved.includes(step.id)) : undefined;
    const base = { goalId: run.workflowId, runId: run.id, step: step.id, tool: step.tool };
    if (step.runIf && !truthy(resolve(step.runIf, scope))) {
      audit({ ...base, approvedBy: "skipped", output: { skipped: step.runIf } });
      run.outputs[step.id] = null;
      run.stepIndex = i + 1;
      save(run);
      continue;
    }
    let input = resolve(step.inputs, scope) as Record<string, unknown>;
    const asked = run.approved.includes(step.id);
    // You approved this step with changes: use them (the email draft itself is updated for sendEmail).
    const edits = asked ? run.edits?.[step.id] : undefined;
    if (edits) {
      if (step.tool === "sendEmail") editDraft(String(input.draftId ?? ""), edits);
      else input = { ...input, ...Object.fromEntries(Object.entries(edits).filter(([k]) => EDITABLE[step.tool]?.includes(k))) };
    }
    let out: unknown;
    if (run.answers[step.id] !== undefined) {
      // The step paused for the person; carry on with their answer.
      const t = TOOLS[step.tool];
      out = t.afterConfirm ? await t.afterConfirm(input, run.answers[step.id], ctx) : { answer: run.answers[step.id] };
    } else {
      const d = decide(step.tool, input, step);
      if (d.action === "deny") {
        audit({ ...base, input, output: { blocked: d.reason }, approvedBy: "blocked" });
        return finish(run, "failed", name, d.reason);
      }
      // Guard rails: consent, daily limit, quiet hours (only for automatic runs, only when switched on).
      const kind = KIND_OF[step.tool];
      let mustAsk = d.action === "ask" || Boolean(run.supervised && kind);
      let decisionId = "";
      if (kind && !asked && guardsOn() && !isManual(run.trigger)) {
        const v = check({ source: sourceOf(run.trigger), name, why: whyOf(run.trigger), proposed: approvalTitle(step.tool, input, name), kind, mustAsk });
        if (v.action === "block") {
          audit({ ...base, input, output: { blocked: v.reason }, approvedBy: "blocked" });
          return finish(run, "failed", name, v.reason);
        }
        if (v.action === "defer") {
          run.status = "waiting";
          run.waitingFor = `quiet:${v.until.toISOString()}`;
          run.resumeAt = v.until.toISOString();
          save(run);
          return;
        }
        if (v.action === "ask") mustAsk = true;
        decisionId = v.decision.id;
      }
      if (mustAsk && !asked) {
        const q = enqueue({ runId: run.id, workflowId: run.workflowId, step: step.id, tool: step.tool, kind: "approve", title: approvalTitle(step.tool, input, name), detail: approvalDetail(step.tool, input), editable: editableFor(step.tool, input) });
        if (decisionId) linkDecision(decisionId, q.id);
        run.status = "waiting";
        run.waitingFor = q.id;
        save(run);
        return;
      }
      if (prediction) audit({ ...base, prediction, approvedBy: "planned" });
      try {
        out = await step.call(input, ctx);
      } catch (e) {
        audit({ ...base, input, output: { error: errorText(e) }, approvedBy: "failed", prediction, verification: prediction ? "unconfirmed" : undefined });
        return finish(run, "failed", name, `${step.tool}: ${errorText(e)}`);
      }
      if (isPause(out)) {
        const q = enqueue({ runId: run.id, workflowId: run.workflowId, step: step.id, tool: step.tool, kind: "confirm", title: out.__pause.title, detail: out.__pause.detail, options: out.__pause.options });
        run.status = "waiting";
        run.waitingFor = q.id;
        save(run);
        return;
      }
    }
    const verification = watched ? checkWorkflowEffect(step.tool, out) : undefined;
    audit({ ...base, input, output: out, approvedBy: asked ? "person" : "auto", prediction, verification });
    if (verification === "mismatch" || (step.tool === "addCalendarEvent" && verification === "unconfirmed")) {
      suspendVersion(run.workflowId, run.version);
      return finish(run, "failed", name, prediction?.recovery ?? "The workflow's outcome could not be verified.");
    }
    run.outputs[step.id] = out;
    run.stepIndex = i + 1;
    save(run);
    if (step.tool === "openLoggedInSite" && !(out as any)?.loginSucceeded) return finish(run, "failed", name, `Not signed in to ${(out as any)?.site ?? "the site"}, so the rest of the workflow didn't run.`);
  }
  finish(run, "done", name);
}

function finish(run: Run, status: Run["status"], name?: string, error?: string) {
  const day = localParts(new Date()).ymd;
  const bits = Object.values(run.outputs).map((o: any) => (o && typeof o.summary === "string" ? o.summary : "")).filter(Boolean);
  run.summary = clip(`${day}: ${name ?? run.workflowId}${status === "done" ? "" : ` (${status})`}${bits.length ? ` — ${bits.join("; ")}` : ""}${error ? ` — ${error}` : ""}`, 300);
  run.status = status;
  run.error = error;
  run.endedAt = now();
  run.waitingFor = undefined;
  run.outputs = {}; // summarise, don't keep: the details are dropped once a run ends
  save(run);
  addSummary(run.workflowId, run.summary);
  if (run.supervised && status === "done") {
    void import("./supervision.ts").then((supervision) => supervision.reviewAutomatically(run.workflowId, run.id)).catch(() => {});
  }
}

function approvalTitle(tool: string, input: Record<string, unknown>, name: string) {
  if (tool === "openLoggedInSite") {
    let site = String(input.url ?? "");
    try {
      site = new URL(site).hostname.replace(/^www\./, "");
    } catch {
      /* shown as given */
    }
    return `${name}: sign in to ${site}?`;
  }
  if (tool === "sendEmail") return `${name}: send the email?`;
  if (tool === "addCalendarEvent") return `${name}: add "${clip(String(input.title ?? ""), 60)}" to your calendar?`;
  return `${name}: ${tool}?`;
}
function approvalDetail(tool: string, input: Record<string, unknown>) {
  if (tool === "openLoggedInSite") return `Purpose: ${clip(String(input.purpose ?? ""), 120)}. DanDroid opens the site on screen; you choose your saved login (Google Password Manager) and confirm with your fingerprint. DanDroid never sees your password.`;
  if (tool === "addCalendarEvent") return `${String(input.start ?? "").replace("T", " ")}${input.location ? `, ${input.location}` : ""}`;
  return clip(JSON.stringify(input), 300);
}

/** The person answered a queued item: carry on, or stop the run. */
function onQueue(item: QueueItem) {
  void serial(async () => {
    const run = getRun(item.runId);
    if (!run || run.status !== "waiting" || run.waitingFor !== item.id) return;
    run.waitingFor = undefined;
    if (item.kind === "approve") recordResponse(item.id, item.status === "denied" ? "rejected" : item.edits ? "edited" : "approved");
    if (item.kind === "approve") {
      if (item.status !== "approved") {
        audit({ goalId: run.workflowId, runId: run.id, step: item.step, tool: item.tool, output: { denied: true }, approvedBy: "denied" });
        return finish(run, "denied", getWorkflow(run.workflowId)?.name, `You denied ${item.tool}.`);
      }
      if (item.tool !== "supervision") run.approved.push(item.step);
      if (item.edits) run.edits = { ...(run.edits ?? {}), [item.step]: item.edits };
    } else run.answers[item.step] = item.answer ?? "";
    run.status = "running";
    save(run);
    await execute(run.id);
  });
}
onSettled(onQueue);

/** Runs still waiting (shown on the Goals screen). */
export const waitingRuns = () => runs.get().filter((r) => r.status === "waiting");

/** Runs held by quiet hours carry on once they end (checked every minute by the trigger manager). */
export async function resumeDeferred(at = new Date()) {
  const due = runs.get().filter((r) => r.status === "waiting" && r.waitingFor?.startsWith("quiet:") && r.resumeAt && Date.parse(r.resumeAt) <= at.getTime());
  for (const r of due) {
    await serial(async () => {
      const run = getRun(r.id);
      if (!run || run.status !== "waiting" || !run.waitingFor?.startsWith("quiet:")) return;
      run.status = "running";
      run.waitingFor = undefined;
      run.resumeAt = undefined;
      save(run);
      await execute(run.id);
    });
  }
  return due.length;
}
