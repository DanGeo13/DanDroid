import { listAlerts, type Alert } from "./notify.ts";
import { getItem, listItems } from "./reply-desk.ts";
import { outstandingExpense } from "./payday.ts";
import { failStreak, getRoutine } from "./routines.ts";
import { detailFor } from "./remembered.ts";
import { clip } from "./util.ts";

/**
 * Heads-up cards on For you: what's worth knowing now, most urgent first. Each card says what, why and where it
 * came from, and has one button. Plain code only, no AI. Cards only show and open things: they never act, and they
 * never make the phone buzz (notify.ts decides that, as before). They are made from the saved notifications each
 * time, so a card goes away once you've dealt with it, it's too late to matter, or it has fixed itself.
 */
export interface HeadsUp {
  id: string;
  title: string;
  detail: string;
  /** Why it is shown, in one short sentence. */
  why: string;
  /** Something remembered about a person this mentions, and where that came from. */
  remembered?: { text: string; from: string };
  source: string;
  at: string;
  action: { label: string; link?: string; botId?: string };
  /** The notifications behind this card (repeats of the same thing share one card); all are marked read together. */
  alertIds: string[];
}

interface Rule {
  /** Higher comes first. */
  rank: number;
  /** After this long it no longer matters, unless the notification says when itself (`until`). */
  hours: number;
  source: string;
  label: string;
  link?: string;
  /** Why it matters now, or null when it has been dealt with and shouldn't show. */
  why: (a: Alert) => string | null;
  /** Repeats with the same key share one card (the newest is shown). */
  same?: (a: Alert) => string;
}

/** Matches KEEPS_FAILING in scheduler.ts: one failure is not worth a card, a run of them is. */
const FAILING = 3;

const RULES: Record<string, Rule> = {
  journey: { rank: 100, hours: 2, source: "Journeys", label: "See the trip", link: "journey:", why: () => "You have a trip coming up.", same: (a) => a.link ?? a.title },
  weather: { rank: 80, hours: 12, source: "Bureau of Meteorology", label: "See the weather", link: "weather:", why: () => "It affects a place you're going to." },
  "place-reminder": { rank: 75, hours: 12, source: "Place reminders", label: "See place reminders", link: "places:", why: () => "You asked to be reminded here." },
  call: { rank: 70, hours: 24, source: "Calls", label: "Open the chat", why: () => "You missed this call.", same: (a) => a.botId ?? a.title },
  "payday-reminder": {
    rank: 65, hours: 24 * 7, source: "Money", label: "See the details", link: "payday:",
    // The reminder belongs to one due date (its event id ends with it or holds it); paid or moved on means done.
    why: (a) => {
      const due = outstandingExpense((a.link ?? "").slice("payday:".length))?.dueDate;
      return due && (a.eventId ?? "").includes(due) ? `It's due ${dayText(due)}.` : null;
    },
    same: (a) => a.link ?? a.title,
  },
  "usage-limit": { rank: 60, hours: 24, source: "AI", label: "See your usage", link: "feature:usage", why: () => "Your bots may stop answering until it resets." },
  "bot-alert": { rank: 55, hours: 48, source: "Your bot", label: "Open the chat", why: (a) => (a.priority === "high" ? "Your bot marked this as urgent." : null) },
  "routine-result": {
    rank: 45, hours: 24 * 7, source: "Routines", label: "See your routines", link: "settings:routines-alerts",
    why: (a) => {
      const r = a.routineId ? getRoutine(a.routineId) : undefined;
      const n = r?.enabled ? failStreak(r.id).count : 0;
      return n >= FAILING ? `It has failed ${n} times in a row.` : null;
    },
    same: (a) => a.routineId ?? a.title,
  },
  "job-result": { rank: 50, hours: 48, source: "Ongoing jobs", label: "See the job", link: "jobs:", why: () => "You gave your bot this job.", same: (a) => a.id },
  improvement: { rank: 35, hours: 72, source: "Improver", label: "See the question", link: "improve:", why: (a) => (a.priority === "high" ? "Improver needs an answer before it can go on." : null) },
};
/** Anything else marked as needing him, including types added later. */
const OTHER: Rule = { rank: 50, hours: 48, source: "DanDroid", label: "Open", why: (a) => (a.tier === "act" ? "It was marked as needing you." : null) };

const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
/** "today", "tomorrow", "yesterday" or "on Friday 9 January" for YYYY-MM-DD. */
function dayText(date: string, at = new Date()): string {
  const [y, m, d] = date.split("-").map(Number);
  const day = new Date(y, m - 1, d);
  const diff = Math.round((day.getTime() - new Date(at.getFullYear(), at.getMonth(), at.getDate()).getTime()) / 86_400_000);
  return diff === 0 ? "today" : diff === 1 ? "tomorrow" : diff === -1 ? "yesterday (now overdue)" : `on ${DAYS[day.getDay()]} ${d} ${MONTHS[m - 1]}${diff < 0 ? " (now overdue)" : ""}`;
}

/** A message reminder shows only while it still waits for a reply and isn't already under "Messages to reply to". */
function replyWaits(a: Alert, shown: Set<string>): boolean {
  const id = (a.link ?? "").slice("replydesk:".length);
  return !shown.has(id) && getItem(id)?.status === "pending";
}
const REPLY: Rule = { rank: 68, hours: 48, source: "Reply Desk", label: "See the message", link: "replydesk:", why: () => "You asked to be reminded to reply." };

export function headsUps(at = Date.now()): HeadsUp[] {
  const inReplies = new Set(listItems({ attention: "needs" }).map((x) => x.id));
  const dealt = new Set<string>();
  const cards = new Map<string, HeadsUp & { rank: number }>();
  // Newest first, so the first of several repeats is the one shown.
  for (const a of listAlerts()) {
    // Approvals and questions have their own cards above this section.
    if (a.tier === "log" || a.cardId || a.type === "approval") continue;
    const rule = a.type === "reply-desk" ? REPLY : RULES[a.type] ?? OTHER;
    const key = `${a.type}|${rule.same?.(a) ?? `${a.botId ?? ""}|${a.title}`}`;
    // Reading the newest one deals with its older repeats too.
    if (a.read) dealt.add(key);
    if (a.read || (dealt.has(key) && !cards.has(key))) continue;
    const ends = a.until ? Date.parse(a.until) : Date.parse(a.at) + rule.hours * 3600_000;
    if (!(ends > at)) continue;
    if (rule === REPLY && !replyWaits(a, inReplies)) continue;
    const why = rule.why(a);
    if (!why) continue;
    const first = cards.get(key);
    if (first) {
      first.alertIds.push(a.id);
      continue;
    }
    const link = a.link ?? rule.link;
    // The button must say where it goes: a bot's own link opens a screen, not the chat.
    const label = a.link && rule.label === "Open the chat" ? "Open" : !link && !a.botId ? "See notifications" : !link && rule === OTHER ? "Open the chat" : rule.label;
    cards.set(key, {
      id: a.id, title: a.title, detail: clip(a.body, 300), why, source: a.source || rule.source, at: a.at,
      action: { label, ...(link ? { link } : a.botId ? { botId: a.botId } : { link: "feature:notifications" }) },
      alertIds: [a.id],
      // Sooner matters more: up to 20 extra as the time runs out over the last two hours.
      rank: rule.rank + (a.until ? Math.max(0, 20 - (ends - at) / 360_000) : 0),
    });
  }
  return [...cards.values()].sort((x, y) => y.rank - x.rank || y.at.localeCompare(x.at)).map(({ rank: _r, ...card }) => {
    const remembered = detailFor(`${card.title}\n${card.detail}`);
    return { ...card, ...(remembered ? { remembered } : {}) };
  });
}
