/**
 * The helpers a saved task script can use, and nothing else (routine-scripts.ts makeHelpers is the implementation).
 * Every helper returns a Promise inside the sandbox, so always `await` it.
 * None of them sends, posts, pays, deletes or changes anything outside DanDroid: a script can't get around approvals.
 * (suggestTask only adds a suggestion to Tasks, which the person accepts or dismisses.)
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
  /** Recent messages and emails on the Reply Desk (newest and most urgent first, at most 50). */
  messages(opts?: { needsReply?: boolean; sinceHours?: number }): Promise<Message[]>;
  /** The phone's notifications from the last 1 to 72 hours (optionally one app), newest first. */
  phoneNotifications(sinceHours: number, app?: string): Promise<PhoneNote[]>;
  /** A read-only Gmail search (Gmail's own search words, e.g. "newer_than:7d from:shop.example"). At most 5 a run. */
  emailSearch(query: string, max?: number): Promise<{ messages: Email[]; problems: string[] }>;
  /** Events between two times (at most 31 days), optionally only calendars whose name contains `calendarName`. */
  calendarEvents(fromISO: string, toISO: string, calendarName?: string): Promise<{ events: CalendarEvent[]; problems: string[] }>;
  /** Suggest a task in Tasks → Suggested; the person accepts or dismisses it. At most 3 a run. */
  suggestTask(title: string, why: string): Promise<"suggested" | "already on the list">;
  /** The person's to-do list (open tasks and suggestions). Can't be used together with fetchText or fetchJson. */
  tasks(): Promise<Task[]>;
  /** Unpaid bills from Payday due up to `days` ahead (default 14), overdue ones included. Whole cents. Can't be used with fetchText or fetchJson. */
  bills(days?: number): Promise<{ nextPayDate: string | null; bills: Bill[] }>;
  /** One day's forecast: today, tomorrow, a weekday or YYYY-MM-DD, at home or a named place. At most 7 a run. */
  forecast(day?: string, place?: string): Promise<Forecast>;
  /** Official weather warnings that affect the person's plans (the last check; throws when there isn't a recent one). */
  weatherWarnings(): Promise<{ checkedAt: string | null; warnings: string[] }>;
  /** For routines that run when an alert arrives: the alert's text (type, from, priority, title, body), or null. */
  alert(): Promise<string | null>;
}

/** Text that looks like a one-time code, key or password arrives as this instead. */
export type Hidden = "[hidden: looks like a code, key or password]";
export interface Message { id: string; service: string; sender: string; conversation: string; subject: string; text: string; at: string; needsReply: boolean; status: string }
export interface PhoneNote { id: string; app: string; title: string; text: string; conversation: string; at: string }
export interface Email { id: string; threadId: string; from: string; subject: string; text: string; at: string; unread: boolean }
export interface CalendarEvent { calendar: string; title: string; start: string; end: string; allDay: boolean; location: string }
export interface Task { title: string; due: string | null; important: boolean; group: "important" | "can wait" | "suggested" }
export interface Bill { title: string; dueDate: string; amountCents: number; frequency: string }
export interface Forecast { place: string; date: string; min: number; max: number; rainChance: number | null; rainMm: number | null; windKmh: number | null; uv: number | null; summary: string | null }
