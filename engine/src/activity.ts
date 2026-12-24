/**
 * Live activity: what DanDroid is actually doing for a request, as typed events.
 *
 * Every event comes from the code that does the work (the agent loop, a tool call, a model call, a fallback, an
 * approval). Nothing here runs on a timer and nothing is guessed: a step exists only because
 * something started it, and it shows a percentage only when the caller has real counts. Summaries are short
 * operational descriptions ("Checking upcoming calendar events"), never the model's private reasoning, prompts, keys
 * or tool inputs beyond what the person would recognise (a search query, a website's name).
 *
 * Shape borrowed (ideas only) from AG-UI's step/tool-call lifecycle events: a task (the run) holds steps, a step can
 * have a parent, and each change is one event the UI applies in order.
 */
import { randomBytes } from "node:crypto";
import { emit } from "./events.ts";
import { collection } from "./store.ts";
import { getBot } from "./bots.ts";
import { logTask } from "./process-log.ts";
import { homeOf, workerFor } from "./side-work.ts";

export type ActivityStatus =
  | "queued" | "running" | "completed" | "waiting" | "verifying" | "retrying" | "repairing"
  | "approval" | "input" | "failed" | "cancelled" | "blocked";

/** Where a step sits in the work. Only stages that really happen for a task appear. */
export type Stage =
  | "understand" | "requirements" | "context" | "preferences" | "skills" | "capabilities" | "sources" | "web"
  | "personal" | "documents" | "calendar" | "finance" | "rules" | "typescript" | "compare" | "verify"
  | "stakeholders" | "constraints" | "problems" | "respond" | "approval" | "complete" | "recover";

/** What kind of source or capability a step uses: picks its pictogram (ui/src/activity-icons.ts). */
export type Capability =
  | "web-search" | "website" | "browser" | "device" | "local-model" | "memory" | "graph" | "database" | "email"
  | "calendar" | "finance" | "transport" | "weather" | "documents" | "files" | "maps" | "shopping" | "skill" | "rules"
  | "decision" | "verify" | "codex" | "claude-code" | "security" | "notifications" | "approval" | "remote-ai";

/** Who actually did the work (requirement 45). */
export type ExecProvider =
  | "native" | "typescript" | "local-model" | "external-api" | "browser"
  | "codex-dev" | "claude-dev" | "codex-review" | "claude-review" | "remote-ai";

export const PROVIDER_LABEL: Record<ExecProvider, string> = {
  native: "Built-in function", typescript: "Local TypeScript", "local-model": "On-phone AI", "external-api": "Information service",
  browser: "Browser", "codex-dev": "ChatGPT (building)", "claude-dev": "Claude Code (building, before 0.17.87)", "codex-review": "ChatGPT (reviewing)",
  "claude-review": "Claude Code (reviewing, before 0.17.87)", "remote-ai": "Online AI",
};

export interface Step {
  taskId: string;
  id: string;
  parentId?: string;
  at: string;
  type: "step";
  stage: Stage;
  /** The real source by name when there is one ("transportnsw.info", "Google Calendar"). */
  source?: string;
  capability?: Capability;
  provider?: ExecProvider;
  status: ActivityStatus;
  summary: string;
  /** Only with real counts. */
  progress?: { done: number; total: number };
  evidence?: string[];
  considerations?: { text: string; kind: "fact" | "inferred" }[];
  error?: string;
  retries: number;
  endedAt?: string;
}

export interface Task {
  id: string;
  botId: string;
  title: string;
  at: string;
  status: ActivityStatus;
  endedAt?: string;
  /** Every provider that did work in this task, in order of first use. */
  providers: ExecProvider[];
  /** The reply this task produced, so a finished task can be opened from it. */
  replyId?: string;
  /** Where the request came from ("you", "voice", "routine: …", "task"), for the "What I did" log. */
  source?: string;
  /** The chat message that asked for it. */
  requestId?: string;
  steps: Step[];
}

const MAX_TASKS = 60;
const MAX_STEPS = 40;
/** Usage is counted per provider, plus "blocked": online AI calls that Local AI only refused. */
export type UsageKey = ExecProvider | "blocked";
const store = collection<{ tasks: Task[]; usage: Record<string, Partial<Record<UsageKey, number>>> }>("activity", { tasks: [], usage: {} });
const id = () => randomBytes(6).toString("hex");
const now = () => new Date().toISOString();
const DONE: ActivityStatus[] = ["completed", "failed", "cancelled", "blocked"];

/** The task each bot (or a worker beside it, side-work.ts) is working on right now. */
const current = new Map<string, string>();

function find(taskId: string) {
  return store.get().tasks.find((t) => t.id === taskId);
}

function publish(task: Task, step?: Step) {
  emit("activity", { botId: task.botId, task: { ...task, steps: undefined }, ...(step ? { step } : {}) });
}

/** Counts work by provider per day, for the Usage screen (requirement 45). */
export function countUsage(provider: UsageKey, day = now().slice(0, 10)) {
  store.update((s) => {
    const d = (s.usage[day] ??= {});
    d[provider] = (d[provider] ?? 0) + 1;
    const days = Object.keys(s.usage).sort();
    for (const old of days.slice(0, Math.max(0, days.length - 60))) delete s.usage[old];
  });
}

export function usage(days = 7) {
  const since = new Date(Date.now() - (days - 1) * 864e5).toISOString().slice(0, 10);
  const total: Partial<Record<UsageKey, number>> = {};
  for (const [day, row] of Object.entries(store.get().usage)) {
    if (day < since) continue;
    for (const [k, n] of Object.entries(row)) total[k as UsageKey] = (total[k as UsageKey] ?? 0) + (n ?? 0);
  }
  return total;
}

export function startTask(botId: string, title: string, source?: string, requestId?: string): Task {
  const task: Task = { id: id(), botId: homeOf(botId), ...(requestId ? { requestId } : {}), title: title.replace(/\s+/g, " ").trim().slice(0, 120) || "Request", at: now(), status: "running", providers: [], ...(source ? { source } : {}), steps: [] };
  store.update((s) => {
    s.tasks.push(task);
    if (s.tasks.length > MAX_TASKS) s.tasks.splice(0, s.tasks.length - MAX_TASKS);
  });
  current.set(botId, task.id);
  publish(task);
  return task;
}

export const currentTask = (botId: string) => current.get(workerFor(botId));

/** Starts a step in the bot's current task. Returns its id, or undefined when no task is running. */
export function step(botId: string, s: Omit<Step, "taskId" | "id" | "at" | "type" | "retries" | "status"> & { status?: ActivityStatus; retries?: number }): string | undefined {
  const taskId = currentTask(botId);
  const task = taskId ? find(taskId) : undefined;
  if (!task) return undefined;
  const full: Step = { retries: 0, status: "running", ...s, taskId: task.id, id: id(), at: now(), type: "step" };
  if (DONE.includes(full.status)) full.endedAt = full.at;
  store.update(() => {
    task.steps.push(full);
    if (task.steps.length > MAX_STEPS) task.steps.splice(0, task.steps.length - MAX_STEPS);
    if (full.provider && !task.providers.includes(full.provider)) task.providers.push(full.provider);
  });
  if (full.provider) countUsage(full.provider);
  publish(task, full);
  return full.id;
}

/** Changes a step (status, summary, progress...). Ignored once its task is gone. */
export function update(botId: string, stepId: string | undefined, patch: Partial<Omit<Step, "taskId" | "id" | "at" | "type">>) {
  if (!stepId) return;
  const task = store.get().tasks.find((t) => t.botId === homeOf(botId) && t.steps.some((x) => x.id === stepId));
  const s = task?.steps.find((x) => x.id === stepId);
  if (!task || !s) return;
  store.update(() => {
    Object.assign(s, patch);
    if (patch.status && DONE.includes(patch.status) && !s.endedAt) s.endedAt = now();
    if (patch.provider && !task.providers.includes(patch.provider)) task.providers.push(patch.provider);
  });
  publish(task, s);
}

/** Ends the bot's current task. Steps still running end with it (cancelled, or completed when the task succeeded). */
export function endTask(botId: string, status: "completed" | "failed" | "cancelled" | "blocked", replyId?: string) {
  const taskId = current.get(botId);
  current.delete(botId);
  const task = taskId ? find(taskId) : undefined;
  if (!task) return;
  const at = now();
  store.update(() => {
    task.status = status;
    task.endedAt = at;
    if (replyId) task.replyId = replyId;
    for (const s of task.steps) {
      if (DONE.includes(s.status)) continue;
      // A blocked task keeps the step that says what it needs from the person.
      if (status === "blocked" && (s.status === "input" || s.status === "approval")) continue;
      Object.assign(s, { status: status === "completed" ? "completed" : "cancelled", endedAt: at });
    }
  });
  publish(task);
  try {
    const bot = getBot(task.botId);
    logTask({ title: task.title, source: task.source, botName: bot?.name ?? "A bot", helper: Boolean(bot?.helper), status, at: task.at, endedAt: at, steps: task.steps });
  } catch {
    /* the log never breaks a task */
  }
}

export function tasksFor(botId: string, limit = 20): Task[] {
  return store.get().tasks.filter((t) => t.botId === botId).slice(-limit);
}

export const getTask = (taskId: string) => find(taskId);

/** The work done for one chat message, if it's still remembered (the latest 60 requests are). */
export const taskForRequest = (requestId: string) => [...store.get().tasks].reverse().find((t) => t.requestId === requestId);

/** A task left running when DanDroid stopped can't still be running: mark it so it doesn't spin for ever. */
export function settleInterrupted() {
  const at = now();
  let changed = false;
  for (const t of store.get().tasks) {
    if (DONE.includes(t.status)) continue;
    changed = true;
    t.status = "cancelled";
    t.endedAt = at;
    for (const s of t.steps) if (!DONE.includes(s.status)) Object.assign(s, { status: "cancelled", endedAt: at });
  }
  if (changed) store.update(() => {});
}

// ---------------- What a tool call means, in plain words ----------------

const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);
const host = (u: unknown) => {
  try {
    return new URL(String(u)).hostname.replace(/^www\./, "");
  } catch {
    return undefined;
  }
};

type Described = { stage: Stage; capability: Capability; summary: string; source?: string; provider: ExecProvider };

/** Composio app slugs we can name. */
const APPS: Record<string, [Capability, string, Stage]> = {
  GMAIL: ["email", "Gmail", "personal"], OUTLOOK: ["email", "Outlook", "personal"], GOOGLECALENDAR: ["calendar", "Google Calendar", "calendar"],
  GOOGLEDRIVE: ["documents", "Google Drive", "documents"], GOOGLEDOCS: ["documents", "Google Docs", "documents"], GOOGLESHEETS: ["documents", "Google Sheets", "documents"],
  NOTION: ["documents", "Notion", "documents"], SLACK: ["email", "Slack", "personal"], GOOGLEMAPS: ["maps", "Google Maps", "sources"],
};

/**
 * Deterministic: the tool's name (and, for a few, a recognisable input such as a search query or a website) decides
 * the words and the icon. Unknown tools still show, by their own name, so nothing the bot does is hidden.
 */
export function describeTool(name: string, input: Record<string, unknown> = {}): Described {
  const q = typeof input.query === "string" ? clip(input.query, 60) : undefined;
  const app = /^composio__([A-Z]+)_/.exec(name)?.[1];
  if (app && APPS[app]) {
    const [capability, source, stage] = APPS[app];
    return { stage, capability, source, summary: `Using ${source}`, provider: "external-api" };
  }
  const T = (stage: Stage, capability: Capability, summary: string, provider: ExecProvider = "native", source?: string): Described => ({ stage, capability, summary, provider, source });
  switch (true) {
    case name === "web_search": return T("web", "web-search", q ? `Searching the web for "${q}"` : "Searching the web", "external-api");
    case name === "web_fetch": { const h = host(input.url); return T("web", "website", h ? `Reading ${h}` : "Reading a web page", "external-api", h); }
    case name === "tailnet_fetch": return T("sources", "device", "Reading from your own computer", "native");
    case name === "design_draft": return T("approval", "documents", "Showing you a draft design");
    case name.startsWith("browser_"): return T("web", "browser", name === "browser_ask_login" ? "Asking you to sign in to a website" : name === "browser_fill" ? "Filling in the form" : name === "browser_hand_over" ? "Asking you to take over the page" : "Using the browser", "browser");
    case name === "playbook_read": return T("preferences", "memory", "Reading your saved preferences");
    case name === "playbook_add": return T("preferences", "memory", "Saving a preference");
    case /^(memory_|core_memory_|remember_fact|forget_memory)/.test(name):
      return T("context", name === "memory_link" ? "graph" : "memory", /save|update|remember|link/.test(name) ? "Saving to memory" : /forget/.test(name) ? "Forgetting something you asked" : "Recalling what you've told me");
    case name === "chat_search" || name === "chat_read": return T("context", "database", "Looking back through your chats");
    case name.startsWith("calendar_"):
      return T("calendar", "calendar", name === "calendar_create_event" ? "Adding a calendar event" : name === "calendar_conflict" ? "Checking for calendar clashes" : name === "calendar_duplicates_today" ? "Checking today's calendar for duplicates" : "Checking upcoming calendar events");
    case name === "upcoming_bills": return T("finance", "finance", "Checking upcoming bills and payments");
    case name === "purchase": return T("approval", "shopping", "Preparing a purchase for your approval");
    case name === "connected_apps": return T("personal", "security", input.action === "disconnect" ? "Disconnecting an app" : "Checking your connected apps");
    case name === "step_offer": return T("personal", "calendar", "Preparing steps for you to approve");
    case name.startsWith("reply_desk_"): return T("personal", "email", name === "reply_desk_draft" ? "Drafting a reply" : "Checking messages waiting for a reply");
    case name === "phone_notifications": return T("personal", "notifications", "Reading recent phone notifications");
    case name.startsWith("journey") || name === "journeys_today": return T("sources", "transport", name === "journey_transit" ? "Checking public transport" : name === "journey_drive" ? "Checking the drive and traffic" : "Checking today's journeys", "external-api");
    case name === "weather_warnings": return T("sources", "weather", "Checking the weather and warnings", "external-api");
    case name.startsWith("place_"): return T("sources", "maps", name === "place_reminder_add" ? "Setting a place reminder" : "Checking places and routes");
    case name === "device_location": return T("personal", "device", "Checking your location");
    case name === "file_read": return T("documents", "files", "Reading an attached file");
    case name.startsWith("resource_"): return T("documents", "documents", name === "resource_save" ? "Saving to Saved" : "Searching your saved links and documents");
    case name.startsWith("skill"): return T("skills", "skill", name === "skill_find" || name === "skills_market_search" ? "Searching existing skills" : typeof input.name === "string" ? `Using the ${clip(input.name, 40)} skill` : "Using a skill", "typescript");
    case name.startsWith("routine_") || name.startsWith("goal_"): return T("typescript", "skill", /run|create|update/.test(name) ? "Running an automation" : "Checking your automations", "typescript");
    case name === "compare_options": return T("compare", "decision", "Comparing the options");
    case name === "notify_user" || name === "call_user": return T("respond", "notifications", name === "call_user" ? "Calling you" : "Sending you a notification");
    case name === "ask_user" || name === "approval_prompt": return T("approval", "approval", "Waiting for your answer");
    case name.startsWith("improve_") || name.startsWith("work_"): return T("capabilities", "codex", "Working on a DanDroid improvement");
    case name === "shell": return T("typescript", "security", "Running a command on the phone");
    default: return T("capabilities", "skill", `Using ${name.replace(/^composio__/, "").replace(/_/g, " ").toLowerCase()}`);
  }
}
