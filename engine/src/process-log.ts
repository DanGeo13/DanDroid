/**
 * "What I did": one plain record of everything DanDroid does, in the shape of a process log —
 *   when · what · who started it (you / DanDroid on its own / a routine) · why · tools used · how it ended.
 * Failures and dead ends are kept, not hidden. It only records; it never changes anything.
 *
 * Sources:
 *   - your requests (each finished task in a chat, from the live activity: activity.ts calls `logTask`);
 *   - routine runs (scheduler.ts), saying whether saved code or the AI did it;
 *   - things DanDroid did on its own: helpers started and closed, settings it changed for you, code it wrote for
 *     a repeating job, and the decision log of automations (proactive/decisions.ts), merged in when read.
 * No message bodies beyond the short request line, never keys, passwords, codes or cookies.
 */
import { collection } from "./store.ts";
import { clip, id as newId } from "./util.ts";

export type Who = "you" | "dandroid" | "routine";
export type Outcome = "done" | "failed" | "stopped" | "waiting" | "skipped";

export interface LogEntry {
  id: string;
  at: string;
  who: Who;
  /** The bot or routine that did it ("Main", "Morning Brief"). */
  by: string;
  what: string;
  why: string;
  tools: string[];
  outcome: Outcome;
  detail?: string;
  /** How long it took, when known. */
  ms?: number;
  /** For time estimates: the kinds of work involved, sorted ("calendar+web-search"). */
  kind?: string;
}

const MAX = 1500;
const store = collection<LogEntry[]>("process-log", []);

/** Things that look like secrets are never written to the log. */
const SECRETISH = /\b(passw(or)?d|passcode|one[- ]?time code|otp|2fa code|verification code|pin)\b\s*[:=]?\s*\S+|\b\d{4,8}\b(?=.*\bcode\b)|\bcode\b(\s+\w+){0,3}\s*[:=]?\s*\d{4,8}\b/gi;
const clean = (t: string, n: number) => clip(String(t ?? "").replace(SECRETISH, "[hidden]").replace(/\s+/g, " ").trim(), n);

export function logAction(e: Omit<LogEntry, "id" | "at"> & { at?: string }): LogEntry {
  const entry: LogEntry = {
    id: newId("log"),
    at: e.at ?? new Date().toISOString(),
    who: e.who,
    by: clean(e.by, 60),
    what: clean(e.what, 160),
    why: clean(e.why, 200),
    tools: [...new Set(e.tools.map((t) => clean(t, 40)).filter(Boolean))].slice(0, 12),
    outcome: e.outcome,
    ...(e.detail ? { detail: clean(e.detail, 300) } : {}),
    ...(e.ms !== undefined && e.ms >= 0 ? { ms: Math.round(e.ms) } : {}),
    ...(e.kind ? { kind: e.kind } : {}),
  };
  store.update((l) => {
    l.push(entry);
    if (l.length > MAX) l.splice(0, l.length - MAX);
  });
  return entry;
}

/** Who started a chat task, from the source of the message that began it. */
export function whoFromSource(source: string | undefined, helper: boolean): Who {
  const s = (source ?? "you").toLowerCase();
  if (s.startsWith("routine")) return "routine";
  if (s === "task") return helper ? "dandroid" : "you";
  if (["you", "voice", "call", "assistant", "share"].includes(s)) return "you";
  return "dandroid";
}

/** A finished chat task (activity.ts). Routine runs are logged by the scheduler instead, so they aren't counted twice. */
export function logTask(t: { title: string; source?: string; botName: string; helper: boolean; status: string; at: string; endedAt: string; steps: { stage: string; source?: string; capability?: string; summary: string }[] }) {
  if ((t.source ?? "").toLowerCase().startsWith("routine")) return;
  const work = t.steps.filter((s) => !["understand", "respond", "complete"].includes(s.stage));
  const tools = work.map((s) => s.source ?? s.capability ?? "").filter(Boolean);
  const caps = [...new Set(work.map((s) => s.capability).filter(Boolean) as string[])].sort();
  const who = whoFromSource(t.source, t.helper);
  logAction({
    who,
    by: t.botName,
    what: t.title,
    why: who === "you" ? "You asked" : who === "routine" ? "Scheduled routine" : t.helper ? "A helper's job" : "DanDroid followed up on its own",
    tools,
    outcome: t.status === "completed" ? "done" : t.status === "cancelled" ? "stopped" : t.status === "blocked" ? "waiting" : "failed",
    ms: Date.parse(t.endedAt) - Date.parse(t.at),
    kind: caps.join("+") || "chat",
    at: t.endedAt,
  });
}

/**
 * About how long a running task has left, from how long similar finished tasks really took: ones that used at least
 * the same kinds of work seen so far (calendar, web search…). Only for longer jobs (similar tasks usually took over a
 * minute) and only with at least 3 of them; otherwise null, so nothing is guessed.
 */
export function estimate(caps: string[], elapsedMs: number): { leftMs: number; typicalMs: number; basedOn: number } | null {
  const want = [...new Set(caps.filter(Boolean))];
  if (!want.length) return null;
  const same = store
    .get()
    .filter((e) => e.outcome === "done" && e.ms !== undefined && e.kind && want.every((c) => e.kind!.split("+").includes(c)))
    .slice(-20)
    .map((e) => e.ms!)
    .sort((a, b) => a - b);
  if (same.length < 3) return null;
  const typicalMs = same[Math.floor(same.length / 2)];
  if (typicalMs < 60_000) return null;
  // Already past the usual time: 0 ("should be nearly done"), never a negative countdown.
  return { leftMs: Math.max(0, typicalMs - elapsedMs), typicalMs, basedOn: same.length };
}

export interface ReadEntry extends LogEntry {
  source: "log" | "decision";
}

/** The log for the last `days`, newest first, with automation decisions merged in. */
export async function processLog(days = 7, at = Date.now()): Promise<{ entries: ReadEntry[]; counts: Record<Who, number>; failures: number }> {
  const from = at - days * 86_400_000;
  const own: ReadEntry[] = store.get().filter((e) => Date.parse(e.at) >= from).map((e) => ({ ...e, source: "log" as const }));
  let decided: ReadEntry[] = [];
  try {
    const { listDecisions } = await import("./proactive/decisions.ts");
    decided = listDecisions(500)
      .filter((d) => Date.parse(d.at) >= from && d.outcome !== "nothing-new")
      .map((d) => ({
        id: d.id,
        at: d.at,
        who: d.source === "routine" ? ("routine" as const) : ("dandroid" as const),
        by: d.name,
        what: d.proposed,
        why: d.why,
        tools: [],
        outcome: d.outcome === "ran" ? ("done" as const) : d.outcome === "asked" || d.outcome === "queued" || d.outcome === "suggested" || d.outcome === "deferred-quiet" ? ("waiting" as const) : ("skipped" as const),
        ...(d.reason || d.response ? { detail: [d.reason, d.response ? `You ${d.response}` : ""].filter(Boolean).join(". ") } : {}),
        source: "decision" as const,
      }));
  } catch {
    /* the decision log is optional */
  }
  const entries = [...own, ...decided].sort((a, b) => b.at.localeCompare(a.at));
  const counts: Record<Who, number> = { you: 0, dandroid: 0, routine: 0 };
  for (const e of entries) counts[e.who]++;
  return { entries, counts, failures: entries.filter((e) => e.outcome === "failed").length };
}

const WHO_LABEL: Record<Who, string> = { you: "You asked", dandroid: "DanDroid, on its own", routine: "A routine" };
const OUTCOME_LABEL: Record<Outcome, string> = { done: "Done", failed: "FAILED", stopped: "Stopped", waiting: "Waiting on you", skipped: "Skipped" };
const cell = (t: string) => t.replace(/\|/g, "/").replace(/\n/g, " ");

/** The log as a Markdown file you can share or keep. */
export async function processLogReport(days = 7, engineVersion = "", at = Date.now()): Promise<string> {
  const { entries, counts, failures } = await processLog(days, at);
  const lines = [
    `# What DanDroid did — the last ${days} day${days === 1 ? "" : "s"}`,
    "",
    `Made ${new Date(at).toLocaleString()}${engineVersion ? ` · engine ${engineVersion}` : ""}.`,
    "",
    `- You asked: ${counts.you}`,
    `- DanDroid did on its own: ${counts.dandroid}`,
    `- Routines: ${counts.routine}`,
    `- Failures: ${failures}`,
    "",
    "| When | What | Who started it | Why | Tools | Result |",
    "|---|---|---|---|---|---|",
    ...entries.map((e) => `| ${new Date(e.at).toLocaleString()} | ${cell(e.what)} | ${WHO_LABEL[e.who]} (${cell(e.by)}) | ${cell(e.why)} | ${cell(e.tools.join(", ") || "—")} | ${OUTCOME_LABEL[e.outcome]}${e.detail ? `: ${cell(e.detail)}` : ""} |`),
    "",
  ];
  return lines.join("\n");
}
