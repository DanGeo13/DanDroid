import { listRoutines, createRoutine, listRuns as routineRuns } from "../routines.ts";
import { describeSchedule, nextOccurrence } from "../schedule.ts";
import { listWorkflows, loadVersion } from "../workflow/registry.ts";
import { listRuns as workflowRuns } from "../workflow/runner.ts";
import { cardOf, pendingItems } from "../workflow/approvalQueue.ts";
import { describeTrigger } from "../workflow/workflowEditor.ts";
import { scheduledNext } from "../workflow/triggerManager.ts";
import { listBots } from "../bots.ts";
import { settings } from "../settings.ts";
import { feature } from "../features.ts";
import { readMemory } from "../memory.ts";
import { coreSections, SECTIONS } from "../memory-layers/core.ts";
import { graph } from "../memory-layers/layers.ts";
import { listFacts, listSummaries } from "../workflow/facts.ts";
import { ACTION_KINDS, consentFor, dayStart, automationTokensToday, policy, type ActionKind } from "./policy.ts";
import { actionsToday, listDecisions } from "./decisions.ts";
import { heartbeatState } from "./heartbeat.ts";

/** Everything the Automations screen shows: routines and workflows, next run, last result, guard rails, decisions. */
export function automationsOverview() {
  const routines = listRoutines().map((r) => {
    const last = routineRuns(r.id, 1)[0];
    return {
      kind: "routine" as const,
      id: r.id,
      name: r.title,
      when: (() => {
        try {
          return describeSchedule(r.schedule);
        } catch {
          return "On a schedule";
        }
      })(),
      enabled: r.enabled,
      nextRunAt: r.enabled ? r.nextRunAt ?? null : null,
      last: last ? { status: last.status, at: last.finishedAt ?? last.queuedAt, note: last.error ?? last.result?.slice(0, 160) ?? "" } : r.lastResult ? { status: r.lastResult.status, at: r.lastResult.at, note: r.lastResult.summary } : null,
      usesAi: r.mode !== "script",
    };
  });
  const next = scheduledNext();
  const runs = workflowRuns(300);
  const workflows = listWorkflows().flatMap((w) => {
    try {
      const json = loadVersion(w.id).json;
      const last = runs.find((r) => r.workflowId === w.id);
      return [{
        kind: "workflow" as const,
        id: w.id,
        name: json.name,
        when: describeTrigger(json.trigger),
        enabled: w.enabled,
        nextRunAt: w.enabled && json.trigger.type === "schedule" ? next[`${w.id}@v${json.version ?? w.activeVersion}`] ?? null : null,
        last: last ? { status: last.status, at: last.endedAt ?? last.startedAt, note: last.error ?? last.summary ?? "" } : null,
        usesAi: false,
      }];
    } catch {
      return [];
    }
  });
  const p = policy();
  return {
    guardRails: {
      on: feature("proactive.codo"),
      dailyActionLimit: p.dailyActionLimit,
      actionsToday: actionsToday(dayStart(new Date())),
      dailyTokenBudget: p.dailyTokenBudget,
      tokensToday: automationTokensToday(),
      quietHours: settings().quietHours,
      consent: (Object.keys(ACTION_KINDS) as ActionKind[]).map((k) => ({ kind: k, label: ACTION_KINDS[k].label, canAuto: ACTION_KINDS[k].canAuto, value: consentFor(k) })),
    },
    heartbeat: heartbeatState(),
    automations: [...routines, ...workflows],
    waiting: pendingItems().map((q) => ({ id: q.id, title: q.title, detail: q.detail, kind: q.kind, options: q.options, editable: q.editable, createdAt: q.createdAt, cardId: cardOf(q.id) ?? null })),
    decisions: listDecisions(60),
    templates: TEMPLATES.map(({ id, title, when, description }) => ({ id, title, when, description, added: listRoutines().some((r) => r.title === title) })),
  };
}

// ---------------- Suggested automations (added only when you tap Add) ----------------

const TEMPLATES = [
  {
    id: "eod-review",
    title: "End-of-day review",
    when: "Weekdays at 17:30",
    description: "What got done today, what's still open, and tomorrow's first three things.",
    schedule: { kind: "weekly", days: [1, 2, 3, 4, 5], time: "17:30" },
    prompt: "End-of-day review. Using today's chat, calendar and anything DanDroid did today: list (1) what got done, (2) what's still open or waiting on someone, (3) the first three things for tomorrow morning, with times from tomorrow's calendar. Short bullet points. Don't send or change anything.",
  },
  {
    id: "weekly-summary",
    title: "Weekly summary",
    when: "Fridays at 16:00",
    description: "The week in a few lines: done, slipped, next week's big items.",
    schedule: { kind: "weekly", days: [5], time: "16:00" },
    prompt: "Weekly summary. Look back over this week's chats, calendar, routines and workflow results. Give: the main things done, anything that slipped or failed (with why, if known), and next week's three biggest items from the calendar. Under 200 words. Don't send or change anything.",
  },
] as const;

export function addTemplate(templateId: string, botId?: string) {
  const t = TEMPLATES.find((x) => x.id === templateId);
  if (!t) throw new Error("Unknown suggestion.");
  if (listRoutines().some((r) => r.title === t.title)) throw new Error(`"${t.title}" is already set up.`);
  const bots = listBots();
  const owner = botId ?? (bots.find((b) => b.pinned && !b.hidden) ?? bots[0])?.id;
  if (!owner) throw new Error("No bot to run it.");
  return createRoutine({ botId: owner, title: t.title, prompt: t.prompt, schedule: { ...t.schedule, days: [...t.schedule.days] } as any, allowedTools: ["calendar_list", "memory_search", "routine_list", "routine_history"] });
}

// ---------------- MEMORY.md (read-only export; see docs/memory/MEMORY.md.schema.md) ----------------

/** Lines that look like a secret are never exported (passwords, codes, keys, cookies, tokens). */
const SECRETISH = /\b(password|passcode|passwd|pin code|one[- ]time code|otp|2fa code|verification code|api[- ]?key|secret|cookie|session token|bearer|token)\b|\bsk-[A-Za-z0-9_-]{8,}|\bghp_[A-Za-z0-9]{8,}/i;
const safe = (text: string) => text.split("\n").filter((l) => !SECRETISH.test(l)).join("\n");

/** Phase 3 sections, only when they have something in them (so the file is unchanged for people who don't use them). */
function layeredSections(): string[] {
  const out: string[] = [];
  const core = Object.entries(coreSections()).filter(([, v]) => v.trim());
  if (core.length) out.push(`## Core memory\n\n${core.map(([k, v]) => `### ${SECTIONS[k as keyof typeof SECTIONS]}\n\n${safe(v)}`).join("\n\n")}\n`);
  const links = graph(null).filter((e) => !SECRETISH.test(`${e.from} ${e.rel} ${e.to}`));
  if (links.length) out.push(`## Connections\n\n${links.slice(0, 300).map((e) => `- ${e.from} — ${e.rel} — ${e.to}`).join("\n")}\n`);
  return out;
}

export function memoryMarkdown(): string {
  const facts = listFacts().filter((f) => !SECRETISH.test(f.text));
  const cats = [...new Set(facts.map((f) => f.category))].sort();
  const bots = listBots();
  const section = (title: string, body: string) => `## ${title}\n\n${body.trim() || "_(empty)_"}\n`;
  return [
    "# MEMORY.md",
    "",
    `_Exported from DanDroid ${new Date().toISOString().slice(0, 16).replace("T", " ")}. Read-only copy: edit memory in DanDroid (Settings → Memory, Activity → Forget)._`,
    "",
    section("About me", safe(readMemory("about-me"))),
    section("Facts", cats.map((c) => `### ${c}\n\n${facts.filter((f) => f.category === c).map((f) => `- ${f.text} <!-- ${f.id} ${f.createdAt.slice(0, 10)} -->`).join("\n")}`).join("\n\n")),
    ...bots.map((b) => section(`Bot notes: ${b.name}`, safe(readMemory(b.id)))),
    section("Recent workflow results", safe(listSummaries().slice(0, 30).map((s) => `- ${s.text}`).join("\n"))),
    ...layeredSections(),
  ].join("\n");
}

// ---------------- Schedule view (Phase 4) ----------------

/** Every automatic run due in the next `days` days (enabled routines with a clock schedule, scheduled workflows), soonest first. */
export function upcoming(days = 7, from = new Date()) {
  const until = from.getTime() + Math.min(31, Math.max(1, days)) * 86_400_000;
  const out: { at: string; kind: "routine" | "workflow"; id: string; name: string }[] = [];
  for (const r of listRoutines()) {
    if (!r.enabled || r.schedule.kind === "alert") continue;
    let t = new Date(from);
    for (let i = 0; i < 60; i++) {
      const o = nextOccurrence(r.schedule, t);
      if (!o || o.at.getTime() > until) break;
      out.push({ at: o.at.toISOString(), kind: "routine", id: r.id, name: r.title });
      t = new Date(o.at.getTime() + 1000);
    }
  }
  const next = scheduledNext();
  for (const w of listWorkflows()) {
    const at = next[w.id];
    if (w.enabled && at && Date.parse(at) <= until) out.push({ at, kind: "workflow", id: w.id, name: w.name ?? w.id });
  }
  return out.sort((a, b) => a.at.localeCompare(b.at)).slice(0, 300);
}
