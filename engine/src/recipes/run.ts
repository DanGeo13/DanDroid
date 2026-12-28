import { asBody, makeHelpers, runSandboxed } from "../routine-scripts.ts";
import { toJavaScript } from "../task-code/typescript.ts";
import { logAction } from "../process-log.ts";
import { looksLikeCode, looksSecret } from "../audit.ts";
import { parts } from "./match.ts";
import { fresh } from "./fresh.ts";
import { temporary } from "../task-code/failure.ts";
import { get, update } from "./store.ts";
import type { Recipe, Slots } from "./types.ts";

const hidden = "[hidden: looks like a code, key or password]";
function clean(raw: string, limit: number) {
  const sensitive = (text: string) => looksSecret(text) || looksLikeCode(text);
  const lines = raw.trim().split(/\r?\n/);
  const masked = lines.map((line) => (sensitive(line) ? hidden : line));
  // Also catch credentials split across lines, without masking unrelated rows.
  if (
    sensitive(
      masked
        .map((line) => (line === hidden ? "" : line))
        .join(" ")
        .replace(/\s+/g, " "),
    )
  )
    return hidden;
  return masked.join("\n").slice(0, limit);
}

export const allowed = new Map<string, string[]>([
  ["web_fetch", ["fetchText", "fetchJson"]],
  ["file_read", ["readFile", "describeFile"]],
  ["calendar_list", ["calendarList"]],
  ["calendar_conflict", ["calendarBusy"]],
  ["calendar_day", ["calendarEvents"]],
  ["reply_desk_list", ["messages"]],
  ["phone_notifications", ["phoneNotifications"]],
  ["task_list", ["tasks"]],
  ["upcoming_bills", ["bills"]],
  ["weather_forecast", ["forecast"]],
  ["weather_warnings", ["weatherWarnings"]],
]);
export const common = ["now", "localParts", "fmtLong", "loadState", "saveState", "notify", "suggestTask"];

interface Context {
  signal: AbortSignal;
  canUse(name: string): boolean;
  limitMs?: number;
  /** The wait before trying once more after an outage. */
  waitMs?: number;
}

export async function runRecipe(r: Recipe, slots: Slots, ctx: Context): Promise<string | null> {
  const { signal } = ctx;
  signal.throwIfAborted();
  if (get(r.id) !== r || r.disabled || r.stats.failsInARow >= 3 || r.tools.some((t) => !allowed.has(t) || !ctx.canUse(t)))
    return null;
  // Even an approved website must never receive values from a private helper or previous private state.
  if (r.tools.includes("web_fetch") && r.tools.some((t) => t !== "web_fetch")) return null;
  const cache = fresh(r, slots);
  const stats = { ...r.stats, runs: r.stats.runs + 1, lastRunAt: new Date().toISOString() };
  const log = { who: "you" as const, by: r.title, why: "Repeated chat request", tools: r.tools };
  try {
    let text = cache?.text;
    if (!text) {
      const pending: Array<() => unknown> = [];
      const result = await execute(r, slots, signal, ctx.limitMs, pending).catch(async (error) => {
        if (!temporary(error)) throw error;
        await new Promise((resolve) => setTimeout(resolve, ctx.waitMs ?? 2000));
        signal.throwIfAborted();
        pending.length = 0;
        return execute(r, slots, signal, ctx.limitMs, pending);
      });
      signal.throwIfAborted();
      if (get(r.id) !== r) return null;
      text = clean(result, 2000);
      for (const apply of pending) {
        signal.throwIfAborted();
        if (get(r.id) !== r) return null;
        await apply();
      }
      signal.throwIfAborted();
      if (get(r.id) !== r) return null;
      cache?.save?.(text);
    }
    update(r.id, {
      needsRewrite: undefined,
      stats: { ...stats, ok: stats.ok + 1, failsInARow: 0, lastOkAt: stats.lastRunAt, aiCallsSaved: stats.aiCallsSaved + 1 },
    });
    logAction({ ...log, outcome: "done", what: "Used saved code: " + r.title });
    return text;
  } catch (error) {
    signal.throwIfAborted();
    if (get(r.id) !== r) return null;
    if (temporary(error)) {
      // An outage isn't the code's fault: no failure is counted and nothing is rewritten.
      logAction({ ...log, outcome: "failed", what: `A website or service was unavailable; asked the AI instead: ${r.title}` });
      return null;
    }
    const reason = clean(error instanceof Error ? error.message : String(error), 160) || "script error";
    update(r.id, { needsRewrite: reason, stats: { ...stats, failsInARow: stats.failsInARow + 1 } });
    logAction({
      ...log,
      outcome: "failed",
      detail: reason,
      what: `Saved code failed (${reason}); asked the AI instead: ${r.title}`,
    });
    return null;
  }
}

// Without a caller-owned queue the held effects are discarded.
export async function execute(
  r: Recipe,
  slots: Slots,
  signal: AbortSignal,
  limitMs?: number,
  pending?: Array<() => unknown>,
) {
  const all = makeHelpers({ ...r, id: "recipe:" + r.id }, undefined, r.hosts ?? [], r.readOnly ? [] : (pending ?? []));
  const reads = r.tools.flatMap((t) => allowed.get(t)!);
  let read = false,
    clock = false,
    usedSlots = false;
  const helpers = Object.fromEntries(
    [...common, ...reads].map((name) => [
      name,
      async (...args: unknown[]) => {
        signal.throwIfAborted();
        if (pending && get(r.id) !== r) throw new Error("Recipe changed");
        const value = await all[name](...args);
        if (reads.includes(name)) read = true;
        if (name === "now" || (name === "localParts" && !args.length)) clock = true;
        return value;
      },
    ]),
  );
  const text = await runSandboxed(
    asBody(toJavaScript(r.source)),
    {
      ...helpers,
      slots: () => {
        usedSlots = true;
        return slots;
      },
    },
    limitMs,
    signal,
  );
  if (r.readOnly) {
    if (!read || (r.slots.length && !usedSlots)) throw new Error("Missing data or request values");
    if (!clock && !r.slots.some((s) => s.kind === "date") && parts(r.match.examples[0])?.date)
      throw new Error("Missing current date");
  }
  return text;
}
