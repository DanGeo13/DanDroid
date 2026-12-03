/**
 * Workflows: the AI writes a goal down ONCE as workflow JSON (authoring), the person approves it,
 * codegen turns it into a small JS module, and from then on triggers run that module with no AI at all.
 */

export type TriggerType = "manual" | "schedule" | "email" | "calendar" | "webhook" | "file";

export interface WorkflowTrigger {
  type: TriggerType;
  /**
   * manual: {} (or { keywords: [...] } so "run a goal" text can find it)
   * schedule: a DanDroid schedule ({ kind: "daily", time: "07:00" }, { kind: "weekly", days: [1..5], time }, { kind: "interval", minutes })
   * email: { fromHas?: string[], subjectHas?: string[], bodyHas?: string[] } (each list: any word matches; every list given must match)
   * calendar: { titleHas: string[], minutesBefore?: number }
   * webhook: {} — POST /api/hooks/<id> with the workflow's secret (fires only while features.proactive.codo is on)
   * file: { nameHas?: string[], typeHas?: string[] } — a file you add or share to DanDroid (same switch)
   */
  match: Record<string, unknown>;
}

export interface WorkflowStep {
  id: string;
  tool: string;
  /** Literal values or "{{trigger.x}}" / "{{stepId.output}}" / "{{stepId.output.field}}" templates. */
  inputs: Record<string, unknown>;
  needsApproval?: boolean;
  /** Required on openLoggedInSite: the only allowed value. */
  credentialHandling?: "chrome-native-autofill-only";
  /** Skip the step unless this template is truthy, e.g. "{{login.output.loginSucceeded}}". */
  runIf?: string;
}

export interface WorkflowJson {
  id: string;
  name: string;
  version?: number;
  goal?: string;
  trigger: WorkflowTrigger;
  steps: WorkflowStep[];
  /** What the workflow may do, e.g. { readEmail: true, readCalendar: true }. Must cover every step's tool. */
  permissions: Record<string, boolean>;
}

export interface ProposedTool {
  name: string;
  purpose: string;
  inputs?: Record<string, string>;
}
