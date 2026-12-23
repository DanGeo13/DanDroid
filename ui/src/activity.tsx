/**
 * Live activity (engine/src/activity.ts): what DanDroid is really doing for a request, step by step, each with a
 * pictogram and words for its source. Only events the engine sent are shown; nothing here is timed or invented.
 */
import type { JSX } from "preact";
import { useEffect, useState } from "preact/hooks";
import { api } from "./api.ts";
import {
  IconBag, IconBell, IconBot, IconBus, IconCalendar, IconCheck, IconChip, IconClip, IconCloudRain, IconCode, IconCoin, IconDb, IconDoc,
  IconGlobe, IconGraph, IconHand, IconMail, IconMemory, IconMouse, IconPhone, IconPin, IconRules, IconScale, IconSearch, IconShield, IconWrench, IconX,
} from "./icons.tsx";

export type ActivityStatus = "queued" | "running" | "completed" | "waiting" | "verifying" | "retrying" | "repairing" | "approval" | "input" | "failed" | "cancelled" | "blocked";
export type Capability =
  | "web-search" | "website" | "browser" | "device" | "local-model" | "memory" | "graph" | "database" | "email" | "calendar" | "finance" | "transport"
  | "weather" | "documents" | "files" | "maps" | "shopping" | "skill" | "rules" | "decision" | "verify" | "codex" | "claude-code" | "security"
  | "notifications" | "approval" | "remote-ai";
export interface Step {
  taskId: string; id: string; parentId?: string; at: string; stage: string; source?: string; capability?: Capability; provider?: string;
  status: ActivityStatus; summary: string; progress?: { done: number; total: number }; considerations?: { text: string; kind: "fact" | "inferred" }[];
  error?: string; retries: number; endedAt?: string;
}
export interface Task { id: string; botId: string; title: string; at: string; status: ActivityStatus; endedAt?: string; providers: string[]; replyId?: string; requestId?: string; steps: Step[] }

export const DONE: ActivityStatus[] = ["completed", "failed", "cancelled", "blocked"];

/** Each capability's pictogram and the words a screen reader says for it. */
export const CAPABILITY: Record<Capability, [() => JSX.Element, string]> = {
  "web-search": [IconSearch, "Web search"], website: [IconGlobe, "Website"], browser: [IconMouse, "Browser"], device: [IconPhone, "This phone"],
  "local-model": [IconChip, "On-phone AI"], memory: [IconMemory, "Memory"], graph: [IconGraph, "Knowledge links"], database: [IconDb, "Saved chats"],
  email: [IconMail, "Email"], calendar: [IconCalendar, "Calendar"], finance: [IconCoin, "Money"], transport: [IconBus, "Transport"],
  weather: [IconCloudRain, "Weather"], documents: [IconDoc, "Documents"], files: [IconClip, "Files"], maps: [IconPin, "Maps"], shopping: [IconBag, "Shopping"],
  skill: [IconWrench, "Skill"], rules: [IconRules, "Rules"], decision: [IconScale, "Comparing"], verify: [IconCheck, "Checking"], codex: [IconCode, "ChatGPT"],
  "claude-code": [IconCode, "Claude Code"], security: [IconShield, "Security"], notifications: [IconBell, "Notifications"], approval: [IconHand, "Your approval"],
  "remote-ai": [IconBot, "Online AI"],
};

const STATUS_WORD: Record<ActivityStatus, string> = {
  queued: "Waiting to start", running: "In progress", completed: "Done", waiting: "Waiting", verifying: "Checking", retrying: "Trying again",
  repairing: "Repairing", approval: "Needs your OK", input: "Needs your answer", failed: "Didn't work", cancelled: "Stopped", blocked: "Blocked",
};

/** Applies one engine "activity" event to a list of tasks (newest last). Pure, so it's easy to test. */
export function applyActivity(tasks: Task[], e: { task: Omit<Task, "steps"> & { steps?: unknown }; step?: Step }): Task[] {
  const i = tasks.findIndex((t) => t.id === e.task.id);
  const prev = i >= 0 ? tasks[i] : { ...e.task, steps: [] as Step[] };
  const { steps: _ignored, ...meta } = e.task;
  let steps = prev.steps;
  if (e.step) {
    const j = steps.findIndex((s) => s.id === e.step!.id);
    steps = j >= 0 ? steps.map((s, k) => (k === j ? e.step! : s)) : [...steps, e.step];
  }
  const next: Task = { ...prev, ...meta, steps };
  const out = i >= 0 ? tasks.map((t, k) => (k === i ? next : t)) : [...tasks, next];
  return out.slice(-30);
}

function Mark({ s }: { s: ActivityStatus }) {
  if (s === "completed") return <span class="act-mark done"><IconCheck /></span>;
  if (s === "failed" || s === "blocked" || s === "cancelled") return <span class="act-mark bad"><IconX /></span>;
  if (s === "approval" || s === "input") return <span class="act-mark ask"><IconHand /></span>;
  return <span class="act-mark live" aria-hidden="true"><i /></span>;
}

function StepRow({ s }: { s: Step }) {
  const [Icon, label] = CAPABILITY[s.capability ?? "skill"] ?? CAPABILITY.skill;
  return (
    <li class={`act-step ${s.status}`}>
      <span class="act-ico" role="img" aria-label={label}>
        <Icon />
      </span>
      <span class="act-text">
        <span class="act-summary">{s.summary}</span>
        {s.progress ? <span class="act-sub">{s.progress.done} of {s.progress.total}</span> : null}
        {s.error && s.status === "failed" ? <span class="act-sub">{s.error}</span> : null}
        {s.considerations?.length ? (
          <span class="act-sub">
            {s.considerations.map((c) => (
              <span class="act-consider">
                {c.kind === "inferred" ? "Likely: " : ""}
                {c.text}
              </span>
            ))}
          </span>
        ) : null}
      </span>
      <span class="visually-hidden">{STATUS_WORD[s.status]}</span>
      <Mark s={s.status} />
    </li>
  );
}

/** While a request is being worked on: the real steps so far, newest at the bottom, the latest few in view. */
export function LiveActivity({ task }: { task: Task }) {
  const [all, setAll] = useState(false);
  const steps = task.steps;
  const shown = all ? steps : steps.slice(-5);
  const hidden = steps.length - shown.length;
  const latest = [...steps].reverse().find((s) => !DONE.includes(s.status)) ?? steps.at(-1);
  // About how long jobs like this take, from similar finished ones (only for longer jobs; nothing when there's no
  // honest estimate). Asked again as new kinds of steps appear, never on a timer.
  const [eta, setEta] = useState<{ typicalMs: number; basedOn: number } | null>(null);
  useEffect(() => {
    let live = true;
    void api(`live-activity/task/${task.id}/estimate`).then((r) => live && setEta(r.estimate)).catch(() => {});
    return () => void (live = false);
  }, [task.id, steps.length]);
  const started = new Date(task.at).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  return (
    <div class="act live" aria-label="What I'm doing">
      {eta ? (
        <p class="act-eta">
          Jobs like this usually take about {Math.max(1, Math.round(eta.typicalMs / 60_000))} min · started {started}
        </p>
      ) : null}
      {hidden > 0 ? (
        <button class="act-more" onClick={() => setAll(true)}>
          {hidden} earlier {hidden === 1 ? "step" : "steps"}
        </button>
      ) : null}
      <ol class="act-list">
        {shown.map((s) => (
          <StepRow s={s} key={s.id} />
        ))}
      </ol>
      {/* One polite announcement for the current step, not a stream of them. */}
      <span class="visually-hidden" role="status" aria-live="polite">
        {latest ? `${latest.summary}. ${STATUS_WORD[latest.status]}.` : ""}
      </span>
    </div>
  );
}

const PROVIDER_WORD: Record<string, string> = {
  native: "built-in functions", typescript: "local TypeScript", "local-model": "local AI", "external-api": "information services",
  browser: "the browser", "codex-dev": "ChatGPT (building)", "claude-dev": "Claude Code (building, before 0.17.87)", "codex-review": "ChatGPT (reviewing)",
  "claude-review": "Claude Code (reviewing, before 0.17.87)", "remote-ai": "an online AI",
};

/** Under a finished reply: how it was done, collapsed until tapped. */
export function TaskDetails({ task }: { task: Task }) {
  const [open, setOpen] = useState(false);
  if (!task.steps.length) return null;
  const who = task.providers.map((p) => PROVIDER_WORD[p] ?? p);
  return (
    <div class="act done-task">
      <button class="act-toggle" aria-expanded={open} onClick={() => setOpen(!open)}>
        How this was done · {task.steps.length} {task.steps.length === 1 ? "step" : "steps"}
      </button>
      {open ? (
        <>
          {who.length ? <p class="act-who">Done with {who.join(", ")}.</p> : null}
          <ol class="act-list">
            {task.steps.map((s) => (
              <StepRow s={s} key={s.id} />
            ))}
          </ol>
        </>
      ) : null}
    </div>
  );
}
