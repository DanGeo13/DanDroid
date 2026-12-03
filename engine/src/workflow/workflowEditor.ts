import { describeSchedule, type Schedule } from "../schedule.ts";
import { PERMISSIONS } from "./permissions.ts";
import type { WorkflowJson } from "./types.ts";

/** Workflow JSON in plain words, for the person to approve: "This will: … → … → Ask you to approve". */

const words = (v: unknown) => (Array.isArray(v) ? v.map((w) => `"${w}"`).join(" or ") : "");
const site = (url: unknown) => {
  try {
    return new URL(String(url)).hostname.replace(/^www\./, "");
  } catch {
    return String(url ?? "the site");
  }
};
const shown = (v: unknown) => (typeof v === "string" && !v.includes("{{") ? `"${v.length > 40 ? `${v.slice(0, 40)}…` : v}"` : "");

export function describeTrigger(t: WorkflowJson["trigger"]): string {
  const m = (t?.match ?? {}) as Record<string, any>;
  if (t?.type === "email") {
    const parts = [m.fromHas && `from ${words(m.fromHas)}`, m.subjectHas && `with ${words(m.subjectHas)} in the subject`, m.bodyHas && `mentioning ${words(m.bodyHas)}`].filter(Boolean);
    return `When an email arrives ${parts.join(", ")}`;
  }
  if (t?.type === "schedule") {
    try {
      return describeSchedule(m as Schedule);
    } catch {
      return "On a schedule";
    }
  }
  if (t?.type === "calendar") return `${m.minutesBefore ?? 60} minutes before calendar events with ${words(m.titleHas)} in the title`;
  if (t?.type === "webhook") return "When another app calls this workflow's webhook";
  if (t?.type === "file") return `When you add a file${m.nameHas ? ` named with ${words(m.nameHas)}` : ""}${m.typeHas ? ` of type ${words(m.typeHas)}` : ""}`;
  return "When you tap Run (or ask DanDroid)";
}

export function describeStep(s: WorkflowJson["steps"][number]): string {
  const i = s.inputs ?? {};
  const ask = s.needsApproval || (PERMISSIONS[s.tool] && !PERMISSIONS[s.tool].autoApprove) ? " (asks you first)" : "";
  const map: Record<string, string> = {
    extractFlight: "Pull out the flight details",
    checkCalendarConflict: "Check your calendar for clashes",
    getFacts: `Look up what you've told DanDroid${i.category ? ` about ${i.category}` : ""}`,
    buildChecklist: `Make a ${String(i.template ?? "")} checklist`,
    saveList: `Save the list ${shown(i.title)}`.trim(),
    notifyUser: `Send you a notification ${shown(i.title)}`.trim(),
    draftEmail: `Draft an email${i.to && !String(i.to).includes("{{") ? ` to ${i.to}` : ""}`,
    sendEmail: "Send the email",
    addCalendarEvent: "Add it to your calendar",
    openLoggedInSite: `Open ${site(i.url)} so you can sign in with your saved login (DanDroid never sees your password)`,
    readOrderPage: "Read your order status from the page",
    purchase: "Buy something (blocked)",
  };
  return `${map[s.tool] ?? s.tool}${ask}${s.runIf?.includes("loginSucceeded") ? " once you're signed in" : ""}`;
}

export function describeWorkflow(wf: WorkflowJson): { trigger: string; steps: string[]; sentence: string; permissions: string[] } {
  const steps = (wf.steps ?? []).map(describeStep);
  const trigger = describeTrigger(wf.trigger);
  const permissions = Object.entries(wf.permissions ?? {}).filter(([, v]) => v).map(([k]) => k);
  return { trigger, steps, permissions, sentence: `This will: ${trigger} → ${steps.join(" → ")}` };
}
