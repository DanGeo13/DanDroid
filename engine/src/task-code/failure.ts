/** `answer`: what the code said anyway, having handled the outage itself (e.g. "The site is down"). */
export class TemporaryFailure extends Error {
  constructor(readonly answer?: string) { super("A service was temporarily unavailable."); }
}

const network = new Set(["ENOTFOUND", "EAI_AGAIN", "ENETDOWN", "ENETUNREACH", "EHOSTUNREACH",
  "ECONNREFUSED", "ECONNRESET", "ETIMEDOUT", "EPIPE", "UND_ERR_SOCKET", "UND_ERR_CONNECT_TIMEOUT",
  "UND_ERR_HEADERS_TIMEOUT", "UND_ERR_BODY_TIMEOUT", "BRIDGE_UNAVAILABLE"]);

// Only inspect errors from host helpers. Sandbox text is never evidence of an outage.
export function temporary(e: unknown): boolean {
  if (!(e instanceof Error)) return false;
  const { status, code } = e as Error & { status?: number; code?: string };
  if (status !== undefined) return [408, 425, 429].includes(status) || (status >= 500 && status < 600);
  return e instanceof TemporaryFailure || e.name === "TimeoutError" || network.has(code ?? "") ||
    (e.cause instanceof Error && network.has((e.cause as NodeJS.ErrnoException).code ?? ""));
}

export const day = 86400000;
/** When to try writing the code again: 1, 3, 7 then 14 days, and after that once a month. Never "never". */
export const nextRepair = (tries: number) => Date.now() + ([1, 3, 7, 14][tries] ?? 30) * day;

/** Minutes to wait before running the same saved code again after an outage. */
export const OUTAGE_WAITS = [1, 5, 15];

export function repairLine(at?: number) {
  if (!at) return "Saved code is paused";
  if (at <= Date.now()) return "Saved code is being fixed (after the next good AI answer)";
  const d = new Date(at);
  const month = "Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec".split(" ")[d.getMonth()];
  return `Saved code is being fixed (next try ${d.getDate()} ${month})`;
}
