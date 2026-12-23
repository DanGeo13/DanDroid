/**
 * Reliable listening. The phone's on-device recogniser sometimes fails for a
 * moment (busy, service disconnected, language not ready — Android codes 8, 11
 * and 13 — or it simply times out). Those are worth trying again; then the next
 * speech option; and only then is the person told, in plain words.
 */
export interface ListenReply {
  text?: string;
  missed?: boolean;
  error?: string;
  code?: number;
  nods?: number;
  /** The microphone itself gives no sound: another recognizer would hear nothing either. */
  blocked?: boolean;
}

/** What happened on one try — status only, never the words that were spoken. */
export interface ListenAttempt {
  option: string;
  status: "ok" | "nothing-heard" | "retry" | "failed";
  code?: number;
  /** "timeout" for a hang with no Android code. */
  kind?: string;
}

/** Android SpeechRecognizer codes we have words for. */
const CODE_WORDS: Record<number, string> = {
  1: "the connection timed out",
  2: "there was a network problem",
  3: "the microphone couldn't be used",
  4: "the speech service had a problem",
  5: "the speech service wasn't ready",
  8: "the speech service was busy",
  9: "DanDroid doesn't have microphone permission",
  10: "the speech service had too many requests",
  11: "the speech service disconnected",
  12: "the speech language isn't supported",
  13: "the speech language isn't ready on this phone",
};

/** The Android error code in a reply ("code": 8, or "…(code 8)." in the message), if any. */
export function listenCode(r: { error?: string; code?: number } | null | undefined): number | undefined {
  if (!r) return undefined;
  if (typeof r.code === "number" && Number.isFinite(r.code)) return r.code;
  const m = /\(code (\d+)\)/i.exec(r.error ?? "");
  return m ? Number(m[1]) : undefined;
}

export const isTimeout = (r: { error?: string } | null | undefined) => /time[d ]?-?out|timed out|aborted/i.test(r?.error ?? "");

/** Worth another try: codes 8, 11, 13 or a timeout. */
export function isRecoverable(r: { error?: string; code?: number } | null | undefined): boolean {
  if (!r?.error) return false;
  const c = listenCode(r);
  return c === 8 || c === 11 || c === 13 || isTimeout(r);
}

/** One failure in plain words (no codes), e.g. "the speech service was busy". */
export function plainListenProblem(r: { error?: string; code?: number } | null | undefined): string {
  if (!r?.error) return "nothing was heard";
  const c = listenCode(r);
  if (c !== undefined && CODE_WORDS[c]) return CODE_WORDS[c];
  if (isTimeout(r)) return "listening timed out";
  if (/permission/i.test(r.error)) return "DanDroid doesn't have microphone permission";
  return c !== undefined ? `listening failed (code ${c})` : "listening failed";
}

/** What happened, for a person: the reason, the code (for support) and what was tried. */
export function listenFailureMessage(r: { error?: string; code?: number } | null | undefined, tries: number): string {
  const why = plainListenProblem(r);
  const code = listenCode(r);
  const tail = tries > 1 ? ` I tried ${tries} times, including another speech option, but it didn't work.` : "";
  return `I couldn't listen: ${why}${code !== undefined ? ` (code ${code})` : ""}.${tail}`;
}

export interface ListenOption {
  name: string;
  run: () => Promise<ListenReply>;
}

export interface RetryResult {
  reply: ListenReply;
  attempts: ListenAttempt[];
  /** Set when every option failed: one plain message for the person. */
  message?: string;
}

/**
 * Runs the first option, retrying a recoverable failure up to `retries` times
 * (short backoff between), then each next option once. A reply with no error
 * (even with no words) ends it — that's "nothing heard", not a failure.
 */
export async function listenWithRetry(
  options: ListenOption[],
  cfg: { retries?: number; backoffMs?: number[]; sleep?: (ms: number) => Promise<void>; stop?: () => boolean } = {},
): Promise<RetryResult> {
  const retries = cfg.retries ?? 2;
  const backoff = cfg.backoffMs ?? [250, 600];
  const sleep = cfg.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const attempts: ListenAttempt[] = [];
  let last: ListenReply = { error: "No speech option is available." };
  let total = 0;
  for (let o = 0; o < options.length; o++) {
    const opt = options[o];
    const max = o === 0 ? retries : 0;
    for (let n = 0; n <= max; n++) {
      if (cfg.stop?.()) return { reply: last, attempts };
      total++;
      let r: ListenReply;
      try {
        r = await opt.run();
      } catch (e) {
        r = { error: (e as Error).message };
      }
      if (!r.error || r.missed) {
        attempts.push({ option: opt.name, status: (r.text ?? "").trim() ? "ok" : "nothing-heard" });
        return { reply: r, attempts };
      }
      last = r;
      if (r.blocked) {
        attempts.push({ option: opt.name, status: "failed" });
        return { reply: r, attempts, message: r.error };
      }
      const more = isRecoverable(r) && n < max;
      attempts.push({ option: opt.name, status: more ? "retry" : "failed", code: listenCode(r), kind: isTimeout(r) && listenCode(r) === undefined ? "timeout" : undefined });
      if (!more) break; // not worth another try here: on to the next option
      await sleep(backoff[Math.min(n, backoff.length - 1)] ?? 500);
    }
  }
  return { reply: last, attempts, message: listenFailureMessage(last, total) };
}
