import { PERMISSIONS } from "./permissions.ts";
import { TOOLS } from "./tools.ts";
import type { Prompt } from "./llm.ts";
import type { WorkflowJson } from "./types.ts";
import { feature } from "../features.ts";

/**
 * Builds the ONE prompt that turns a goal into workflow JSON. It carries only: the rules, the tool
 * allow-list, the few facts relevant to this goal, and the goal. Never a conversation history.
 */

function toolCatalogue(): string {
  return Object.values(TOOLS)
    .map((t) => {
      const p = PERMISSIONS[t.name];
      const ins = Object.entries(t.inputs).map(([k, v]) => `${k}${v.required ? "" : "?"}: ${v.type}`).join(", ");
      const outs = Object.keys(t.output).join(", ") || "-";
      return `- ${t.name}(${ins}) -> {${outs}} [permission: ${p.scope}; risk: ${p.risk}${p.autoApprove && !p.requiresUserConfirm ? "" : "; needsApproval: true"}${p.maxAmount === 0 ? "; BLOCKED" : ""}]\n  ${t.description}`;
    })
    .join("\n");
}

const RULES = `You turn a person's goal into ONE workflow, written as JSON. You do not run anything.
DanDroid checks your JSON, shows it to the person in plain words, and only after they approve turns it into code. From then on it runs with no AI, so every step must be a tool call that works with fixed inputs.

Output ONLY this JSON object (no prose, no code fences):
{
  "workflow": {
    "id": "lowercase-words-with-dashes",
    "name": "Short name",
    "goal": "the goal in one sentence",
    "trigger": { "type": "manual" | "schedule" | "email" | "calendar", "match": { ... } },
    "steps": [ { "id": "camelCase", "tool": "<tool from the list>", "inputs": { ... }, "needsApproval": true|false, "runIf": "{{step.output.field}}" (optional) } ],
    "permissions": { "<permission>": true, ... }
  },
  "proposedTools": [ { "name": "camelCase", "purpose": "what it would do", "inputs": { "name": "type" } } ]
}

TRIGGERS (code decides when to run; never an AI):
- manual: { "keywords": ["word", ...] } (optional)
- schedule: { "kind": "daily", "time": "07:00" } | { "kind": "weekly", "days": [1,2,3,4,5], "time": "07:00" } | { "kind": "interval", "minutes": 60 } (days: 0 = Sunday)
- email: { "fromHas": [...], "subjectHas": [...], "bodyHas": [...] } at least one list; a list matches when any of its words appears; every list given must match. Trigger fields: trigger.from, trigger.subject, trigger.body, trigger.receivedAt
- calendar: { "titleHas": [...], "minutesBefore": 60 } Trigger fields: trigger.title, trigger.start, trigger.location

STEPS:
- Use ONLY tools from the list below, with ONLY their listed inputs. Never write code, fetch, eval, file access or URLs to call.
- Inputs are fixed values or templates: "{{trigger.subject}}", "{{stepId.output}}", "{{stepId.output.field}}". A template may only refer to the trigger or an EARLIER step. Whole-value templates keep their type (lists stay lists).
- Prefer templates and fixed rules over anything fuzzy. If a step genuinely needs judgement no tool provides, do NOT invent a tool: add it to "proposedTools" and leave it out of the steps.
- Any tool marked needsApproval must have "needsApproval": true. Set every permission your steps use to true and nothing else.
- Signed-in websites: sign-in is ALWAYS its own step: { "tool": "openLoggedInSite", "inputs": { "url": "https://…sign-in page…", "purpose": "…" }, "needsApproval": true, "credentialHandling": "chrome-native-autofill-only" }. The person signs in with their saved login (Google Password Manager); you never handle, ask for, fill, read, store or mention passwords, codes, passkeys, cookies or tokens. Steps that read the site come AFTER it, with "runIf": "{{<loginStepId>.output.loginSucceeded}}".
- Purchases are blocked. Sending email always uses draftEmail first, then sendEmail with needsApproval.
- Keep it short: the fewest steps that do the job.`;

/** Extra triggers, only offered while Automations' guard rails are on (features.proactive.codo). */
const extraTriggers = () =>
  feature("proactive.codo")
    ? ["MORE TRIGGERS (switched on):", '- webhook: {} — another app calls DanDroid\'s webhook. Trigger fields: trigger.webhook (the posted JSON object)', '- file: { "nameHas": [...], "typeHas": [...] } at least one list — a file the person adds or shares to DanDroid. Trigger fields: trigger.fileName, trigger.fileType, trigger.fileId, trigger.size', ""]
    : [];

export function buildAuthoringPrompt(goal: string, facts: string[]): Prompt {
  const user = [
    ...extraTriggers(),
    "TOOLS (the complete allow-list):",
    toolCatalogue(),
    "",
    facts.length ? `FACTS THE PERSON TOLD DANDROID (only the relevant ones):\n${facts.map((f) => `- ${f}`).join("\n")}` : "FACTS: none relevant.",
    "",
    `GOAL: ${goal.trim()}`,
  ].join("\n");
  return { system: RULES, user };
}

/** Changing an existing workflow: the current JSON plus the change. Only what changes needs regenerating. */
export function buildEditPrompt(current: WorkflowJson, change: string, facts: string[]): Prompt {
  const { version: _v, ...wf } = current;
  const user = [
    ...extraTriggers(),
    "TOOLS (the complete allow-list):",
    toolCatalogue(),
    "",
    facts.length ? `FACTS (relevant only):\n${facts.map((f) => `- ${f}`).join("\n")}` : "FACTS: none relevant.",
    "",
    "CURRENT WORKFLOW:",
    JSON.stringify(wf, null, 1),
    "",
    `CHANGE ASKED FOR: ${change.trim()}`,
    "Keep the same id. Keep every step that doesn't need to change exactly as it is (same id, same inputs).",
  ].join("\n");
  return { system: RULES, user };
}
