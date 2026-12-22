import type { ModelChoice } from "../model-router.ts";

export interface Answer {
  text: string;
  stopReason?: string;
  toolResults: { isError?: boolean }[];
  toolsOffered: boolean;
  expectJson?: boolean;
  checksFailed?: boolean;
}

export function checkAnswer(a: Answer): { ok: true } | { ok: false; why: string } {
  const fail = (why: string) => ({ ok: false as const, why });
  const text = a.text.trim().replace(/’/g, "'");
  if (!text) return fail("the answer was empty");
  if (a.stopReason === "max_tokens" || a.stopReason === "length") return fail("the answer was cut off");
  if (a.toolResults.at(-1)?.isError && !/\b(error|failed|failure|denied|declined|unable|couldn't|could not|didn't work|went wrong|timed out|unavailable|not found|blocked)\b/i.test(text))
    return fail("the last tool failed and the answer didn't mention it");
  if (a.expectJson) {
    try { JSON.parse(text); } catch { return fail("the answer wasn't valid JSON"); }
  }
  if (a.checksFailed) return fail("the script failed its own checks");
  if (a.toolsOffered && text.length < 400 &&
      /^i(?: (?:can't|cannot|can not|(?:don't|do not) have (?:access to|the ability to))|(?:'m| am) unable to)(?:\s+[\w'-]+){0,4}\s+(?:access|browse|open|check|look up|see your|read your|send|connect|use tools|the internet|your (?:calendar|email|files))\b/i.test(text))
    return fail("the answer said it couldn't help even though tools were available");
  return { ok: true };
}

export function escalation(choice: ModelChoice | null, answer: Answer, acted: boolean, stopped: boolean) {
  if (!choice) return;
  const result = checkAnswer(answer);
  if (result.ok || acted || stopped || choice.escalatedFrom || !choice.escalateTo) return;
  return {
    retries: 1, target: choice.escalateTo, escalatedFrom: choice.tier, why: result.why,
    note: `Checked again with a stronger model: ${result.why}`,
    prompt: `Your last answer wasn't complete (${result.why}). Answer the person's last message again, properly.`,
  };
}
