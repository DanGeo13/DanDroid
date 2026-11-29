/** Gmail milliseconds, or the connector's message timestamp (ISO/Unix).
 * Never substitutes the current time or a sender-authored Date header: those
 * would let a late older export overwrite a newer correction.
 */
export function exportMessageTimestamp(...sources: unknown[]): number | null {
  for (const source of sources) {
    if (!source || typeof source !== "object") continue;
    const record = source as Record<string, unknown>;
    for (const name of ["internalDate", "internal_date", "messageTimestamp", "message_timestamp"]) {
      const raw = record[name];
      if (typeof raw !== "string" && typeof raw !== "number") continue;
      const text = String(raw).trim();
      let ms: number;
      if (/^\d{10,13}$/.test(text)) {
        ms = Number(text);
        if (name !== "internalDate" && name !== "internal_date" && text.length === 10) ms *= 1000;
      } else if (/^20\d{2}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/.test(text)) {
        ms = Date.parse(text);
        const day = text.slice(0, 10);
        if (!Number.isFinite(Date.parse(day)) || new Date(day).toISOString().slice(0, 10) !== day) continue;
      } else continue;
      if (Number.isSafeInteger(ms) && ms >= 946684800000 && ms <= 8640000000000000) return ms;
    }
  }
  return null;
}
