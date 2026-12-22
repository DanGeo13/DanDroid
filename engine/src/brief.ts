import { argsFor, executeTool, listConnections } from "./composio.ts";
import { collection } from "./store.ts";
import { emit } from "./events.ts";
import { clip, id as newId, now } from "./util.ts";
import { currentSchoolWeek, dayStatus, extractThursday, matchStaffUpdate, pickSportSheet, rankStaffUpdates, type DayStatus, type DriveFile, type TermDates } from "./brief-logic.ts";
import { briefProgress } from "./brief-progress.ts";
import { weeklyProgress } from "./my-goals.ts";
import * as calendar from "./calendar.ts";
import { listAlerts, notifyUser } from "./notify.ts";
import { itemAttention, listItems, replyCardPreview } from "./reply-desk.ts";
import { listRoutines } from "./routines.ts";
import { feature } from "./features.ts";
import { TASKS } from "./decision/tasks.ts";
import type { Result } from "./decision/decide.ts";
import { decisionPrefs } from "./decision/manager.ts";

type CalendarEntry = Briefing["schedule"][number];
interface AttentionItem {
  title: string;
  detail: string;
  replyId?: string;
  at?: string;
  link?: string;
}

interface Attention {
  replies: AttentionItem[];
  calendar: AttentionItem[];
  deadlines: AttentionItem[];
  routines: AttentionItem[];
}

/**
 * Morning Brief: gathers today's facts (school day, calendar, Staff Update,
 * Thursday sport, notices), with warnings for anything missing, then keeps
 * each published briefing for the Briefing screen.
 */
export interface BriefPrefs {
  /** Words to find the Staff Update (default "Staff Update"). */
  staffUpdateTerms: string[];
  /** Sport matrix spreadsheet (link or id). */
  sportSheet: string;
  /** Your name / staff code as written on the sport matrix. */
  identifiers: string[];
  /** Calendars to show in the brief (empty = all your calendars). */
  briefCalendars: { accountId: string; calendarId: string }[];
  missingInfo: "warn" | "ask";
  eventCreation: "propose" | "never";
  content: string;
  holidays: "short" | "skip";
  /** Also show what is waiting on your OK and what DanDroid is working on (off until you turn it on). */
  progress: boolean;
  /** When the brief shows this week's progress on Dan's goals (only if he has any). */
  goals: "monday" | "daily" | "off";
  /** Which of these the person has confirmed (the rest are assumptions). */
  confirmed: string[];
}

export interface ProposedEvent {
  id: string;
  summary: string;
  start: string;
  durationMinutes?: number;
  reason?: string;
  status: "proposed" | "added" | "duplicate" | "failed" | "dismissed";
  detail?: string;
}

export interface Briefing {
  id: string;
  date: string;
  createdAt: string;
  day: DayStatus;
  summary: string;
  /** prep: the Decision model thinks it needs preparation (switch decisions.prep). */
  schedule: { time: string; title: string; calendar: string; link?: string; prep?: boolean }[];
  staffUpdate: { name: string; link?: string; modified: string; summary?: string } | null;
  sport: { sheet: string | null; header: string[]; rows: string[][]; source?: string } | null;
  notices: string[];
  warnings: string[];
  sources: { label: string; url?: string }[];
  calendarStatus: string;
  proposedEvents: ProposedEvent[];
  attention?: Attention;
}

const DEFAULT_PREFS: BriefPrefs = {
  staffUpdateTerms: ["Staff Update"],
  sportSheet: "",
  identifiers: [],
  briefCalendars: [],
  missingInfo: "warn",
  eventCreation: "propose",
  content: "Short: today's schedule, key Staff Update items, my Thursday sport, anything needing action.",
  holidays: "short",
  progress: false,
  goals: "monday",
  confirmed: [],
};

const store = collection<{ prefs: BriefPrefs; terms: TermDates; briefings: Briefing[] }>("brief", { prefs: DEFAULT_PREFS, terms: { terms: [], days: [] }, briefings: [] });
store.update((s) => (s.prefs = { ...DEFAULT_PREFS, ...s.prefs }));

export const briefSettings = () => ({ prefs: store.get().prefs, terms: store.get().terms });
export function saveBriefSettings(b: { prefs?: Partial<BriefPrefs>; terms?: TermDates }) {
  store.update((s) => {
    if (b.prefs) s.prefs = { ...s.prefs, ...b.prefs };
    if (b.terms) s.terms = b.terms;
  });
  emit("settings.changed");
  return briefSettings();
}

export const listBriefings = () => store.get().briefings.slice().reverse().map(({ id, date, createdAt, summary, warnings }) => ({ id, date, createdAt, summary: summary.slice(0, 160), warnings: warnings.length }));
/** This week's progress on his goals, read live like the lists above. */
function goalsPart(date: string) {
  const when = store.get().prefs.goals;
  const monday = new Date(`${date}T12:00:00Z`).getUTCDay() === 1;
  if (when !== "daily" && !(when === "monday" && monday)) return {};
  const goals = weeklyProgress();
  return goals.length ? { goals } : {};
}

export function getBriefing(bid: string) {
  const brief = store.get().briefings.find((b) => b.id === bid);
  if (!brief || brief.date !== localDate(new Date())) return brief;
  return {
    ...brief,
    attention: { calendar: [], deadlines: [], ...brief.attention, ...localAttention(new Date()) },
    ...(store.get().prefs.progress ? { progress: briefProgress(brief.proposedEvents.filter((e) => e.status === "proposed").length) } : {}),
    ...goalsPart(brief.date),
  };
}

const sheetId = (s: string) => s.match(/\/d\/([A-Za-z0-9_-]{20,})/)?.[1] ?? (s.trim().match(/^[A-Za-z0-9_-]{20,}$/) ? s.trim() : "");
const findArray = (data: any, keys: string[]): any[] => {
  if (!data || typeof data !== "object") return [];
  for (const k of keys) if (Array.isArray(data[k])) return data[k];
  for (const v of Object.values(data)) if (v && typeof v === "object") {
    const hit = findArray(v, keys);
    if (hit.length) return hit;
  }
  return [];
};

async function accountsFor(toolkit: string) {
  return (await listConnections()).filter((a: any) => a.toolkit === toolkit && a.status === "ACTIVE");
}

/** Drive search by title AND content, recent files only. */
async function searchStaffUpdates(terms: string[], since: Date): Promise<{ files: DriveFile[]; warnings: string[] }> {
  const warnings: string[] = [];
  const files: DriveFile[] = [];
  const accounts = await accountsFor("googledrive");
  if (!accounts.length) return { files, warnings: ["Google Drive isn't connected, so the Staff Update couldn't be found."] };
  const esc = (t: string) => t.replace(/'/g, "\\'");
  const byName = terms.map((t) => `name contains '${esc(t)}'`).join(" or ");
  const byText = terms.map((t) => `fullText contains '${esc(t)}'`).join(" or ");
  for (const a of accounts) {
    for (const [q, content] of [[`(${byName}) and modifiedTime > '${since.toISOString()}' and trashed = false`, false], [`(${byText}) and modifiedTime > '${since.toISOString()}' and trashed = false`, true]] as const) {
      try {
        const args = await argsFor("GOOGLEDRIVE_FIND_FILE", { q: { names: ["q", "query"], value: q }, size: { names: ["pageSize", "page_size"], value: 25 }, order: { names: ["orderBy", "order_by"], value: "modifiedTime desc" } });
        const data = await executeTool("GOOGLEDRIVE_FIND_FILE", args, a.id);
        for (const f of findArray(data, ["files", "items"])) {
          if (files.some((x) => x.id === f.id)) continue;
          files.push({ id: f.id, name: f.name ?? f.title, mimeType: f.mimeType ?? "", modifiedTime: f.modifiedTime ?? f.modified_time ?? new Date(0).toISOString(), webViewLink: f.webViewLink ?? `https://drive.google.com/file/d/${f.id}/view`, contentMatch: content, account: a.alias });
        }
      } catch (e) {
        warnings.push(`Drive search (${a.alias ?? a.id}) failed: ${(e as Error).message.slice(0, 160)}`);
      }
    }
  }
  return { files, warnings };
}

async function readSport(prefs: BriefPrefs, week: number | undefined, term: number | undefined) {
  const id = sheetId(prefs.sportSheet);
  if (!id) return { sport: null, warnings: ["No sport matrix spreadsheet set (Morning Brief settings)."], source: undefined };
  if (!week) return { sport: null, warnings: ["The school week isn't known (add term dates), so the sport sheet can't be chosen."], source: undefined };
  const accounts = await accountsFor("googlesheets");
  if (!accounts.length) return { sport: null, warnings: ["Google Sheets isn't connected."], source: undefined };
  const warnings: string[] = [];
  for (const a of accounts) {
    try {
      const info = await executeTool("GOOGLESHEETS_GET_SPREADSHEET_INFO", await argsFor("GOOGLESHEETS_GET_SPREADSHEET_INFO", { id: { names: ["spreadsheet_id", "spreadsheetId"], value: id } }), a.id);
      const names = findArray(info, ["sheets"]).map((s: any) => String(s.properties?.title ?? s.title ?? ""));
      const pick = pickSportSheet(names, week, term);
      warnings.push(...pick.warnings);
      const source = `https://docs.google.com/spreadsheets/d/${id}`;
      if (!pick.sheet) return { sport: { sheet: null, header: [], rows: [], source }, warnings, source };
      const range = `'${pick.sheet.replace(/'/g, "''")}'!A1:Z300`;
      const vals = await executeTool("GOOGLESHEETS_BATCH_GET", await argsFor("GOOGLESHEETS_BATCH_GET", { id: { names: ["spreadsheet_id", "spreadsheetId"], value: id }, ranges: { names: ["ranges"], value: [range] } }), a.id);
      const values: string[][] = findArray(vals, ["values"]).length && Array.isArray(findArray(vals, ["values"])[0]) ? findArray(vals, ["values"]) : findArray(findArray(vals, ["valueRanges", "value_ranges"])[0] ?? {}, ["values"]);
      const t = extractThursday(values, prefs.identifiers);
      warnings.push(...t.warnings);
      return { sport: { sheet: pick.sheet.trim(), header: t.header, rows: t.rows, source: `${source} · tab "${pick.sheet.trim()}"` }, warnings, source };
    } catch (e) {
      warnings.push(`Sport sheet (${a.alias ?? a.id}): ${(e as Error).message.slice(0, 160)}`);
    }
  }
  return { sport: null, warnings, source: undefined };
}

function localDate(date: Date) {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

function dayOffset(date: Date, offset: number) {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate() + offset);
}

function webLink(value: unknown) {
  return typeof value === "string" && /^https?:\/\//i.test(value) ? value : undefined;
}

async function briefEvents(prefs: BriefPrefs, date: Date) {
  const warnings: string[] = [];
  const events: { at: Date; entry: CalendarEntry; active: boolean }[] = [];
  let found;
  try {
    found = calendar.lastDiscovery() ?? (await calendar.discoverCalendars());
  } catch (e) {
    return { events: [], upcoming: [], warnings: [`Calendar couldn't be read: ${(e as Error).message}`] };
  }
  for (const p of found.problems) warnings.push(`Calendar: ${p.accountAlias ? `${p.accountAlias}: ` : ""}${p.error}`);
  const wanted = prefs.briefCalendars.length ? found.calendars.filter((c) => prefs.briefCalendars.some((w) => w.accountId === c.accountId && w.calendarId === c.calendarId)) : found.calendars.filter((c) => c.accessRole !== "freeBusyReader").slice(0, 8);
  const start = dayOffset(date, 0);
  const nextDay = dayOffset(date, 1);
  const end = dayOffset(date, 3);
  for (const c of wanted) {
    try {
      const args = await argsFor(calendar.SLUGS.events, { cal: { names: ["calendarId", "calendar_id"], value: c.calendarId }, min: { names: ["timeMin", "time_min"], value: start.toISOString() }, max: { names: ["timeMax", "time_max"], value: end.toISOString() }, single: { names: ["singleEvents", "single_events"], value: true }, order: { names: ["orderBy", "order_by"], value: "startTime" } });
      for (const ev of findArray(await executeTool(calendar.SLUGS.events, args, c.accountId), ["items", "events"])) {
        const allDay = !ev.start?.dateTime;
        const at = new Date(ev.start?.dateTime ?? `${ev.start?.date ?? ""}T00:00:00`);
        const until = new Date(ev.end?.dateTime ?? `${ev.end?.date ?? ""}T00:00:00`);
        if (!Number.isFinite(at.getTime()) || at >= end || (at < start && !(until > start))) continue;
        const time = allDay ? "All day" : at.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
        const active = ev.status !== "cancelled" && !(ev.attendees ?? []).some((a: any) => a.self && a.responseStatus === "declined");
        events.push({ at, entry: { time, title: ev.summary ?? "(no title)", calendar: `${c.name} (${c.accountAlias})`, link: webLink(ev.htmlLink) }, active });
      }
    } catch (e) {
      warnings.push(`Calendar "${c.name}" couldn't be read: ${(e as Error).message.slice(0, 120)}`);
    }
  }
  events.sort((a, b) => a.at.getTime() - b.at.getTime());
  const seen = new Set<string>();
  const upcoming = events.filter(({ at, entry, active }) => {
    const key = `${at.toISOString()} ${entry.title}`;
    if (!active || at < start || (entry.time !== "All day" && localDate(date) === localDate(new Date()) && at.getTime() < Date.now()) || seen.has(key)) return false;
    seen.add(key);
    return true;
  }).slice(0, 4).map(({ at, entry }) => ({
    title: entry.title,
    detail: `${at.toLocaleDateString([], { weekday: "short", day: "numeric", month: "short" })} · ${entry.time}`,
    link: entry.link,
  }));
  return { events: events.filter((e) => e.at < nextDay).map((e) => e.entry), upcoming, warnings };
}

function localAttention(date: Date): Pick<Attention, "replies" | "routines"> {
  const end = dayOffset(date, 3).getTime();
  const recent = dayOffset(date, -7).getTime();
  const nowMs = Date.now();
  const replies = listItems({ attention: "needs" })
    .filter((item) => itemAttention(item) === 2 || nowMs - Date.parse(item.at) >= 86_400_000)
    .sort((a, b) => itemAttention(b) - itemAttention(a) || a.at.localeCompare(b.at))
    .slice(0, 4).map((item) => ({ title: item.subject || item.sender, detail: replyCardPreview(item), replyId: item.id }));
  const routines = listRoutines()
    .filter((routine) => !routine.system && routine.enabled)
    .map((routine) => {
      const problem = routine.lastResult && ["failed", "timed_out", "missed"].includes(routine.lastResult.status) &&
        Date.parse(routine.lastResult.at) >= recent;
      const next = Date.parse(routine.nextRunAt ?? "");
      if (!problem && !(next >= nowMs && next < end)) return null;
      return {
        title: routine.title,
        detail: problem ? (routine.lastResult?.status === "missed" ? "Last run was missed" : "Last run didn’t complete") : "Next run",
        at: next >= nowMs ? routine.nextRunAt : undefined,
        rank: problem ? 0 : /\b(?:work|kids care|childcare|child care)\b/i.test(routine.title) ? 1 : 2,
      };
    }).filter((routine) => routine !== null)
    .sort((a, b) => a.rank - b.rank || (a.at ?? "").localeCompare(b.at ?? ""))
    .slice(0, 4).map(({ rank, ...routine }) => routine);
  return { replies, routines };
}

function staffDeadlines(input: { title: string; date: string; excerpt: string }[] | undefined, date: string, staff: Briefing["staffUpdate"]): AttentionItem[] {
  if (!staff || !Array.isArray(input)) return [];
  const end = localDate(dayOffset(new Date(`${date}T12:00:00`), 7));
  const seen = new Set<string>();
  return input.flatMap((item) => {
    if (typeof item?.date !== "string" || typeof item.title !== "string" || typeof item.excerpt !== "string") return [];
    const when = new Date(`${item.date}T12:00:00`);
    const title = clip(item.title.trim(), 100);
    if (!Number.isFinite(when.getTime()) || localDate(when) !== item.date || item.date < date || item.date > end ||
        !title || !item.excerpt.trim()) return [];
    const key = `${item.date}:${title.toLowerCase()}`;
    if (seen.has(key)) return [];
    seen.add(key);
    return [{ title, detail: clip(item.excerpt.trim(), 180), at: item.date, link: webLink(staff.link) }];
  }).sort((a, b) => a.at.localeCompare(b.at)).slice(0, 4);
}

const drafts = new Map<string, Awaited<ReturnType<typeof prepareBrief>>>();

/** Everything the brief needs for a date, with warnings and source links. Nothing is guessed. */
// ---------------- Decision Intelligence: which events need preparation (switch decisions.prep) ----------------

const PREP_MAX = 8;
type PrepDecider = (e: CalendarEntry) => Promise<Pick<Result, "key" | "fallback">>;
let prepDecider: PrepDecider = async (e) => {
  const { decide } = await import("./decision/manager.ts");
  // The event's title, time and calendar name as data; the options are the fixed prep ones in tasks.ts.
  return decide(TASKS.prep({ title: clip(e.title, 120), time: e.time, calendar: clip(e.calendar, 60) }), { source: "morning brief" });
};
let prepBudgetMs = 30_000;
/** Tests replace the decision model and the time limit. */
export const setPrepDeciderForTests = (f: PrepDecider, ms = 30_000) => void ((prepDecider = f), (prepBudgetMs = ms));

/** Marks today's events the Decision model thinks need preparation. A label only; no answer = no label. */
export async function markPrep(entries: CalendarEntry[]): Promise<CalendarEntry[]> {
  if (!feature("decisions.prep") || decisionPrefs().mode === "disabled" || !entries.length) return entries;
  const yes = new Set<number>();
  const ask = Promise.all(entries.slice(0, PREP_MAX).map(async (e, i) => {
    try {
      const r = await prepDecider(e);
      if (!r.fallback && r.key === "yes") yes.add(i);
    } catch {
      /* no answer: no label */
    }
  }));
  let timer: NodeJS.Timeout | undefined;
  await Promise.race([ask, new Promise((res) => (timer = setTimeout(res, prepBudgetMs)))]);
  clearTimeout(timer);
  const marked = new Set(yes); // answers after the time limit don't change this brief
  return entries.map((e, i) => (marked.has(i) ? { ...e, prep: true } : e));
}

export async function prepareBrief(dateStr?: string) {
  const date = dateStr ? new Date(`${dateStr}T08:00:00`) : new Date();
  const { prefs, terms } = briefSettings();
  const day = dayStatus(date, terms);
  const warnings: string[] = [];
  if (day.unconfirmed) warnings.push("Term dates aren't confirmed, so school-day/week details may be wrong (Morning Brief settings).");
  const termNo = Number(day.term?.match(/\d+/)?.[0]) || undefined;
  const [cal, staff, sport] = await Promise.all([
    briefEvents(prefs, date),
    searchStaffUpdates(prefs.staffUpdateTerms.length ? prefs.staffUpdateTerms : ["Staff Update"], new Date(date.getTime() - 21 * 86400_000)),
    readSport(prefs, day.week, termNo),
  ]);
  const school = currentSchoolWeek(date, terms);
  const pick = matchStaffUpdate(staff.files, school.current, school.reason);
  warnings.push(...cal.warnings, ...staff.warnings, ...pick.warnings, ...sport.warnings);
  const dest = calendar.getDestination();
  const calendarStatus = dest ? `Events go to ${dest.name} (${dest.accountAlias})${dest.writeTest ? (dest.writeTest.ok ? " — write tested ✓" : " — write test failed") : " — not write-tested yet"}` : "No destination calendar chosen; events can only be proposed.";
  const cutoff = Date.now() - 24 * 3600_000;
  const notices = listAlerts()
    .filter((a) => new Date(a.at).getTime() > cutoff && a.type !== "approval" && a.type !== "routine-result")
    .slice(0, 10)
    .map((a) => `${a.title}: ${a.body}`.slice(0, 200));
  const sources: Briefing["sources"] = [];
  if (pick.best) sources.push({ label: `Staff Update: ${pick.best.name}`, url: pick.best.webViewLink });
  if (sport.source) sources.push({ label: "Sport matrix", url: sport.source.split(" · ")[0] });
  const out = {
    date: day.date,
    day,
    prefs: { ...prefs, assumed: Object.keys(DEFAULT_PREFS).filter((k) => k !== "confirmed" && k !== "progress" && k !== "goals" && !prefs.confirmed.includes(k)) },
    schedule: await markPrep(cal.events),
    upcomingCalendar: cal.upcoming,
    staffUpdate: pick.best ? { name: pick.best.name, link: pick.best.webViewLink, modified: pick.best.modifiedTime, id: pick.best.id, account: pick.best.account } : null,
    staffUpdateAlternatives: pick.alternatives.map((f) => ({ name: f.name, link: f.webViewLink, modified: f.modifiedTime })),
    previousReference: pick.previousReference,
    sport: sport.sport,
    notices,
    warnings,
    sources,
    calendarStatus,
  };
  drafts.set(out.date, out);
  return out;
}

/** Saves the finished brief (bot's summary + gathered facts) and notifies with a link to it. */
export async function publishBrief(input: { date?: string; summary: string; staff_update_summary?: string; staff_deadlines?: { title: string; date: string; excerpt: string }[]; notices?: string[]; proposed_events?: { summary: string; start: string; duration_minutes?: number; reason?: string }[]; extra_warnings?: string[] }, botId?: string) {
  const date = input.date ?? localDate(new Date());
  const d = drafts.get(date) ?? (await prepareBrief(date));
  const prefs = briefSettings().prefs;
  const b: Briefing = {
    id: newId("brief"),
    date: d.date,
    createdAt: now(),
    day: d.day,
    summary: input.summary,
    schedule: d.schedule,
    staffUpdate: d.staffUpdate ? { name: d.staffUpdate.name, link: d.staffUpdate.link, modified: d.staffUpdate.modified, summary: input.staff_update_summary } : null,
    sport: d.sport,
    notices: [...(input.notices ?? []), ...d.notices].slice(0, 15),
    warnings: [...d.warnings, ...(input.extra_warnings ?? [])],
    sources: d.sources,
    calendarStatus: d.calendarStatus,
    proposedEvents: prefs.eventCreation === "never" ? [] : (input.proposed_events ?? []).map((e) => ({ id: newId("pe"), summary: e.summary, start: e.start, durationMinutes: e.duration_minutes, reason: e.reason, status: "proposed" as const })),
  };
  b.attention = {
    calendar: d.upcomingCalendar,
    ...localAttention(new Date(`${d.date}T12:00:00`)),
    deadlines: staffDeadlines(input.staff_deadlines, d.date, b.staffUpdate),
  };
  store.update((s) => {
    s.briefings.push(b);
    if (s.briefings.length > 120) s.briefings.splice(0, s.briefings.length - 120);
  });
  emit("briefing", { id: b.id });
  const waiting = prefs.progress && b.date === localDate(new Date()) ? briefProgress(b.proposedEvents.length).waitingCount : 0;
  await notifyUser({
    title: "Morning Brief ready",
    body: `${b.day.reason}${b.warnings.length ? ` ${b.warnings.length} thing(s) to check.` : ""}${waiting ? ` ${waiting} waiting on your OK.` : ""} Tap to open.`,
    botId,
    type: "briefing",
    source: "Morning Brief",
    link: `briefing:${b.id}`,
  });
  return b;
}

/** You approve (or dismiss) a proposed event from the Briefing screen. */
export async function decideEvent(bid: string, eid: string, approve: boolean) {
  const b = getBriefing(bid);
  const e = b?.proposedEvents.find((x) => x.id === eid);
  if (!b || !e) throw new Error("No such proposal");
  if (e.status !== "proposed" && e.status !== "failed") return e;
  let patch: Partial<ProposedEvent>;
  if (!approve) patch = { status: "dismissed" };
  else {
    const r = await calendar.createEvent({ summary: e.summary, start: e.start, durationMinutes: e.durationMinutes });
    patch = { status: r.status === "created" ? "added" : r.status, detail: r.detail };
  }
  store.update((s) => Object.assign(s.briefings.find((x) => x.id === bid)!.proposedEvents.find((x) => x.id === eid)!, patch));
  emit("briefing", { id: bid });
  return { ...e, ...patch };
}

export const MORNING_BRIEF_PROMPT = `Prepare today's Morning Brief.
1. Call morning_brief_prepare.
2. If it's not a school day, follow the holiday preference (short brief or skip).
3. If a Staff Update was found, read it (Google Docs/Drive through connected apps, or web_fetch its link) and pick out what matters for me today and this week. Don't use an older Staff Update if this week's is missing — say it's missing.
4. Use only the sport rows returned (never last week's). If the sport sheet is missing, say so.
5. Write the brief following my content preference, in plain words. Events marked prep: true may need preparation (the on-phone Decision model's view): mention them briefly.
6. For dated items that should be in my calendar, propose events (don't create them).
7. Call morning_brief_publish with the summary, a short Staff Update summary, notices and proposed events. Include staff_deadlines for deadlines explicitly dated in the current Staff Update, with a short exact excerpt. Include those even if calendar proposals are turned off. Mention every warning honestly.`;

/** This week's Staff Update in Drive (newest, published to or shared with the person), or null. */
export async function latestStaffUpdate(at = new Date()) {
  const { prefs, terms } = briefSettings();
  const day = dayStatus(at, terms);
  const termNo = Number(day.term?.match(/\d+/)?.[0]) || undefined;
  const found = await searchStaffUpdates(prefs.staffUpdateTerms.length ? prefs.staffUpdateTerms : ["Staff Update"], new Date(at.getTime() - 10 * 86400_000));
  const pick = rankStaffUpdates(found.files, at, { term: termNo, week: day.week });
  return { file: pick.best ?? null, warnings: [...found.warnings, ...pick.warnings], week: day.week, term: termNo };
}
