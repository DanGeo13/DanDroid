/**
 * Moving a bot to the next AI when its current one can't do the work.
 * Pure helpers (no chat, no network): the order to try, what a failure means, what to say about it, and the loop.
 * Nothing here stores or logs keys, account IDs or message text; every error is shortened and cleaned first.
 */
import { sanitiseError } from "./output-cap.ts";

/** The default backup order (the person edits it in Settings → AI → If an AI fails). Claude and ChatGPT come first. */
export const DEFAULT_PROVIDER_ORDER = ["claude", "chatgpt", "openrouter", "groq", "local"];

export interface Candidate {
  id: string;
  label: string;
  enabled: boolean;
  needsKey: boolean;
}

/**
 * Who to try, in order: the bot's own AI first, then the saved backup order. An AI the person removed from the order
 * is not tried. (Only when no order has ever been saved, any other ready AI follows the defaults.)
 * Only AIs that are switched on and have their key are used. Nothing is ever switched on here.
 */
export function fallbackOrder<T extends Candidate>(primary: T, all: T[], order: string[] | undefined, hasKey: (id: string) => boolean): T[] {
  const ready = (p: T) => p.enabled && (!p.needsKey || hasKey(p.id));
  const byId = new Map(all.map((p) => [p.id, p]));
  const ids = order ? [primary.id, ...order] : [primary.id, ...DEFAULT_PROVIDER_ORDER, ...all.map((p) => p.id)];
  const out: T[] = [primary];
  for (const id of ids) {
    const p = byId.get(id);
    if (p && !out.includes(p) && ready(p)) out.push(p);
  }
  return out;
}

export type FailureKind = "payment" | "too-large" | "rate" | "outage" | "not-found" | "bad-request" | "error";

export interface Failure {
  kind: FailureKind;
  status?: number;
  /** One short, cleaned line: safe to store, log and show. */
  line: string;
  /** A short retry may help (busy or a dropped connection). */
  transient: boolean;
}

const OUTAGE_TEXT = /ECONNRESET|ETIMEDOUT|ECONNREFUSED|EAI_AGAIN|socket hang up|timed? ?out|timeout|network|fetch failed|overloaded|unavailable|temporarily/i;

/** Removes everything that could identify the person or their account, and keeps one short line. */
export function cleanLine(text: string, max = 160): string {
  return sanitiseError(text)
    .replace(/[\w.+-]+@[\w-]+\.[\w.-]+/g, "")
    .replace(/\b[A-Za-z0-9_-]{24,}\b/g, "")
    .replace(/[{}"]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, max);
}

/** Works out what a failed request means from its status (or its words when no status came back). */
export function classifyFailure(e: unknown): Failure {
  const text = e instanceof Error ? e.message : String(e);
  const given = (e as { status?: unknown })?.status;
  const found = typeof given === "number" ? given : Number(text.match(/\bHTTP (\d{3})\b/)?.[1]) || undefined;
  const status = found && found >= 400 && found < 600 ? found : undefined;
  let kind: FailureKind = "error";
  if (status === 402) kind = "payment";
  else if (status === 413) kind = "too-large";
  else if (status === 429) kind = "rate";
  else if (status && status >= 500) kind = "outage";
  else if (status === 404) kind = "not-found";
  else if (status === 400) kind = "bad-request";
  else if (/rate.?limit|too many requests/i.test(text)) kind = "rate";
  else if (/model.{0,12}not.?found|no endpoints found/i.test(text)) kind = "not-found";
  else if (OUTAGE_TEXT.test(text)) kind = "outage";
  const line = cleanLine(text) || (status ? `HTTP ${status}` : "The AI reported an error.");
  return { kind, status, line, transient: kind === "rate" || kind === "outage" };
}

/** Plain words for the chat note: "…because Claude returned an error." */
export function reasonText(f: Failure): string {
  switch (f.kind) {
    case "payment": return "ran out of credit";
    case "too-large": return "said the request was too big";
    case "rate": return "is busy right now";
    case "outage": return "isn't responding";
    case "not-found": return "doesn't have that model";
    case "bad-request": return "couldn't accept the request";
    default: return "returned an error";
  }
}

export const switchNote = (from: string, to: string, f: Failure) => `Switched to ${to} for this reply because ${from} ${f.kind === "error" ? "returned an error" : reasonText(f)}.`;

export interface FailedAttempt {
  provider: string;
  model?: string;
  status?: number;
  error: string;
}

/** What a finished request tells the routine result and the history. */
export interface ProviderReport {
  /** The AI that answered, or the last one that failed. */
  provider: string;
  model?: string;
  fallback: boolean;
  failed: FailedAttempt[];
}

/** One plain message when nobody could answer. It names who was tried and why each one failed; no reset time is invented. */
export function allFailedMessage(tried: (string | { label: string; error?: string })[]): string {
  const items = tried.map((t) => (typeof t === "string" ? { label: t } : t));
  const labels = items.map((t) => t.label);
  const names = labels.length > 1 ? `${labels.slice(0, -1).join(", ")} and ${labels[labels.length - 1]}` : (labels[0] ?? "your AI");
  const why = items.filter((t) => t.error).map((t) => `- ${t.label}: ${whyLine(t.error!)}`);
  return `I couldn't get a reply. I tried ${names}, and none of them worked.${why.length ? `\n${why.join("\n")}\n` : " "}Open Settings → AI and check that each one is signed in or has a working key and enough credit. To use only the AI on this phone, say "use local models only".`;
}

/** One short reason for one AI: our own plain sentences as they are, otherwise the kind of failure. */
function whyLine(error: string): string {
  const f = classifyFailure(new Error(error));
  if (f.kind !== "error") return reasonText(f);
  if (/ECONNREFUSED|connect|fetch failed|socket/i.test(error)) return "couldn't be reached";
  return clip1(f.line, 140);
}
const clip1 = (t: string, n: number) => (t.length > n ? `${t.slice(0, n - 1)}…` : t);

export interface ChainResult<P> {
  ok: boolean;
  /** The AI that answered, or the last one tried. */
  used: P;
  failed: FailedAttempt[];
  error?: unknown;
}

/**
 * Tries each AI in turn. `attempt` does the whole job for one AI and throws when it can't; the next AI takes over
 * from where the work stands (the caller keeps the history, so finished actions are never run again).
 * A busy or dropped request is tried once more first, but only when `canRetry` says nothing visible has happened yet.
 */
export async function runChain<P extends { id: string; label: string }>(o: {
  chain: P[];
  attempt: (p: P, index: number) => Promise<void>;
  signal: AbortSignal;
  modelOf?: (p: P) => string | undefined;
  canRetry?: () => boolean;
  /** False stops the chain after a failure (e.g. an approval is waiting and must stay with its request). */
  canSwitch?: () => boolean;
  onSwitch?: (from: P, to: P, f: Failure) => void;
  retryDelayMs?: number;
}): Promise<ChainResult<P>> {
  const failed: FailedAttempt[] = [];
  let last: unknown;
  for (let i = 0; i < o.chain.length; i++) {
    const p = o.chain[i];
    let retried = false;
    for (;;) {
      try {
        await o.attempt(p, i);
        return { ok: true, used: p, failed };
      } catch (e) {
        if (o.signal.aborted) return { ok: false, used: p, failed, error: e };
        const f = classifyFailure(e);
        if (f.transient && !retried && (o.canRetry?.() ?? true)) {
          retried = true;
          await new Promise((r) => setTimeout(r, o.retryDelayMs ?? 1500));
          continue;
        }
        failed.push({ provider: p.id, model: o.modelOf?.(p), ...(f.status ? { status: f.status } : {}), error: f.line });
        last = e;
        if (!(o.canSwitch?.() ?? true)) return { ok: false, used: p, failed, error: e };
        if (i + 1 < o.chain.length) o.onSwitch?.(p, o.chain[i + 1], f);
        break;
      }
    }
  }
  return { ok: false, used: o.chain[o.chain.length - 1], failed, error: last };
}
