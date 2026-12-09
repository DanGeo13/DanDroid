import { collection } from "../store.ts";
import { clip, errorText, htmlToText, now } from "../util.ts";
import { nextOccurrence, type Schedule } from "../schedule.ts";
import { listBots } from "../bots.ts";
import { requestNeed } from "../approvals.ts";
import { listWorkflows, loadVersion, supervisionOf, REVIEW_RUNS } from "./registry.ts";
import { listRuns, startRun } from "./runner.ts";
import { restorePending } from "./approvalQueue.ts";
import type { WorkflowJson } from "./types.ts";
import { randomBytes, timingSafeEqual } from "node:crypto";
import { feature } from "../features.ts";
import { resumeDeferred } from "./runner.ts";

/**
 * Triggers decide WHEN a workflow runs, with plain code (never an AI):
 *  - schedule: checked every minute against the workflow's schedule;
 *  - email: new Gmail messages checked every 15 minutes (and at 7 am), matched with keyword rules;
 *  - calendar: upcoming events checked every 15 minutes, matched by title words;
 *  - manual: Run on the Goals screen, or "run my goal…" (which asks to create a workflow when none matches).
 */
const state = collection<{ nextAt: Record<string, string>; seenEmail: string[]; seenEvents: string[]; lastEmailCheck: string; lastCalendarCheck: string }>("wf-triggers", { nextAt: {}, seenEmail: [], seenEvents: [], lastEmailCheck: "", lastCalendarCheck: "" });

const MIN = 60_000;
const active = () =>
  listWorkflows()
    .filter((r) => {
      if (!r.enabled) return false;
      const supervision = supervisionOf(r);
      if (!supervision) return true;
      if (supervision.suspendedAt) return false;
      return supervision.reviews.length >= REVIEW_RUNS ||
        !listRuns(300).some((run) => run.workflowId === r.id && run.version === r.activeVersion &&
          (run.status === "running" || run.status === "waiting"));
    })
    .flatMap((r) => {
      try {
        return [loadVersion(r.id).json];
      } catch {
        return [];
      }
    });

const has = (text: string, list: unknown) => !Array.isArray(list) || list.some((w) => text.toLowerCase().includes(String(w).toLowerCase()));

/** Keyword rules only: every list given must have at least one of its words in that field. */
export function emailMatches(wf: WorkflowJson, e: { from: string; subject: string; body: string }) {
  if (wf.trigger.type !== "email") return false;
  const m = wf.trigger.match as { fromHas?: string[]; subjectHas?: string[]; bodyHas?: string[] };
  if (!m.fromHas && !m.subjectHas && !m.bodyHas) return false;
  return has(e.from, m.fromHas) && has(e.subject, m.subjectHas) && has(e.body, m.bodyHas);
}

/** A new email: run every enabled workflow whose rules match. Nothing matched = nothing happens. */
export async function handleEmail(e: { id: string; from: string; subject: string; body: string; receivedAt?: string }) {
  if (state.get().seenEmail.includes(e.id)) return [];
  state.update((s) => {
    s.seenEmail.push(e.id);
    if (s.seenEmail.length > 3000) s.seenEmail.splice(0, s.seenEmail.length - 3000);
  });
  // Only email that arrived after the workflow was approved (no running on old mail the first time).
  const got = Date.parse(e.receivedAt ?? "") || Date.now();
  const approvedAt = (wfId: string) => {
    const r = listWorkflows().find((x) => x.id === wfId);
    return Date.parse(r?.versions.find((v) => v.version === r.activeVersion)?.approvedAt ?? "") || 0;
  };
  const hits = active().filter((wf) => emailMatches(wf, e) && got >= approvedAt(wf.id) - 60_000);
  return Promise.all(hits.map((wf) => startRun(wf.id, { from: e.from, subject: e.subject, body: clip(e.body, 6000), receivedAt: e.receivedAt ?? now() })));
}

/** A calendar event coming up: run matching workflows once per event. */
export async function handleCalendarEvent(ev: { id: string; title: string; start: string; location?: string }) {
  const startMs = Date.parse(ev.start);
  const out = [];
  for (const wf of active()) {
    if (wf.trigger.type !== "calendar") continue;
    const m = wf.trigger.match as { titleHas: string[]; minutesBefore?: number };
    const key = `${wf.id}|${ev.id}|${ev.start}`;
    if (!has(ev.title, m.titleHas) || state.get().seenEvents.includes(key)) continue;
    if (startMs - Date.now() > (m.minutesBefore ?? 60) * MIN || startMs < Date.now()) continue;
    state.update((s) => {
      s.seenEvents.push(key);
      if (s.seenEvents.length > 2000) s.seenEvents.splice(0, s.seenEvents.length - 2000);
    });
    out.push(await startRun(wf.id, { title: ev.title, start: ev.start, location: ev.location ?? "" }));
  }
  return out;
}

// ---------------- Webhook and file triggers (features.proactive.codo) ----------------

const hooks = collection<Record<string, string>>("wf-hooks", {});
const hookHits = new Map<string, number[]>();

/** The webhook address and secret for a webhook workflow (made on first ask; "rotate" makes a new secret). */
export function hookFor(wfId: string, rotate = false) {
  const wf = active().find((w) => w.id === wfId) ?? (() => {
    try {
      return loadVersion(wfId).json;
    } catch {
      return undefined;
    }
  })();
  if (!wf || wf.trigger.type !== "webhook") throw new Error("That workflow doesn't start from a webhook.");
  if (rotate || !hooks.get()[wfId]) hooks.update((h) => void (h[wfId] = randomBytes(24).toString("hex")));
  return { path: `/api/hooks/${wfId}`, secret: hooks.get()[wfId], header: "x-dandroid-hook", on: feature("proactive.codo") };
}

const same = (a: string, b: string) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));

/** Only short, plain values from the caller (max 20 fields), never code. */
function cleanPayload(v: unknown, depth = 0): unknown {
  if (depth > 3) return null;
  if (typeof v === "string") return clip(v, 2000);
  if (typeof v === "number" || typeof v === "boolean" || v === null) return v;
  if (Array.isArray(v)) return v.slice(0, 20).map((x) => cleanPayload(x, depth + 1));
  if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).slice(0, 20).map(([k, x]) => [clip(k, 40), cleanPayload(x, depth + 1)]));
  return null;
}

/** A webhook call. Refused unless the switch is on, the workflow is enabled and the secret matches; max 30 an hour. */
export async function handleWebhook(wfId: string, secret: string, payload: unknown): Promise<{ status: number; message: string; runId?: string }> {
  if (!feature("proactive.codo")) return { status: 404, message: "Not found" };
  const wf = active().find((w) => w.id === wfId && w.trigger.type === "webhook");
  const want = hooks.get()[wfId];
  if (!wf || !want || !secret || !same(secret, want)) return { status: 404, message: "Not found" };
  const hits = (hookHits.get(wfId) ?? []).filter((t) => Date.now() - t < 3600_000);
  if (hits.length >= 30) return { status: 429, message: "Too many calls this hour." };
  hookHits.set(wfId, [...hits, Date.now()]);
  const run = await startRun(wf.id, { webhook: cleanPayload(payload ?? {}), receivedAt: now() });
  return { status: 202, message: "Started", runId: run.id };
}

/** A file you added or shared to DanDroid: run matching file workflows. */
export async function handleFile(f: { id: string; name: string; mime: string; size: number }) {
  if (!feature("proactive.codo")) return [];
  const hits = active().filter((wf) => {
    if (wf.trigger.type !== "file") return false;
    const m = wf.trigger.match as { nameHas?: string[]; typeHas?: string[] };
    if (!m.nameHas && !m.typeHas) return false;
    return has(f.name, m.nameHas) && has(f.mime, m.typeHas);
  });
  return Promise.all(hits.map((wf) => startRun(wf.id, { fileName: clip(f.name, 200), fileType: f.mime, fileId: f.id, size: f.size })));
}

/** Next time each scheduled workflow will run (for the Automations screen). */
export const scheduledNext = () => ({ ...state.get().nextAt });

/** Schedules: run each scheduled workflow when its next time arrives (missed times while the phone was off run once). */
export async function checkSchedules(at = new Date()) {
  const out = [];
  for (const wf of active()) {
    if (wf.trigger.type !== "schedule") continue;
    const key = `${wf.id}@v${wf.version}`;
    let next = state.get().nextAt[key];
    if (!next) {
      const occ = nextOccurrence(wf.trigger.match as unknown as Schedule, at);
      if (!occ) continue;
      next = new Date(occ.at).toISOString();
      state.update((s) => void (s.nextAt[key] = next!));
    }
    if (Date.parse(next) > at.getTime()) continue;
    const occ = nextOccurrence(wf.trigger.match as unknown as Schedule, new Date(at.getTime() + 1000));
    state.update((s) => {
      if (occ) s.nextAt[key] = new Date(occ.at).toISOString();
      else delete s.nextAt[key];
    });
    out.push(await startRun(wf.id, { scheduledFor: next }));
  }
  return out;
}

/** "Run my goal: …" — a workflow whose name or keywords match runs; otherwise ask, never call an AI silently. */
export async function runGoalText(text: string): Promise<{ ran?: string; asked?: boolean }> {
  const t = String(text ?? "").toLowerCase();
  const wf = active().find((w) => {
    const kws = (w.trigger.type === "manual" && Array.isArray((w.trigger.match as any).keywords) ? (w.trigger.match as any).keywords : []) as string[];
    return t.includes(w.name.toLowerCase()) || kws.some((k) => t.includes(k.toLowerCase()));
  });
  if (wf) {
    await startRun(wf.id, { request: clip(text, 500) });
    return { ran: wf.id };
  }
  const bots = listBots();
  const owner = (bots.find((b) => b.pinned && !b.hidden) ?? bots[0])?.id ?? "";
  const { result } = requestNeed(owner, { kind: "question", title: "No workflow for this. Want me to create one?", detail: clip(text, 300), options: ["Create one", "No thanks"] });
  void result.then(async (r) => {
    if ((r.answer ?? (r.allow ? "Create one" : "")) !== "Create one") return;
    const { draftWorkflow } = await import("./authoring.ts");
    await draftWorkflow(text).catch(() => {});
  });
  return { asked: true };
}

// ---------------- Background checks (code-timed) ----------------

async function pollEmail() {
  if (!active().some((w) => w.trigger.type === "email")) return;
  const { listConnections, argsFor, executeTool } = await import("../composio.ts");
  const accounts = (await listConnections().catch(() => [])).filter((a: any) => a.toolkit === "gmail" && a.status === "ACTIVE");
  for (const a of accounts) {
    try {
      const args = await argsFor("GMAIL_FETCH_EMAILS", { q: { names: ["query", "q"], value: "newer_than:2d -category:promotions -category:social" }, n: { names: ["max_results", "maxResults"], value: 25 } });
      const data = await executeTool("GMAIL_FETCH_EMAILS", args, a.id);
      const list = (data?.messages ?? data?.data?.messages ?? data?.emails ?? []) as any[];
      for (const m of list) {
        const id = String(m.messageId ?? m.message_id ?? m.id ?? "");
        if (!id) continue;
        await handleEmail({ id, from: String(m.sender ?? m.from ?? ""), subject: String(m.subject ?? ""), body: htmlToText(String(m.messageText ?? m.message_text ?? m.snippet ?? "")), receivedAt: m.messageTimestamp ? String(m.messageTimestamp) : undefined });
      }
    } catch (e) {
      console.error(`[workflows] email check: ${errorText(e)}`);
    }
  }
  state.update((s) => void (s.lastEmailCheck = now()));
}

async function pollCalendar() {
  if (!active().some((w) => w.trigger.type === "calendar")) return;
  const { lastDiscovery, discoverCalendars, listEvents } = await import("../calendar.ts");
  const found = lastDiscovery() ?? (await discoverCalendars().catch(() => null));
  for (const c of (found?.calendars ?? []).slice(0, 10)) {
    try {
      for (const ev of await listEvents(c.accountId, c.calendarId, new Date(), new Date(Date.now() + 24 * 3600_000))) {
        if (ev.start?.dateTime) await handleCalendarEvent({ id: String(ev.id), title: String(ev.summary ?? ""), start: ev.start.dateTime, location: ev.location });
      }
    } catch {
      /* one unreadable calendar: keep going */
    }
  }
  state.update((s) => void (s.lastCalendarCheck = now()));
}

let timer: NodeJS.Timeout | undefined;
export function startTriggers() {
  restorePending();
  if (timer) return;
  let tick = 0;
  timer = setInterval(() => {
    tick++;
    void checkSchedules().catch(() => {});
    void resumeDeferred().catch(() => {});
    const morning = new Date().getHours() === 7 && new Date().getMinutes() === 0;
    if (tick % 15 === 0 || morning) {
      void pollEmail().catch(() => {});
      void pollCalendar().catch(() => {});
    }
  }, MIN);
  timer.unref?.();
}
export const triggerState = () => ({ lastEmailCheck: state.get().lastEmailCheck, lastCalendarCheck: state.get().lastCalendarCheck });
