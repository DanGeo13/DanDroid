import { WorldState } from "../intelligence/world.ts";
import { PERMISSIONS } from "./permissions.ts";

const effects: Record<string, { expected: string; stakeholders: string[]; sideEffects: string[]; reversible: boolean; verification: string; recovery: string }> = {
  addCalendarEvent: {
    expected: "The requested event appears once in the destination calendar.",
    stakeholders: ["Calendar owner"], sideEffects: ["Calendar availability may change."], reversible: true,
    verification: "Calendar event lookup after write or duplicate detection.",
    recovery: "Inspect the calendar before retrying. Preserve any event already created.",
  },
  sendEmail: {
    expected: "The mail provider accepts the approved draft for sending.",
    stakeholders: ["Sender", "Recipient"], sideEffects: ["The recipient may see or forward the message."], reversible: false,
    verification: "Provider send acknowledgement and local draft record. Delivery is unconfirmed.",
    recovery: "Check Sent mail before retrying. An accepted send cannot be recalled here.",
  },
  draftEmail: {
    expected: "A draft record is available in DanDroid.",
    stakeholders: ["Draft owner"], sideEffects: ["The draft is stored on this phone."], reversible: true,
    verification: "The workflow tool returns the saved draft identifier.",
    recovery: "Check the draft record before trying again.",
  },
  saveList: {
    expected: "A checklist record is available in DanDroid.",
    stakeholders: ["List owner"], sideEffects: ["The list is stored on this phone."], reversible: true,
    verification: "The workflow tool returns a saved list identifier and count.",
    recovery: "Check saved lists before trying again.",
  },
  notifyUser: {
    expected: "DanDroid records the notification through its normal priority and quiet-hours policy.",
    stakeholders: ["Notification recipient"], sideEffects: ["The notification may be shown or interrupt the recipient."], reversible: false,
    verification: "Notification tool acknowledgement. Display or reading is unconfirmed.",
    recovery: "Check DanDroid's activity before sending another notification.",
  },
  openLoggedInSite: {
    expected: "The person confirms sign-in and DanDroid verifies the resulting signed-in page.",
    stakeholders: ["Account owner", "Site operator"], sideEffects: ["The browser may retain a session."], reversible: true,
    verification: "Check that the browser has reached the signed-in page after confirmation.",
    recovery: "Leave the existing session alone until the person decides what to do.",
  },
};

export function predictWorkflowStep(tool: string, approved: boolean) {
  const effect = effects[tool];
  if (!effect) return;
  const world = new WorldState();
  world.observe("Workflow permissions", { scope: PERMISSIONS[tool].scope, approved }, {
    freshForMs: 60_000, verification: "verified", permissions: [PERMISSIONS[tool].scope],
    uncertainties: ["External state and concurrent changes are unknown before execution."],
  });
  return {
    kind: "prediction" as const, proposedAction: tool, currentState: world.snapshot(), expectedState: effect.expected,
    prerequisites: [PERMISSIONS[tool].scope, ...(PERMISSIONS[tool].autoApprove ? [] : ["User approval"])],
    possibleSideEffects: effect.sideEffects, stakeholders: effect.stakeholders,
    conflicts: ["Another service or user may change the state during execution."],
    reversible: effect.reversible, verificationMethod: effect.verification, recovery: effect.recovery,
  };
}

export function checkWorkflowEffect(tool: string, value: unknown): "matched" | "unconfirmed" | "mismatch" | undefined {
  if (!Object.hasOwn(effects, tool)) return;
  if (!value || typeof value !== "object") return "mismatch";
  const out = value as Record<string, unknown>;
  if (tool === "addCalendarEvent") return out.verified === true ? "matched" : out.added === true ? "unconfirmed" : "mismatch";
  if (tool === "sendEmail" || tool === "notifyUser") return out.sent === true ? "unconfirmed" : "mismatch";
  if (tool === "openLoggedInSite") return out.loginSucceeded === true ? "matched" : "mismatch";
  const key = tool === "draftEmail" ? "draftId" : "listId";
  return typeof out[key] === "string" && out[key] ? "matched" : "mismatch";
}
