/**
 * The decision questions DanDroid asks, each with a fixed list of options written here in code. Callers pass only
 * the facts (`state`); they can't add options, so a model answer can only ever be one of these safe choices.
 * Each has a `fallback`: the choice used when the model can't answer (DanDroid's behaviour without a decision).
 */
import type { Task } from "./decide.ts";

type Builder = (state: Task["state"]) => Task;
const t = (kind: string, question: string, options: [string, string][], fallback: string, rule?: Task["rule"]): Builder => (state) => ({ kind, state, rule, question, options: options.map(([key, description]) => ({ key, description })), fallback });

const thanks = (state: Task["state"]) => typeof state === "object" && typeof state.message === "string"
  && /^(thank you very much|thanks so much|thank you so much)[.!]*$/i.test(state.message.trim());

export const TASKS = {
  notification: t("notification", "Should this notification interrupt the person now?", [
    ["interrupt_now", "Interrupt now: it's time-sensitive or from someone important and needs attention soon."],
    ["later", "Show it later in the next summary: useful but not urgent."],
    ["log_only", "Just keep it quietly: promotions, social media, routine updates."],
  ], "later"),
  "email-kind": t("email-kind", "What kind of email is this?", [
    ["bill", "A bill, payment due, renewal or invoice."],
    ["appointment", "An appointment, booking to make, or reminder of one."],
    ["request", "A person asking the reader to do or answer something."],
    ["fyi", "Information or a confirmation; nothing needs doing."],
    ["noise", "Marketing, spam or automated noise."],
  ], "fyi"),
  "needs-reply": t("needs-reply", "Does this message need a reply from the reader?", [
    ["yes", "Yes, someone expects an answer or confirmation."],
    ["no", "No reply is needed."],
  ], "no"),
  commitment: t("commitment", "Did the person commit to doing something specific?", [
    ["yes", "Yes, a clear promise or plan to do something."],
    ["no", "No commitment."],
    ["unsure", "A maybe or vague idea, not a firm commitment."],
  ], "no", (state) => thanks(state) ? "no" : undefined),
  memory: t("memory", "Is this worth remembering about the person for later conversations?", [
    ["keep", "Keep: a lasting fact, preference, or important detail."],
    ["skip", "Skip: small talk or something only true right now."],
  ], "skip", (state) => thanks(state) ? "skip" : undefined),
  prep: t("prep", "Does this calendar event need preparation beforehand?", [
    ["yes", "Yes, it needs materials, notes, planning or something done first."],
    ["no", "No preparation needed."],
  ], "no"),
  "travel-alert": t("travel-alert", "Given these trip facts, should the person get a travel alert now?", [
    ["alert", "Alert: the disruption or warning meaningfully affects this trip."],
    ["no_alert", "No alert: the trip is fine or the change is minor."],
  ], "no_alert"),
  "unusual-transaction": t("unusual-transaction", "Is this transaction unusual enough to check?", [
    ["yes", "Yes: new, much larger than usual, odd timing, or looks duplicated."],
    ["no", "No: it matches normal spending."],
  ], "no"),
  escalate: t("escalate", "Can a small on-phone AI answer this well, or does it need the bigger AI?", [
    ["phone_model", "The small on-phone AI: short, simple, no live information or tools."],
    ["own_ai", "The bigger AI: long or complex work, live information, research or tools."],
  ], "own_ai"),
  priority: t("priority", "How urgent is this task?", [
    ["urgent", "Urgent: needs doing within hours."],
    ["today", "Today."],
    ["this_week", "Within the next week or so."],
    ["none", "No time pressure."],
  ], "this_week"),
} satisfies Record<string, Builder>;

export type TaskType = keyof typeof TASKS;
export const taskTypes = Object.keys(TASKS) as TaskType[];
