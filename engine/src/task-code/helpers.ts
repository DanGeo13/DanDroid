/**
 * The helpers a saved task script can use, and nothing else (routine-scripts.ts makeHelpers is the implementation).
 * Every helper returns a Promise inside the sandbox, so always `await` it.
 * None of them sends, posts, pays, deletes or changes anything outside DanDroid: a script can't get around approvals.
 */
export interface Helpers {
  /** GET a page as text (at most 10 fetches a run). Throws on a network error or a non-2xx answer. */
  fetchText(url: string): Promise<string>;
  /** GET a page and parse it as JSON. */
  fetchJson<T = unknown>(url: string): Promise<T>;
  /** The connected Google Calendars. */
  calendarList(): Promise<{ calendars: { account: string; name: string; id: string; access: string }[]; problems: unknown[] }>;
  /** Whether anything is booked between two times (ISO strings), and what. */
  calendarBusy(fromISO: string, toISO: string): Promise<{ busy: boolean; event?: string; error?: string }>;
  /** The text of a file DanDroid already holds (by file id). */
  readFile(fileId: string): Promise<string>;
  /** Name, type and size of a file DanDroid holds, or null. */
  describeFile(fileId: string): Promise<unknown>;
  /** The time now, as an ISO string. */
  now(): Promise<string>;
  /** Local time parts: hm "07:30", wd 0 (Sunday) to 6, ymd "2026-12-12". */
  localParts(iso?: string): Promise<{ hm: string; wd: number; ymd: string }>;
  /** A readable date and time ("Saturday 12 December 2026, 9:05 am (UTC+11:00)"). */
  fmtLong(iso?: string): Promise<string>;
  /** Send the person a DanDroid notification (at most 3 a run). */
  notify(title: string, body: string): Promise<boolean>;
  /** This routine's own small saved state from its last run (null the first time). */
  loadState<T = unknown>(): Promise<T | null>;
  /** Save this routine's small state for its next run (JSON, up to 4,000 characters). */
  saveState(value: unknown): Promise<boolean>;
}
