/**
 * The tool gateway: ONE tool (dandroid_gateway) instead of a hundred tool definitions in the AI's context.
 *
 * Behind it sits every tool the bot is already allowed to use (its switches, connected apps, disabled tools and
 * approval rules are unchanged). The AI asks for what it needs:
 *   discover  "find email about bills" → the few matching tools, each on one line with its arguments
 *   execute   run one tool; arguments are checked against its schema first (and simple mistakes like "5" for 5 fixed)
 *   workflow  several steps; independent ones run in parallel, {{step}} / {{step.field}} passes results along,
 *             `if` skips a step, transient failures retry (twice). A finished workflow is saved as a template; the
 *             same objective later replays it without planning again (approvals still apply to every step).
 *   status    a workflow's progress, a saved full result ("r_…"), or cancel a workflow
 *
 * Everything here is plain code: matching is a local word index (no AI router), validation and chaining are
 * deterministic. The only reasoning is done by the AI that called the gateway. Tool calls go through the same
 * runner as direct calls (approval gate, live activity, tool cards, audit), passed in by agent.ts.
 *
 * One registry and one workflow store per engine (this phone). Other phones as workers aren't connected yet; each
 * step records the device it ran on so they can be added without changing saved workflows.
 */
import { createHash } from "node:crypto";
import os from "node:os";
import { collection } from "./store.ts";
import { clip, id as newId } from "./util.ts";
import type { ToolSpec } from "./types.ts";

// ---------------- Types ----------------

export interface GatewayTool {
  spec: ToolSpec;
  group?: string;
  risk?: (input: any) => string | null;
  alwaysAsk?: boolean;
}
export interface RunResult { text: string; isError?: boolean }
/** Runs one real tool the normal way (approval gate, activity, tool card). Supplied by agent.ts. */
export type Runner = (tool: GatewayTool, input: Record<string, unknown>) => Promise<RunResult>;
export interface GatewayCtx {
  botId: string;
  tools: GatewayTool[];
  run: Runner;
  signal?: AbortSignal;
  /** Per-tool time limit (ms). */
  timeoutMs?: number;
}

export const GATEWAY_NAME = "dandroid_gateway";
const WRITE_WORDS = /create|send|delete|remove|update|edit|add|set|post|reply|forward|trash|move|pay|book|install|write|save|cancel|archive|mark|start|assign|done|dismiss|suggest|run|trigger|enable|disable|apply|stop|restart|change|toggle|launch|close|call|share|upload|import|approve|forget|switch|modify|rename|label/i;

// ---------------- The one tool ----------------

export const GATEWAY_SPEC: ToolSpec = {
  name: GATEWAY_NAME,
  description:
    "Your one door to every DanDroid tool: email, calendar, tasks, reminders, routines, memory, files, web, phone, settings and connected apps. " +
    "action=discover (query: what you need) lists matching tools with their args (* = required). action=execute runs one (tool, args). " +
    "action=workflow runs steps [{id, tool, args, after?, if?}] — independent steps run together; put {{id}} or {{id.field}} in args to use an earlier result; " +
    "or give only objective to reuse a saved workflow. action=status (id) shows progress or a saved full result; cancel:true stops a workflow. " +
    "Discover first unless you already know the tool name.",
  inputSchema: {
    type: "object",
    properties: {
      action: { type: "string", enum: ["discover", "execute", "workflow", "status"] },
      query: { type: "string" },
      tool: { type: "string" },
      args: { type: "object" },
      steps: { type: "array", items: { type: "object" } },
      objective: { type: "string" },
      id: { type: "string" },
      cancel: { type: "boolean" },
    },
    required: ["action"],
  },
};

/** Rough tokens (the same 3 characters per token the phone request fitting uses). */
export const tokensOf = (x: unknown) => Math.ceil((typeof x === "string" ? x : JSON.stringify(x)).length / 3);

// ---------------- Registry ----------------

interface Entry {
  name: string;
  description: string;
  group: string;
  args: { name: string; type: string; required: boolean; enum?: unknown[] }[];
  schema: Record<string, any>;
  asksFirst: boolean;
  writes: boolean;
  hash: string;
  words: Map<string, number>;
}
interface RegistryFile {
  tools: Record<string, string>;
  changes: { at: string; added: string[]; removed: string[]; changed: string[] }[];
}
const registryFile = collection<RegistryFile>("gateway-registry", { tools: {}, changes: [] });

const hashOf = (x: unknown) => createHash("sha1").update(JSON.stringify(x)).digest("hex").slice(0, 12);

/** Words that mean the same thing for finding a tool ("bill" finds email and payday tools). */
const SYNONYMS: Record<string, string[]> = {
  email: ["gmail", "mail", "inbox", "outlook", "message", "reply", "desk"],
  mail: ["email", "gmail", "inbox", "reply"],
  bill: ["payday", "payment", "invoice", "expense", "email"],
  bills: ["bill"],
  pay: ["payday", "payment", "bill"],
  remind: ["reminder", "routine", "alert", "notify", "task"],
  reminder: ["remind", "routine", "alert", "calendar", "task"],
  calendar: ["event", "schedule", "appointment", "meeting"],
  event: ["calendar"],
  meeting: ["calendar", "event"],
  appointment: ["calendar", "event"],
  todo: ["task"],
  task: ["todo", "work"],
  search: ["find", "look", "query"],
  find: ["search", "look"],
  web: ["internet", "fetch", "browse", "search", "online"],
  weather: ["forecast", "rain", "temperature"],
  forecast: ["weather"],
  internet: ["web", "search", "online"],
  online: ["web", "internet", "search"],
  news: ["web", "search"],
  price: ["web", "search"],
  remember: ["memory", "fact", "note"],
  note: ["memory", "file", "save"],
  file: ["document", "doc", "drive", "attachment"],
  text: ["sms", "message", "whatsapp"],
  reply: ["respond", "answer", "reply_desk"],
  drive: ["journey", "traffic", "travel", "leave"],
  setting: ["settings", "preference", "change"],
};
const STOP = new Set("a an the my me i to for of and or in on at with from by is are be it this that please can you your up out all any some do get what whats how when where which who will would could should there their about tell show give".split(" "));

const stem = (w: string) => w.replace(/(ies)$/, "y").replace(/(ing|ed|es|s)$/, "").slice(0, 7);
function words(text: string): string[] {
  return text.toLowerCase().replace(/[^a-z0-9]+/g, " ").split(" ").filter((w) => w.length > 1 && !STOP.has(w));
}

function entryFor(t: GatewayTool): Entry {
  const s = t.spec.inputSchema as Record<string, any>;
  const props = (s?.properties ?? {}) as Record<string, any>;
  const req = new Set<string>(Array.isArray(s?.required) ? s.required : []);
  const w = new Map<string, number>();
  const add = (text: string, weight: number) => {
    for (const x of words(text)) {
      const k = stem(x);
      w.set(k, Math.max(w.get(k) ?? 0, weight));
    }
  };
  add(t.spec.name.replace(/__/g, " ").replace(/_/g, " "), 3);
  add(t.group ?? "", 2);
  add(t.spec.description, 1);
  add(Object.keys(props).join(" "), 0.5);
  return {
    name: t.spec.name,
    description: t.spec.description,
    group: t.group ?? "",
    args: Object.entries(props).map(([name, p]) => ({ name, type: String(p?.type ?? "any"), required: req.has(name), ...(Array.isArray(p?.enum) ? { enum: p.enum } : {}) })),
    schema: s ?? {},
    asksFirst: Boolean(t.alwaysAsk || t.risk),
    writes: WRITE_WORDS.test(t.spec.name),
    hash: hashOf(t.spec),
    words: w,
  };
}

const indexCache = new WeakMap<GatewayTool[], { entries: Entry[]; fingerprint: string; idf: Map<string, number> }>();
/** The searchable index for a bot's tools (built once per tool list), with additions, removals and schema changes recorded. */
export function registry(tools: GatewayTool[]) {
  const hit = indexCache.get(tools);
  if (hit) return hit;
  const entries = tools.filter((t) => t.spec.name !== GATEWAY_NAME).map(entryFor);
  const now: Record<string, string> = Object.fromEntries(entries.map((e) => [e.name, e.hash]));
  const fingerprint = hashOf(now);
  const before = registryFile.get().tools;
  const added = Object.keys(now).filter((n) => !(n in before));
  const removed = Object.keys(before).filter((n) => !(n in now));
  const changed = Object.keys(now).filter((n) => n in before && before[n] !== now[n]);
  // A bot with fewer switches on sees fewer tools: only grow the shared record, and note real schema changes.
  if (added.length || changed.length) {
    registryFile.update((r) => {
      Object.assign(r.tools, now);
      if (Object.keys(before).length) r.changes.push({ at: new Date().toISOString(), added, removed: [], changed });
      if (r.changes.length > 50) r.changes.splice(0, r.changes.length - 50);
    });
    discoverCache.clear();
  }
  void removed;
  // Rare words tell tools apart ("weather", "email"); words most tools share ("search", "add") count less.
  const df = new Map<string, number>();
  for (const e of entries) for (const k of e.words.keys()) df.set(k, (df.get(k) ?? 0) + 1);
  const idf = new Map([...df].map(([k, n]) => [k, Math.log(1 + entries.length / n)]));
  const out = { entries, fingerprint, idf };
  indexCache.set(tools, out);
  return out;
}

/** The current schema hash of each tool name (for invalidating saved workflows). */
const hashesOf = (tools: GatewayTool[]) => Object.fromEntries(registry(tools).entries.map((e) => [e.name, e.hash]));

const argLine = (e: Entry) => e.args.map((a) => `${a.name}${a.required ? "*" : ""}${a.enum ? `=${a.enum.slice(0, 4).join("|")}` : ""}`).join(", ");
/** One compact line per tool: name(args) — what it does [asks first]. */
export function describeEntry(e: Entry) {
  const d = e.description.replace(/\s+/g, " ").split(/(?<=[.!?])\s/)[0];
  return `${e.name}(${argLine(e)}) — ${clip(d, 110)}${e.asksFirst ? " [may ask the person first]" : ""}`;
}

const discoverCache = new Map<string, Entry[]>();
/** Deterministic matching: name words count most, then group, then description; synonyms widen the query. */
export function discover(tools: GatewayTool[], query: string, limit = 6): Entry[] {
  const { entries, fingerprint, idf } = registry(tools);
  const key = `${fingerprint}|${limit}|${query.toLowerCase().trim()}`;
  const cached = discoverCache.get(key);
  if (cached) return cached;
  const q = words(query);
  const exact = entries.find((e) => e.name.toLowerCase() === query.trim().toLowerCase());
  const terms = new Map<string, number>();
  for (const w of q) {
    terms.set(stem(w), 1);
    for (const s of SYNONYMS[w] ?? SYNONYMS[stem(w)] ?? []) if (!terms.has(stem(s))) terms.set(stem(s), 0.6);
  }
  const scored = entries
    .map((e) => {
      let score = 0;
      for (const [t, wt] of terms) {
        const direct = e.words.get(t);
        if (direct) score += direct * wt * (idf.get(t) ?? 1);
        else if (t.length >= 4) for (const [k, v] of e.words) if (k.startsWith(t) || t.startsWith(k) && k.length >= 4) { score += v * wt * 0.5 * (idf.get(k) ?? 1); break; }
      }
      return { e, score };
    })
    .filter((x) => x.score >= 1)
    .sort((a, b) => b.score - a.score || a.e.name.length - b.e.name.length)
    .slice(0, limit)
    .map((x) => x.e);
  const out = exact ? [exact, ...scored.filter((e) => e !== exact)].slice(0, limit) : scored;
  discoverCache.set(key, out);
  if (discoverCache.size > 300) discoverCache.delete(discoverCache.keys().next().value!);
  return out;
}

// ---------------- Validation ----------------

/** Checks args against the tool's schema. Fixes what's unambiguous ("5" → 5, "true" → true, one item → list). */
export function validate(e: Entry, input: unknown): { ok: true; args: Record<string, unknown>; notes: string[] } | { ok: false; error: string } {
  const args: Record<string, unknown> = input && typeof input === "object" && !Array.isArray(input) ? { ...(input as Record<string, unknown>) } : {};
  const props = (e.schema.properties ?? {}) as Record<string, any>;
  const notes: string[] = [];
  const errors: string[] = [];
  for (const a of e.args) if (a.required && (args[a.name] === undefined || args[a.name] === null || args[a.name] === "")) errors.push(`${a.name} is required`);
  for (const [k, v] of Object.entries(args)) {
    const p = props[k];
    if (!p) {
      if (Object.keys(props).length && e.schema.additionalProperties === false) { delete args[k]; notes.push(`ignored unknown arg ${k}`); }
      continue;
    }
    const t = p.type;
    if (t === "number" || t === "integer") {
      if (typeof v === "string" && v.trim() !== "" && Number.isFinite(Number(v))) args[k] = Number(v);
      else if (typeof v !== "number") errors.push(`${k} should be a number`);
    } else if (t === "boolean") {
      if (v === "true" || v === "false") args[k] = v === "true";
      else if (typeof v !== "boolean") errors.push(`${k} should be true or false`);
    } else if (t === "string") {
      if (typeof v === "number" || typeof v === "boolean") args[k] = String(v);
      else if (typeof v !== "string") errors.push(`${k} should be text`);
    } else if (t === "array") {
      if (!Array.isArray(v)) args[k] = [v];
    } else if (t === "object") {
      if (typeof v !== "object" || v === null || Array.isArray(v)) errors.push(`${k} should be an object`);
    }
    if (Array.isArray(p.enum) && !p.enum.includes(args[k])) errors.push(`${k} must be one of ${p.enum.join(", ")}`);
  }
  if (errors.length) return { ok: false, error: `Arguments for ${e.name} aren't right: ${errors.join("; ")}. Expected: ${argLine(e) || "no arguments"}.` };
  return { ok: true, args, notes };
}

// ---------------- Results: compact for the AI, full copy kept by reference ----------------

interface Saved { id: string; at: string; tool: string; text: string }
const results = collection<Saved[]>("gateway-results", []);
const NOISE = new Set(["etag", "kind", "nextPageToken", "resultSizeEstimate", "sizeEstimate", "historyId", "internalDate", "iCalUID", "sequence", "htmlLink", "hangoutLink", "conferenceData", "reminders", "creator", "attachmentId", "mimeType", "filename", "partId", "x-goog", "successful", "logId", "log_id"]);

function prune(v: unknown, depth = 0): unknown {
  if (Array.isArray(v)) return v.map((x) => prune(x, depth + 1));
  if (!v || typeof v !== "object") return typeof v === "string" && v.length > 2000 && /^[A-Za-z0-9+/=_-]+$/.test(v.slice(0, 200)) ? `(${v.length} characters of encoded data)` : v;
  const out: Record<string, unknown> = {};
  for (const [k, x] of Object.entries(v as Record<string, unknown>)) {
    if (NOISE.has(k) || x === null || x === undefined || x === "" || (Array.isArray(x) && !x.length)) continue;
    out[k] = prune(x, depth + 1);
  }
  return out;
}

/** Drops fields nobody reads (etags, encoded blobs, empty values) and keeps the rest; long output is shortened with a reference to the full copy. */
export function compact(tool: string, text: string, max = 1500): { text: string; ref?: string } {
  let t = text.trim();
  if (/^[[{]/.test(t)) {
    try {
      t = JSON.stringify(prune(JSON.parse(t)));
    } catch {
      /* not JSON after all */
    }
  }
  if (t.length <= max) return { text: t };
  const id = newId("r");
  results.update((l) => {
    l.push({ id, at: new Date().toISOString(), tool, text });
    if (l.length > 60) l.splice(0, l.length - 60);
  });
  return { text: `${t.slice(0, max)}… (shortened; full result: status id=${id})`, ref: id };
}

// ---------------- Running one tool ----------------

const recentWrites = new Map<string, { at: number; text: string }>();
const DEDUPE_MS = 10 * 60_000;

async function withTimeout<T>(p: Promise<T>, ms: number, what: string): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([p, new Promise<T>((_, rej) => (timer = setTimeout(() => rej(new Error(`${what} timed out after ${Math.round(ms / 1000)} s`)), ms)))]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/** One validated call through the normal runner. A change already made with the same arguments in the last 10 minutes isn't repeated. */
export async function execOne(ctx: GatewayCtx, name: string, input: unknown): Promise<RunResult & { full?: string; skipped?: boolean }> {
  const { entries } = registry(ctx.tools);
  const e = entries.find((x) => x.name === name);
  if (!e) {
    const near = discover(ctx.tools, name.replace(/_/g, " "), 3).map((x) => x.name);
    return { text: `There's no tool called ${name} (or this bot can't use it).${near.length ? ` Did you mean: ${near.join(", ")}?` : " Use action=discover."}`, isError: true };
  }
  const v = validate(e, input);
  if (!v.ok) return { text: v.error, isError: true };
  const key = e.writes ? `${ctx.botId}|${name}|${hashOf(v.args)}` : "";
  const prev = key ? recentWrites.get(key) : undefined;
  if (prev && Date.now() - prev.at < DEDUPE_MS) return { text: `Already done ${Math.round((Date.now() - prev.at) / 1000)} s ago with the same details, so not repeated. Result then: ${clip(prev.text, 300)}`, skipped: true };
  const tool = ctx.tools.find((t) => t.spec.name === name)!;
  let r: RunResult;
  try {
    r = await withTimeout(ctx.run(tool, v.args), ctx.timeoutMs ?? 120_000, name);
  } catch (err) {
    r = { text: (err as Error).message, isError: true };
  }
  if (key && !r.isError) recentWrites.set(key, { at: Date.now(), text: r.text });
  const c = compact(name, r.text);
  return { text: (v.notes.length ? `(${v.notes.join("; ")}) ` : "") + c.text, isError: r.isError, full: r.text };
}

// ---------------- Workflows ----------------

export interface Step {
  id: string;
  tool: string;
  args?: Record<string, unknown>;
  after?: string[];
  /** Run only if an earlier step's result contains this text (has) or is empty (empty: true). */
  if?: { step: string; has?: string; empty?: boolean };
}
interface StepState { status: "waiting" | "running" | "done" | "failed" | "skipped" | "needs-check"; text?: string; ref?: string; tries: number; device: string; at?: string; ms?: number }
export interface Workflow {
  id: string;
  botId: string;
  objective?: string;
  steps: Step[];
  state: Record<string, StepState>;
  status: "running" | "done" | "failed" | "cancelled" | "interrupted";
  startedAt: string;
  endedAt?: string;
  fromTemplate?: string;
}
interface Template { fingerprint: string; objective: string; steps: Step[]; hashes: Record<string, string>; version: number; uses: number; savedAt: string }

const workflows = collection<Workflow[]>("gateway-workflows", []);
const templates = collection<Template[]>("gateway-templates", []);
const cancelled = new Set<string>();
const DEVICE = os.hostname() || "this phone";
const PARALLEL = 3;

function saveWorkflow(w: Workflow) {
  workflows.update((l) => {
    const i = l.findIndex((x) => x.id === w.id);
    if (i >= 0) l[i] = JSON.parse(JSON.stringify(w));
    else l.push(JSON.parse(JSON.stringify(w)));
    if (l.length > 100) l.splice(0, l.length - 100);
  });
}
export const getWorkflow = (id: string) => workflows.get().find((w) => w.id === id);

/** At start-up: workflows that were running when DanDroid stopped are marked interrupted (finished steps kept). */
export function markInterrupted() {
  workflows.update((l) => {
    for (const w of l)
      if (w.status === "running") {
        w.status = "interrupted";
        for (const s of Object.values(w.state)) if (s.status === "running") s.status = "needs-check";
      }
  });
}

/** Checks a plan: unique ids, known dependencies, no loops. */
export function checkSteps(steps: unknown): { ok: true; steps: Step[] } | { ok: false; error: string } {
  if (!Array.isArray(steps) || !steps.length) return { ok: false, error: "steps must be a list of {id, tool, args}." };
  if (steps.length > 20) return { ok: false, error: "At most 20 steps in one workflow." };
  const out: Step[] = [];
  const ids = new Set<string>();
  for (const [i, raw] of steps.entries()) {
    const s = (raw ?? {}) as Record<string, any>;
    const id = String(s.id ?? `s${i + 1}`);
    if (ids.has(id)) return { ok: false, error: `Two steps are called ${id}.` };
    if (!s.tool) return { ok: false, error: `Step ${id} has no tool.` };
    ids.add(id);
    const refs = new Set<string>(Array.isArray(s.after) ? s.after.map(String) : []);
    for (const m of JSON.stringify(s.args ?? {}).matchAll(/\{\{\s*([\w-]+)/g)) if (m[1] !== "param") refs.add(m[1]);
    if (s.if?.step) refs.add(String(s.if.step));
    out.push({ id, tool: String(s.tool), args: s.args && typeof s.args === "object" ? s.args : {}, after: [...refs], ...(s.if?.step ? { if: { step: String(s.if.step), ...(s.if.has !== undefined ? { has: String(s.if.has) } : {}), ...(s.if.empty !== undefined ? { empty: Boolean(s.if.empty) } : {}) } } : {}) });
  }
  for (const s of out) for (const d of s.after ?? []) if (!ids.has(d)) return { ok: false, error: `Step ${s.id} uses ${d}, which isn't a step.` };
  // Loops: repeatedly remove steps whose dependencies are all removed.
  const left = new Map(out.map((s) => [s.id, new Set(s.after)]));
  while (left.size) {
    const ready = [...left].filter(([, d]) => [...d].every((x) => !left.has(x))).map(([id]) => id);
    if (!ready.length) return { ok: false, error: `Steps ${[...left.keys()].join(", ")} wait for each other in a loop.` };
    for (const id of ready) left.delete(id);
  }
  return { ok: true, steps: out };
}

function pick(text: string, path: string[]): string {
  if (!path.length) return text;
  try {
    let v: any = JSON.parse(text);
    for (const p of path) v = Array.isArray(v) && /^\d+$/.test(p) ? v[Number(p)] : v?.[p];
    return v === undefined ? "" : typeof v === "string" ? v : JSON.stringify(v);
  } catch {
    return "";
  }
}
/** {{s1}} → s1's result; {{s1.items.0.id}} → that field of s1's JSON result. A whole-string reference keeps the value's type. */
export function fill(args: unknown, done: Record<string, string>): unknown {
  if (typeof args === "string") {
    const whole = /^\{\{\s*([\w-]+)((?:\.[\w-]+)*)\s*\}\}$/.exec(args);
    if (whole && done[whole[1]] !== undefined) {
      const v = pick(done[whole[1]], whole[2].split(".").filter(Boolean));
      try {
        return whole[2] ? JSON.parse(v) : v;
      } catch {
        return v;
      }
    }
    return args.replace(/\{\{\s*([\w-]+)((?:\.[\w-]+)*)\s*\}\}/g, (m, id, path) => (done[id] === undefined ? m : pick(done[id], String(path).split(".").filter(Boolean))));
  }
  if (Array.isArray(args)) return args.map((a) => fill(a, done));
  if (args && typeof args === "object") return Object.fromEntries(Object.entries(args).map(([k, v]) => [k, fill(v, done)]));
  return args;
}

const TRANSIENT = /timed out|timeout|ECONN|ETIMEDOUT|socket hang up|\b(429|500|502|503|504)\b|rate.?limit|temporarily|try again/i;

/** Runs (or resumes) a workflow: ready steps in parallel (3 at a time), results passed along, bounded retries, saved after every step. */
export async function runWorkflow(ctx: GatewayCtx, w: Workflow): Promise<Workflow> {
  w.status = "running";
  saveWorkflow(w);
  const full: Record<string, string> = {};
  for (const [id, s] of Object.entries(w.state)) if (s.status === "done") full[id] = s.text ?? "";
  const byId = new Map(w.steps.map((s) => [s.id, s]));
  const finished = (id: string) => ["done", "failed", "skipped", "needs-check"].includes(w.state[id].status);
  while (true) {
    if (ctx.signal?.aborted || cancelled.has(w.id)) {
      w.status = "cancelled";
      for (const s of Object.values(w.state)) if (s.status === "waiting") s.status = "skipped";
      break;
    }
    const ready = w.steps.filter((s) => w.state[s.id].status === "waiting" && (s.after ?? []).every(finished));
    if (!ready.length) break;
    await Promise.all(
      ready.slice(0, PARALLEL).map(async (s) => {
        const st = w.state[s.id];
        // A step whose inputs failed or were skipped is skipped too.
        if ((s.after ?? []).some((d) => w.state[d].status !== "done")) return void (st.status = "skipped", (st.text = "skipped: an earlier step didn't finish"));
        if (s.if) {
          const src = full[s.if.step] ?? "";
          const pass = s.if.empty !== undefined ? (src.trim() === "" || src.trim() === "[]") === s.if.empty : s.if.has !== undefined ? src.toLowerCase().includes(s.if.has.toLowerCase()) : true;
          if (!pass) return void (st.status = "skipped", (st.text = "skipped: its condition wasn't met"));
        }
        st.status = "running";
        st.device = DEVICE;
        st.at = new Date().toISOString();
        saveWorkflow(w);
        const t0 = Date.now();
        let r: Awaited<ReturnType<typeof execOne>> = { text: "", isError: true };
        for (st.tries = 0; st.tries < 3; ) {
          st.tries++;
          r = await execOne(ctx, s.tool, fill(s.args ?? {}, full));
          if (!r.isError || !TRANSIENT.test(r.text) || ctx.signal?.aborted) break;
          await new Promise((res) => setTimeout(res, 300 * st.tries));
        }
        st.ms = Date.now() - t0;
        st.status = r.isError ? "failed" : "done";
        const c = compact(s.tool, r.full ?? r.text, 600);
        st.text = c.text;
        st.ref = c.ref;
        if (!r.isError) full[s.id] = r.full ?? r.text;
        saveWorkflow(w);
      }),
    );
    void byId;
  }
  if (w.status === "running") w.status = Object.values(w.state).some((s) => s.status === "failed") ? "failed" : "done";
  w.endedAt = new Date().toISOString();
  cancelled.delete(w.id);
  saveWorkflow(w);
  if (w.status === "done" && w.objective && !w.fromTemplate) saveTemplate(ctx, w);
  return w;
}

export function newWorkflow(botId: string, steps: Step[], objective?: string, fromTemplate?: string): Workflow {
  return { id: newId("wf"), botId, objective, steps, state: Object.fromEntries(steps.map((s) => [s.id, { status: "waiting", tries: 0, device: DEVICE } as StepState])), status: "running", startedAt: new Date().toISOString(), ...(fromTemplate ? { fromTemplate } : {}) };
}

/** Plain summary of a workflow for the AI: one line per step. */
export function summary(w: Workflow): string {
  const lines = w.steps.map((s) => {
    const st = w.state[s.id];
    return `${s.id} ${s.tool}: ${st.status}${st.tries > 1 ? ` (${st.tries} tries)` : ""}${st.text ? ` — ${st.text}` : ""}`;
  });
  return `Workflow ${w.id} ${w.status}${w.fromTemplate ? " (reused a saved workflow)" : ""}.\n${lines.join("\n")}`;
}

// ---------------- Saved workflows (templates) ----------------

/** Numbers, dates and quoted text in an objective are its parameters; the rest is what the task is. */
const PARAM = /"[^"]+"|'[^']+'|\b\d{4}-\d{2}-\d{2}\b|\b\d+(?:[.:]\d+)?\b/g;
export function fingerprint(objective: string): { key: string; params: string[] } {
  const params = (objective.match(PARAM) ?? []).map((p) => p.replace(/^["']|["']$/g, ""));
  const rest = words(objective.replace(PARAM, " ")).map(stem).sort();
  return { key: hashOf([...new Set(rest)]), params };
}
function parameterise(steps: Step[], params: string[]): Step[] {
  let json = JSON.stringify(steps);
  params.forEach((p, i) => {
    if (p.length < 1) return;
    json = json.split(JSON.stringify(p).slice(1, -1)).join(`{{param.${i}}}`);
  });
  return JSON.parse(json);
}
function withParams(steps: Step[], params: string[]): Step[] {
  return JSON.parse(JSON.stringify(steps).replace(/\{\{param\.(\d+)\}\}/g, (m, i) => (params[Number(i)] !== undefined ? JSON.stringify(params[Number(i)]).slice(1, -1) : m)));
}

function saveTemplate(ctx: GatewayCtx, w: Workflow) {
  const { key, params } = fingerprint(w.objective!);
  const hashes = hashesOf(ctx.tools);
  const steps = parameterise(w.steps, params);
  const used = Object.fromEntries([...new Set(steps.map((s) => s.tool))].map((n) => [n, hashes[n]]));
  templates.update((l) => {
    const cur = l.find((t) => t.fingerprint === key);
    if (cur) {
      if (JSON.stringify(cur.steps) !== JSON.stringify(steps)) Object.assign(cur, { steps, hashes: used, version: cur.version + 1, savedAt: new Date().toISOString() });
    } else l.push({ fingerprint: key, objective: w.objective!, steps, hashes: used, version: 1, uses: 0, savedAt: new Date().toISOString() });
    if (l.length > 200) l.splice(0, l.length - 200);
  });
}

/** A saved workflow for this objective whose tools haven't changed since it was saved. */
export function templateFor(tools: GatewayTool[], objective: string): { steps: Step[]; template: Template } | { stale: Template } | null {
  const { key, params } = fingerprint(objective);
  const t = templates.get().find((x) => x.fingerprint === key);
  if (!t) return null;
  const now = hashesOf(tools);
  if (Object.entries(t.hashes).some(([n, h]) => now[n] !== h)) return { stale: t };
  return { steps: withParams(t.steps, params), template: t };
}
export const listTemplates = () => templates.get();

// ---------------- The handler ----------------

/** Handles one dandroid_gateway call. Never throws: problems come back as plain error text the AI can act on. */
export async function handle(ctx: GatewayCtx, input: Record<string, any>): Promise<RunResult> {
  const action = String(input?.action ?? "");
  try {
    if (action === "discover") {
      const q = String(input.query ?? input.objective ?? input.tool ?? "").trim();
      if (!q) return { text: "Say what you need in query, e.g. query: \"search email\".", isError: true };
      const hits = discover(ctx.tools, q);
      return hits.length ? { text: hits.map(describeEntry).join("\n") } : { text: `No tool matches "${q}". Try other words (e.g. email, calendar, task, web, memory).` };
    }
    if (action === "execute") {
      const name = String(input.tool ?? "").trim();
      if (!name) return { text: "Give tool (from discover) and args.", isError: true };
      const r = await execOne(ctx, name, input.args ?? {});
      return { text: r.text, isError: r.isError };
    }
    if (action === "workflow") {
      if (input.id && !input.steps) {
        const w = getWorkflow(String(input.id));
        if (!w || w.botId !== ctx.botId) return { text: "No such workflow.", isError: true };
        if (w.status !== "interrupted") return { text: summary(w) };
        for (const s of Object.values(w.state)) if (s.status === "needs-check") s.status = "skipped";
        const done = await runWorkflow(ctx, w);
        const unsure = w.steps.filter((s) => w.state[s.id].text === undefined && w.state[s.id].status === "skipped");
        return { text: summary(done) + (unsure.length ? "\nSteps that were mid-way when DanDroid stopped weren't repeated (they may already have happened): check them before redoing." : "") };
      }
      const objective = input.objective ? String(input.objective) : undefined;
      let steps: Step[] | undefined;
      let from: string | undefined;
      if (input.steps) {
        const c = checkSteps(input.steps);
        if (!c.ok) return { text: c.error, isError: true };
        steps = c.steps;
      } else if (objective) {
        const t = templateFor(ctx.tools, objective);
        if (t && "steps" in t) {
          steps = t.steps;
          from = t.template.fingerprint;
          templates.update((l) => void (l.find((x) => x.fingerprint === from)!.uses++));
        } else {
          const hits = discover(ctx.tools, objective, 8);
          const why = t && "stale" in t ? "A saved workflow for this changed tools since it was saved, so plan it again. " : "No saved workflow for this yet. ";
          return { text: `${why}Tools that may help:\n${hits.map(describeEntry).join("\n")}\nSend action=workflow with objective and steps.` };
        }
      } else return { text: "Give steps, or an objective to reuse a saved workflow.", isError: true };
      const w = await runWorkflow(ctx, newWorkflow(ctx.botId, steps, objective, from));
      return { text: summary(w), isError: w.status === "failed" && Object.values(w.state).every((s) => s.status !== "done") };
    }
    if (action === "status") {
      const id = String(input.id ?? "");
      if (id.startsWith("r_")) {
        const r = results.get().find((x) => x.id === id);
        return r ? { text: clip(r.text, 6000) } : { text: "That result is no longer kept.", isError: true };
      }
      const w = id ? getWorkflow(id) : workflows.get().filter((x) => x.botId === ctx.botId).at(-1);
      if (!w || w.botId !== ctx.botId) return { text: "No such workflow.", isError: true };
      if (input.cancel && w.status === "running") {
        cancelled.add(w.id);
        return { text: `Stopping workflow ${w.id}: steps already running finish, nothing new starts.` };
      }
      return { text: summary(w) };
    }
    // Small models often put the tool's name in `action`. A read-only tool runs as asked (it could have been run
    // with execute anyway); anything that changes things or asks first is explained, never run on a guess.
    const named = action ? registry(ctx.tools).entries.find((e) => e.name.toLowerCase() === action.toLowerCase()) : undefined;
    if (named && !named.asksFirst && !named.writes) {
      const { action: _a, tool: _t, args, ...rest } = input ?? {};
      const r = await execOne(ctx, named.name, args && typeof args === "object" ? args : rest);
      return { text: r.text, isError: r.isError };
    }
    if (named) return { text: `${named.name} is a tool, not an action. To use it: action=execute, tool=${named.name}, args={...}. Check it's what the person asked for first.`, isError: true };
    return { text: "action must be discover, execute, workflow or status. Start with action=discover and a few words of what you need (e.g. weather, web search, email).", isError: true };
  } catch (e) {
    return { text: `The gateway had a problem: ${(e as Error).message}`, isError: true };
  }
}

/** How the gateway is used: "local" (phone-model turns get it; the default), "all" (every API bot gets only this tool), "off". */
export type GatewayMode = "local" | "all" | "off";
