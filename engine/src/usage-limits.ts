import { collection } from "./store.ts";
import { getBot } from "./bots.ts";
import { listRoutines } from "./routines.ts";
import { notifyUser } from "./notify.ts";
import { renamedProvider, settings, type ProviderConfig } from "./settings.ts";
import { isSignedIn } from "./subscriptions.ts";
import { fmtLong } from "./time.ts";

/**
 * Early warning for AI usage limits.
 *  - Where an AI reports how much you've used (Claude does, while it works),
 *    one alert at about 90% used: which AI, when it resets, and which
 *    scheduled routines are due before then.
 *  - When a limit is hit (any AI), one alert with the reset time and the next
 *    option. Where we can't tell how much is used, only this one is sent.
 * At most one of each per reset period.
 */
export const WARN_AT = 0.9;
/** If an AI doesn't say when it resets, assume this long before telling you again. */
const UNKNOWN_RESET_MS = 5 * 3600_000;

/** What an AI told us about your usage. */
export interface UsageReport {
  /** 0–1: how much of the limit is used (when reported). */
  used?: number;
  /** When the limit resets (ms since 1970). */
  resetsAt?: number;
  /** Which limit, e.g. "five_hour" or "seven_day". */
  window?: string;
  /** The AI says the limit is reached. */
  limited?: boolean;
  /** The AI says you're close to the limit (without saying how close). */
  warning?: boolean;
}

/** Reset periods already announced: "provider|kind|window" → when that period ends. */
const sent = collection<Record<string, number>>("usage-limit-alerts", {});
const nearUntil = new Map<string, number>();
export const nearLimit = (providerId: string) => (nearUntil.get(providerId) ?? 0) > Date.now();

/** AIs that said their allowance is used up, and until when (half an hour at a time when they don't say). */
const usedUp = collection<Record<string, { until: number; known: boolean }>>("usage-used-up", {});
const TRY_AGAIN_MS = 30 * 60_000;
/** When this AI can be used again, if it said it has run out; undefined when it hasn't. */
export function outUntil(providerId: string, nowMs = Date.now()): { until: number; known: boolean } | undefined {
  const x = usedUp.get()[providerId];
  return x && x.until > nowMs ? x : undefined;
}
/** It answered, so it isn't used up. */
export function noteWorks(providerId: string) {
  if (usedUp.get()[providerId]) usedUp.update((m) => void delete m[providerId]);
}

/** Makes a number of seconds or milliseconds since 1970 into milliseconds. */
const toMs = (n: number) => (n < 1e11 ? n * 1000 : n);

/** Reads a reset time out of an error message ("…|1730000000", "try again in 2 hours 5 minutes", an ISO time). */
export function parseResetTime(text: string, nowMs = Date.now()): number | undefined {
  const epoch = text.match(/\|(\d{10,13})\b/);
  if (epoch) return toMs(Number(epoch[1]));
  const iso = text.match(/\d{4}-\d\d-\d\dT\d\d:\d\d(:\d\d(\.\d+)?)?(Z|[+-]\d\d:?\d\d)/);
  if (iso && !isNaN(Date.parse(iso[0]))) return Date.parse(iso[0]);
  const d = text.match(/\bin\s+(?:(\d+)\s*(?:days?|d)\b)?[\s,and]*(?:(\d+)\s*(?:hours?|hrs?|h)\b)?[\s,and]*(?:(\d+)\s*(?:minutes?|mins?|m)\b)?/i);
  if (d && (d[1] || d[2] || d[3])) return nowMs + (Number(d[1] ?? 0) * 1440 + Number(d[2] ?? 0) * 60 + Number(d[3] ?? 0)) * 60_000;
  return undefined;
}

/** Does this error mean "you've used up your allowance"? */
export const isLimitError = (text: string) => /usage limit|limit reached|reached (your|the) .{0,30}limit|hit your .{0,30}limit|rate.?limit|too many requests|quota|HTTP 429|exceeded your/i.test(text);

const windowName = (w?: string) => (w === "five_hour" ? "5-hour " : w === "seven_day" || w?.startsWith("seven_day") ? "weekly " : "");

function whenText(ms?: number, nowMs = Date.now()) {
  if (!ms) return "Reset time unknown";
  const mins = Math.max(1, Math.round((ms - nowMs) / 60_000));
  const left = mins >= 120 ? `${Math.round(mins / 60)} hours` : mins >= 60 ? "about an hour" : `${mins} minutes`;
  return `Resets ${fmtLong(new Date(ms))} (in ${left})`;
}

/** The AI a bot uses (the same choice the chat makes). */
function botProviderId(botId: string): string | undefined {
  const s = settings();
  const bot = getBot(botId);
  return renamedProvider(bot?.providerId ?? null) ?? s.defaultProvider ?? s.providers.find((p) => p.enabled)?.id;
}

/** Enabled routines that run on this AI and are due before `before`. */
export function routinesDueBefore(providerId: string, before: number, from = Date.now()): string[] {
  return listRoutines()
    .filter((r) => r.enabled && r.nextRunAt && Date.parse(r.nextRunAt) > from && Date.parse(r.nextRunAt) < before && botProviderId(r.botId) === providerId)
    .sort((a, b) => Date.parse(a.nextRunAt!) - Date.parse(b.nextRunAt!))
    .map((r) => r.title);
}

/** The next AI to use instead: another one that's switched on and ready. */
export function nextOption(p: ProviderConfig): ProviderConfig | undefined {
  return settings().providers.find((x) => x.id !== p.id && x.enabled && (x.kind !== "subscription" || isSignedIn(x.subId!)));
}

/** Claims this reset period for an alert; false if it was already sent. */
function claim(key: string, until: number, nowMs: number): boolean {
  if ((sent.get()[key] ?? 0) > nowMs) return false;
  sent.update((m) => {
    for (const k of Object.keys(m)) if (m[k] <= nowMs) delete m[k];
    m[key] = until;
  });
  return true;
}

const listText = (items: string[]) => (items.length > 3 ? `${items.slice(0, 3).join(", ")} and ${items.length - 3} more` : items.join(", "));

/** An AI reported its usage: warns once at about 90% used, and again says so if the limit is reached. */
export async function noteUsage(p: ProviderConfig, r: UsageReport, nowMs = Date.now()) {
  if (r.limited) return noteLimitHit(p, { resetsAt: r.resetsAt, window: r.window }, nowMs);
  const near = (r.used ?? 0) >= WARN_AT || (r.used === undefined && r.warning);
  nearUntil.set(p.id, near ? r.resetsAt ?? nowMs + UNKNOWN_RESET_MS : 0);
  if (!near) return;
  const until = r.resetsAt && r.resetsAt > nowMs ? r.resetsAt : nowMs + UNKNOWN_RESET_MS;
  if (!claim(`${p.id}|warn|${r.window ?? ""}`, until, nowMs)) return;
  const due = r.resetsAt ? routinesDueBefore(p.id, r.resetsAt, nowMs) : [];
  const pct = r.used !== undefined ? `about ${Math.round(r.used * 100)}% of its ${windowName(r.window)}usage limit` : `close to its ${windowName(r.window)}usage limit`;
  const parts = [`${p.label} has used ${pct}.`, `${whenText(r.resetsAt, nowMs)}.`];
  parts.push(due.length ? `Routines due before then: ${listText(due)}. They may fail if the limit runs out.` : "No scheduled routines are due before then.");
  await notifyUser({ title: `${p.label} is nearly out of usage`, body: parts.join(" "), type: "usage-limit", source: p.label, priority: "normal", until: new Date(until).toISOString() });
}

/** An AI refused because the limit is used up: one alert with the reset time and what to do next. */
export async function noteLimitHit(p: ProviderConfig, r: { resetsAt?: number; window?: string } = {}, nowMs = Date.now()) {
  nearUntil.set(p.id, r.resetsAt ?? nowMs + UNKNOWN_RESET_MS);
  const known = r.resetsAt !== undefined && r.resetsAt > nowMs;
  usedUp.update((m) => void (m[p.id] = { until: known ? r.resetsAt! : nowMs + TRY_AGAIN_MS, known }));
  const until = r.resetsAt && r.resetsAt > nowMs ? r.resetsAt : nowMs + UNKNOWN_RESET_MS;
  if (!claim(`${p.id}|hit|${r.window ?? ""}`, until, nowMs)) return;
  const next = nextOption(p);
  const nextText = next ? `Next option: switch to ${next.label} in Settings → AI.` : "Next option: wait for the reset, or add another AI in Settings → AI.";
  await notifyUser({ title: `${p.label} has hit its usage limit`, body: `${whenText(r.resetsAt, nowMs)}. ${nextText}`, type: "usage-limit", source: p.label, priority: "normal", until: new Date(until).toISOString() });
}

/** Looks at a failed request and, if it was a usage limit, sends the alert. */
export async function noteFailure(p: ProviderConfig | undefined, message: string) {
  if (!p || !isLimitError(message)) return;
  await noteLimitHit(p, { resetsAt: parseResetTime(message) });
}

