import fs from "node:fs";
import { collection, dataPath } from "../store.ts";
import { now } from "../util.ts";
import { generate, hashOf } from "./codegen.ts";
import { settings } from "../settings.ts";
import type { WorkflowJson } from "./types.ts";

/**
 * Saved workflows: <data>/workflows/<id>@v<n>.json and .js on the phone. Versions are kept
 * (flight-trip-checklist@v1, @v2…); the newest approved one is active.
 */
export const REVIEW_RUNS = 5;
export interface Review {
  runId: string;
  provider: "claude" | "chatgpt";
  at: string;
}
export interface Supervision {
  reviews: Review[];
  suspendedAt?: string;
}
export interface WorkflowRecord {
  id: string;
  name: string;
  enabled: boolean;
  activeVersion: number;
  versions: { version: number; hash: string; approvedAt: string; supervision?: Supervision }[];
}

const reg = collection<WorkflowRecord[]>("wf-registry", []);
const dir = () => {
  const d = dataPath("workflows");
  fs.mkdirSync(d, { recursive: true });
  return d;
};
const file = (wfId: string, v: number, ext: "json" | "js") => `${dir()}/${wfId}@v${v}.${ext}`;

export const listWorkflows = () => reg.get().map((r) => ({ ...r }));
export const getWorkflow = (wfId: string) => reg.get().find((r) => r.id === wfId);

/** Save an approved workflow as the next version and generate its module. */
export function saveVersion(json: WorkflowJson): { record: WorkflowRecord; code: string } {
  const existing = getWorkflow(json.id);
  const version = (existing?.versions.reduce((m, v) => Math.max(m, v.version), 0) ?? 0) + 1;
  const wf = { ...json, version };
  const code = generate(wf);
  fs.writeFileSync(file(wf.id, version, "json"), JSON.stringify(wf, null, 2));
  fs.writeFileSync(file(wf.id, version, "js"), code);
  const supervised = settings().experts?.enabled || existing?.versions.some((entry) => entry.supervision);
  const entry = { version, hash: hashOf(code), approvedAt: now(), ...(supervised ? { supervision: { reviews: [] } } : {}) };
  reg.update((all) => {
    const r = all.find((x) => x.id === wf.id);
    if (r) {
      r.versions.push(entry);
      r.activeVersion = version;
      r.name = wf.name;
      r.enabled = true;
    } else all.push({ id: wf.id, name: wf.name, enabled: true, activeVersion: version, versions: [entry] });
  });
  return { record: getWorkflow(wf.id)!, code };
}

export function loadVersion(wfId: string, version?: number): { json: WorkflowJson & { version: number }; code: string; hash: string } {
  const r = getWorkflow(wfId);
  if (!r) throw new Error(`No workflow called ${wfId}.`);
  const v = version ?? r.activeVersion;
  const meta = r.versions.find((x) => x.version === v);
  if (!meta) throw new Error(`${wfId} has no version ${v}.`);
  return { json: JSON.parse(fs.readFileSync(file(wfId, v, "json"), "utf8")), code: fs.readFileSync(file(wfId, v, "js"), "utf8"), hash: meta.hash };
}

export function setEnabled(wfId: string, enabled: boolean) {
  reg.update((all) => {
    const r = all.find((x) => x.id === wfId);
    if (!r) return;
    if (enabled && supervisionOf(r)?.suspendedAt) throw new Error("Approve a repaired version before resuming this workflow.");
    r.enabled = enabled;
  });
  return getWorkflow(wfId);
}

export function removeWorkflow(wfId: string) {
  const r = getWorkflow(wfId);
  if (!r) return false;
  for (const v of r.versions) for (const ext of ["json", "js"] as const) fs.rmSync(file(wfId, v.version, ext), { force: true });
  reg.update((all) => void all.splice(all.findIndex((x) => x.id === wfId), 1));
  return true;
}

export const supervisionOf = (record: WorkflowRecord, version = record.activeVersion) =>
  record.versions.find((entry) => entry.version === version)?.supervision;

export function suspendVersion(wfId: string, version: number) {
  reg.update((records) => {
    const record = records.find((row) => row.id === wfId);
    const entry = record?.versions.find((row) => row.version === version);
    if (!record || !entry) throw new Error("The workflow version is missing.");
    entry.supervision = { reviews: [], suspendedAt: now() };
    if (record.activeVersion === version) record.enabled = false;
  });
}

export function recordReview(wfId: string, version: number, review: Review) {
  reg.update((records) => {
    const record = records.find((row) => row.id === wfId);
    if (!record || record.activeVersion !== version) throw new Error("The workflow version changed during review.");
    const supervision = supervisionOf(record);
    if (!supervision || supervision.suspendedAt) throw new Error("This version cannot receive successful reviews.");
    if (!supervision.reviews.some((r) => r.runId === review.runId) && supervision.reviews.length < REVIEW_RUNS) supervision.reviews.push(review);
  });
}
