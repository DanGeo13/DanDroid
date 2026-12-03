import { validateSchedule, type Schedule } from "../schedule.ts";
import { checkLoginUrl } from "./browserLogin.ts";
import { CREDENTIAL_WORDS, PERMISSIONS } from "./permissions.ts";
import { TOOLS } from "./tools.ts";
import type { WorkflowJson } from "./types.ts";

/**
 * Checks workflow JSON against the allow-list BEFORE any code is generated. Anything it doesn't
 * recognise is an error: unknown tools, unknown inputs, templates pointing at later steps,
 * missing approvals on risky tools, or anything to do with passwords.
 */
export const WORKFLOW_ID = /^[a-z][a-z0-9-]{2,40}$/;
export const STEP_ID = /^[a-z][A-Za-z0-9_]{0,30}$/;
const TEMPLATE = /\{\{\s*([^}]*?)\s*\}\}/g;
const PATH = /^(trigger(\.[A-Za-z0-9_]+){1,3}|[a-z][A-Za-z0-9_]{0,30}\.output(\.[A-Za-z0-9_]+){0,3})$/;
const SCOPES = new Set(Object.values(PERMISSIONS).map((p) => p.scope));
const TOP_KEYS = new Set(["id", "name", "version", "goal", "trigger", "steps", "permissions"]);
const STEP_KEYS = new Set(["id", "tool", "inputs", "needsApproval", "credentialHandling", "runIf"]);
const TRIGGER_KEYS: Record<string, string[]> = {
  manual: ["keywords"],
  email: ["fromHas", "subjectHas", "bodyHas"],
  calendar: ["titleHas", "minutesBefore"],
  webhook: [],
  file: ["nameHas", "typeHas"],
};
const SCHEDULE_KINDS = new Set(["daily", "weekly", "custom", "once", "interval"]);
const FORBIDDEN_TEXT = /\b(readPassword|readOTP|logCredentials|sendCredentialsToLLM)\b|\bpass(word|code)\s*[:=]|\b(fetch|eval|require|import|Function|process|fs\.)\s*\(/i;

const isObj = (v: unknown): boolean => Boolean(v) && typeof v === "object" && !Array.isArray(v);
const wordList = (v: unknown) => Array.isArray(v) && v.length > 0 && v.length <= 20 && v.every((w) => typeof w === "string" && w.trim().length > 0 && w.length <= 40);

export interface Validation {
  ok: boolean;
  errors: string[];
}

export function validateWorkflow(input: unknown): Validation {
  const errors: string[] = [];
  const err = (s: string) => errors.push(s);
  if (!isObj(input)) return { ok: false, errors: ["The workflow must be a JSON object."] };
  const wf = input as unknown as WorkflowJson;
  for (const k of Object.keys(input as object)) if (!TOP_KEYS.has(k)) err(`Unknown field "${k}".`);
  if (typeof wf.id !== "string" || !WORKFLOW_ID.test(wf.id)) err('"id" must be lowercase words joined by dashes, e.g. "flight-trip-checklist".');
  if (typeof wf.name !== "string" || !wf.name.trim() || wf.name.length > 80) err('"name" must be a short name.');
  if (wf.version !== undefined && !(Number.isInteger(wf.version) && wf.version > 0)) err('"version" must be a whole number.');
  if (wf.goal !== undefined && (typeof wf.goal !== "string" || wf.goal.length > 500)) err('"goal" must be a short sentence.');

  // Trigger
  const t = wf.trigger as any;
  if (!isObj(t) || !isObj(t.match)) err('"trigger" needs a "type" and a "match" object.');
  else if (t.type === "schedule") {
    if (!SCHEDULE_KINDS.has(t.match.kind)) err("A schedule trigger's match must be a schedule: daily, weekly, custom, once or interval.");
    else for (const e of validateSchedule(t.match as Schedule)) err(`Schedule: ${e}`);
    if (t.match.conditions !== undefined) err("A schedule can't have plain-language conditions: workflows run without an AI.");
  } else if (TRIGGER_KEYS[t.type]) {
    for (const k of Object.keys(t.match)) if (!TRIGGER_KEYS[t.type].includes(k)) err(`A ${t.type} trigger can't match on "${k}".`);
    if (t.type === "email") {
      const lists = TRIGGER_KEYS.email.filter((k) => t.match[k] !== undefined);
      if (!lists.length) err("An email trigger needs at least one of fromHas, subjectHas or bodyHas.");
      for (const k of lists) if (!wordList(t.match[k])) err(`"${k}" must be a list of 1–20 short words.`);
    }
    if (t.type === "calendar") {
      if (!wordList(t.match.titleHas)) err('A calendar trigger needs "titleHas": a list of words.');
      if (t.match.minutesBefore !== undefined && !(Number.isFinite(t.match.minutesBefore) && t.match.minutesBefore >= 5 && t.match.minutesBefore <= 1440)) err('"minutesBefore" must be 5–1440.');
    }
    if (t.type === "manual" && t.match.keywords !== undefined && !wordList(t.match.keywords)) err('"keywords" must be a list of short words.');
    if (t.type === "file") {
      const lists = TRIGGER_KEYS.file.filter((k) => t.match[k] !== undefined);
      if (!lists.length) err("A file trigger needs nameHas or typeHas.");
      for (const k of lists) if (!wordList(t.match[k])) err(`"${k}" must be a list of 1–20 short words.`);
    }
  } else err(`Unknown trigger type "${t.type}". Use manual, schedule, email, calendar, webhook or file.`);

  // Permissions
  const perms = wf.permissions as Record<string, unknown>;
  if (!isObj(perms)) err('"permissions" must be an object like { "readEmail": true }.');
  else for (const [k, v] of Object.entries(perms ?? {})) {
    if (!SCOPES.has(k)) err(`Unknown permission "${k}". Known: ${[...SCOPES].join(", ")}.`);
    if (typeof v !== "boolean") err(`Permission "${k}" must be true or false.`);
  }

  // Steps
  if (!Array.isArray(wf.steps) || !wf.steps.length || wf.steps.length > 20) {
    err('"steps" must be a list of 1–20 steps.');
    return { ok: false, errors };
  }
  const seen: string[] = [];
  const loginSites = new Set<string>();
  const checkTemplates = (s: string, where: string) => {
    for (const m of s.matchAll(TEMPLATE)) {
      const path = m[1];
      if (!PATH.test(path)) {
        err(`${where}: "{{${path}}}" isn't a valid reference. Use {{trigger.field}} or {{stepId.output}} / {{stepId.output.field}}.`);
        continue;
      }
      const root = path.split(".")[0];
      if (root !== "trigger" && !seen.includes(root)) err(`${where}: "{{${path}}}" refers to "${root}", which isn't an earlier step.`);
    }
    const stripped = s.replace(TEMPLATE, "");
    if (stripped.includes("{{") || stripped.includes("}}")) err(`${where}: broken {{ }} template.`);
    if (FORBIDDEN_TEXT.test(s)) err(`${where}: contains something workflows can't do (code, or anything about passwords).`);
  };
  const checkValue = (v: unknown, where: string, depth = 0): void => {
    if (depth > 3) return void err(`${where}: nested too deeply.`);
    if (typeof v === "string") {
      if (v.length > 2000) err(`${where}: text is too long.`);
      checkTemplates(v, where);
    } else if (typeof v === "number" || typeof v === "boolean" || v === null) return;
    else if (Array.isArray(v)) {
      if (v.length > 50) err(`${where}: list is too long.`);
      v.forEach((x, i) => checkValue(x, `${where}[${i}]`, depth + 1));
    } else if (isObj(v)) {
      for (const [k, x] of Object.entries(v as Record<string, unknown>)) {
        if (CREDENTIAL_WORDS.test(k)) err(`${where}: "${k}" looks like a credential. Workflows never handle passwords, codes or tokens.`);
        checkValue(x, `${where}.${k}`, depth + 1);
      }
    } else err(`${where}: unsupported value.`);
  };

  wf.steps.forEach((step: any, i: number) => {
    const where = `Step ${i + 1}${typeof step?.id === "string" ? ` (${step.id})` : ""}`;
    if (!isObj(step)) return void err(`${where}: must be an object.`);
    for (const k of Object.keys(step)) if (!STEP_KEYS.has(k)) err(`${where}: unknown field "${k}".`);
    if (typeof step.id !== "string" || !STEP_ID.test(step.id) || step.id === "trigger") err(`${where}: "id" must be a short camelCase name (not "trigger").`);
    else if (seen.includes(step.id)) err(`${where}: the id "${step.id}" is used twice.`);
    const tool = TOOLS[step.tool as string];
    const perm = PERMISSIONS[step.tool as string];
    if (!tool || !perm) {
      err(`${where}: "${step.tool}" isn't an allowed tool. Allowed: ${Object.keys(TOOLS).join(", ")}. A new tool must be proposed, not invented.`);
    } else {
      if (!isObj(step.inputs)) err(`${where}: "inputs" must be an object.`);
      else {
        for (const k of Object.keys(step.inputs)) if (!tool.inputs[k]) err(`${where}: ${step.tool} has no input "${k}". Inputs: ${Object.keys(tool.inputs).join(", ")}.`);
        for (const [k, spec] of Object.entries(tool.inputs)) if (spec.required && (step.inputs[k] === undefined || step.inputs[k] === "")) err(`${where}: ${step.tool} needs "${k}".`);
        checkValue(step.inputs, `${where} inputs`);
      }
      if ((!perm.autoApprove || perm.requiresUserConfirm) && step.needsApproval !== true) err(`${where}: ${step.tool} is ${perm.risk} risk, so it must have "needsApproval": true.`);
      if (step.needsApproval !== undefined && typeof step.needsApproval !== "boolean") err(`${where}: "needsApproval" must be true or false.`);
      if (isObj(perms) && perms[perm.scope] !== true) err(`${where}: ${step.tool} needs the "${perm.scope}" permission set to true.`);
      if (step.tool === "openLoggedInSite") {
        if (step.credentialHandling !== "chrome-native-autofill-only") err(`${where}: openLoggedInSite must have "credentialHandling": "chrome-native-autofill-only".`);
        const url = step.inputs?.url;
        if (typeof url !== "string" || url.includes("{{")) err(`${where}: the sign-in address must be written out, not filled in from earlier steps.`);
        else {
          try {
            loginSites.add(checkLoginUrl(url).site);
          } catch (e) {
            err(`${where}: ${(e as Error).message}`);
          }
        }
      } else if (step.credentialHandling !== undefined) err(`${where}: only openLoggedInSite steps have "credentialHandling".`);
      if (step.tool === "readOrderPage") {
        let site = "";
        try {
          site = typeof step.inputs?.url === "string" && !step.inputs.url.includes("{{") ? checkLoginUrl(step.inputs.url).site : "";
        } catch {
          /* reported by the url check */
        }
        const same = (a: string) => site && (a === site || a.endsWith(`.${site}`) || site.endsWith(`.${a}`));
        if (![...loginSites].some(same)) err(`${where}: readOrderPage needs an earlier openLoggedInSite step for the same site.`);
      }
      if (perm.maxAmount === 0) err(`${where}: ${step.tool} is blocked (limit $0).`);
    }
    if (step.runIf !== undefined) {
      if (typeof step.runIf !== "string" || !/^\{\{[^}]+\}\}$/.test(step.runIf.trim())) err(`${where}: "runIf" must be one {{reference}}.`);
      else checkTemplates(step.runIf, `${where} runIf`);
    }
    if (typeof step.id === "string") seen.push(step.id);
  });
  return { ok: errors.length === 0, errors };
}
