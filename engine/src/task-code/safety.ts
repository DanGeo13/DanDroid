const MAX_SCRIPT_CHARS = 6000;
// ---------------- Safety checks ----------------

export const SECRET_LIKE: RegExp[] = [
  /\bsk-[A-Za-z0-9_-]{16,}/,
  /\bAKIA[0-9A-Z]{12,}/,
  /\bgh[pousr]_[A-Za-z0-9]{20,}/,
  /\bxox[abprs]-[A-Za-z0-9-]{10,}/,
  /\bAIza[0-9A-Za-z_-]{20,}/,
  /\bBearer\s+[A-Za-z0-9._~+/=-]{16,}/i,
  /\b(passw(or)?d|passcode|one[- ]?time code|otp|api[_-]?key|secret)\b["']?\s*[:=]\s*["']?[^\s"',}]{4,}/i,
  /-----BEGIN [A-Z ]*PRIVATE KEY/,
  /(api[_-]?key|secret|passw(or)?d|passwd|token|auth)["']?\s*[:=]\s*["'`][^"'`\s]{6,}["'`]/i,
  /[?&](api[_-]?key|key|token|access_token|password|secret|auth)=[A-Za-z0-9._~%-]{8,}/i,
  /:\/\/[^/\s:@]+:[^/\s@]+@/,
  /["'`][A-Za-z0-9+/_=-]{32,}["'`]/,
];

/** A short reason if the script shouldn't be saved, otherwise null. */
export function scriptProblem(code: string): string | null {
  if (!code.trim()) return "The script is empty.";
  if (code.length > MAX_SCRIPT_CHARS) return "The script is too long.";
  if (SECRET_LIKE.some((re) => re.test(code))) return "The script contains something that looks like a key or password.";
  return null;
}
