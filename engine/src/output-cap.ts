/**
 * How long an AI reply may be (OpenRouter only). Separate from request-size.ts, which keeps what is SENT small;
 * this decides how much the AI may WRITE back, so OpenRouter never reserves a huge default (e.g. 65,536 tokens)
 * the account can't afford. Nothing here logs or stores message text.
 */

export type TaskKind = "chat" | "tool" | "report" | "script";

/** The one place to tune. Starting defaults, not hard limits (each is also checked against the model's own limit). */
export const OUTPUT_CAPS: Record<TaskKind, number> = { chat: 1024, tool: 2048, report: 4096, script: 6000 };

/** A retry is only worth it if the allowance can still hold a useful answer. */
export const MIN_USEFUL_OUTPUT = 256;

const REPORT_WORDS = /brief|report|summary|digest|roundup|review/i;

/** The kind of task: a long-form script, a report or brief, a turn that can use tools, or a short chat. */
export function taskKind(o: { hasTools: boolean; script?: boolean; routineSystem?: string; routineTitle?: string; draft?: boolean }): TaskKind {
  if (o.script) return "script";
  if (o.routineSystem === "morning-brief" || REPORT_WORDS.test(o.routineTitle ?? "") || o.draft) return "report";
  return o.hasTools ? "tool" : "chat";
}

/** The cap for a task, never above what the model itself can write (when that is known). */
export function outputCap(kind: TaskKind, modelLimit?: number): number {
  const cap = OUTPUT_CAPS[kind];
  return modelLimit && modelLimit > 0 ? Math.min(cap, Math.floor(modelLimit)) : cap;
}

export type CapError = { kind: "affordable"; tokens: number } | { kind: "exhausted" };

/** Reads a 402 body. "Affordable" means the provider reported a positive output allowance; anything else is exhaustion. */
export function readCapError(status: number, body: string): CapError | null {
  if (status !== 402) return null;
  if (/spend(ing)? (limit|cap)|limit exceeded|insufficient (credits|funds)|out of credits/i.test(body)) return { kind: "exhausted" };
  const m = body.match(/can only afford\s+([\d,]+)/i);
  const n = m ? Number(m[1].replace(/,/g, "")) : 0;
  if (!Number.isFinite(n) || n <= 0) return { kind: "exhausted" };
  return { kind: "affordable", tokens: n };
}

/** The lower cap for the single retry, or null when it can't help (no useful allowance, or the request was already at or under it). */
export function retryCap(current: number, affordable: number): number | null {
  const next = Math.floor(affordable);
  return next >= MIN_USEFUL_OUTPUT && next < current ? next : null;
}

/** Removes links, keys and tokens from an error before it is shown, logged or stored. */
export function sanitiseError(text: string): string {
  return text
    .replace(/\bBearer\s+\S+/gi, "")
    .replace(/https?:\/\/\S+/gi, "")
    .replace(/\b(?:sk|pk|or)-[A-Za-z0-9_-]{6,}/g, "")
    .replace(/\s{2,}/g, " ")
    .trim();
}

/** One short, plain message for a failed OpenRouter request. */
export function friendlyCapError(status: number, body: string): string {
  if (status === 402) return "OpenRouter couldn't run this (HTTP 402): the account doesn't have enough credit for a reply this long. Nothing was changed. Try a cheaper model, or check your OpenRouter account.";
  return `Model endpoint: HTTP ${status} ${sanitiseError(body).slice(0, 300)}`.trim();
}

/** An error that keeps the provider's HTTP status, so the fallback can tell a busy AI from an empty account. */
export const withStatus = (message: string, status: number) => Object.assign(new Error(message), { status });

/** Marker so the chat shows an error once (the message is already in the chat). */
export class ShownError extends Error {
  shown = true;
}
