import { collection } from "./store.ts";
import { clip, now } from "./util.ts";
import { localParts } from "./time.ts";
import { notifyUser, inQuietHours } from "./notify.ts";
import { assistantHelp, recent, type PhoneNotification } from "./phone-notifications.ts";
import { assistantsView, names, watchAssistants, type AssistantId } from "./assistants.ts";
import { createRoutine, deleteRoutine, getRoutine, listRoutines, type Routine } from "./routines.ts";
import { getMainBotId } from "./playbook.ts";
import * as improve from "./improve.ts";
import { emit } from "./events.ts";
import { needDevicePermission } from "./needs.ts";

/**
 * Learning from other assistants (first built for Muse, hence the file name): once a day DanDroid looks at the
 * notifications it read from Muse, Duet and Dots since the last look, works out what kinds of proactive help they give
 * (a reminder at a set time, a check, a reply watch, a nudge, a plan), and
 * does the same itself — but only when that's safe:
 *   - notify-only / read-only jobs become a DanDroid routine (read-only tools
 *     plus notifications), recorded in Improvements with an Undo;
 *   - jobs that need something DanDroid can't do start ONE cloud build a day;
 *   - anything that would send, post, pay, buy, change or delete is NOT set
 *     up: it becomes an ordinary suggestion card for the person to approve.
 * Only the kind, schedule and a short generic description are kept — never
 * a notification's words.
 */
export type Kind = "reminder" | "check" | "reply-watch" | "follow-up" | "plan";
type Topic = "travel" | "weather" | "calendar" | "money" | "deliveries" | "health" | "tasks" | "other";
type Freq = "daily" | "weekly";

export interface KindRec {
  type: Kind;
  topic: Topic;
  freq: Freq;
  /** Minutes after local midnight. */
  minutes: number;
  outcome: "routine" | "card" | "build";
  description: string;
  at: string;
  routineId?: string;
  proposalId?: string;
  /** Which assistants showed it (missing: Muse, from before Duet and Dots were read). */
  from?: AssistantId[];
  undone?: boolean;
}

interface State {
  enabled: boolean;
  /** Local "HH:MM" the watch runs (default 19:15). */
  time: string;
  lastWatchAt?: string;
  lastWatchDate?: string;
  lastBuildDate?: string;
  lastSetUp?: { at: string; items: string[] };
  kinds: KindRec[];
}
const file = collection<State>("muse-watch", { enabled: true, time: "19:15", kinds: [] });
const state = () => file.get();

export const WATCH_DAYS = 14;
/** Read-only tools plus telling the person — nothing that sends, posts, pays, buys, deletes or changes. */
export const WATCH_TOOLS = ["notify_user", "web_search", "web_fetch", "calendar_list", "file_read", "skill_read", "reply_desk_list", "reply_desk_show"];

// ---------------- Working out the kind ----------------

/** Offers to act, or words for things that send, post, pay, buy, change or delete. */
const ACTS = /\b(want me to|shall i|should i|would you like me to|do you want me to|i can|i'll|i will|let me|send|post|pay|buy|book|purchase|delete|remove|accept|decline|cancel|transfer|submit|rsvp|forward|share|publish|approve|confirm|unsubscribe|reschedule|archive|reply to|place (an|the|your) order)\b/i;
/** Things DanDroid can't do yet (devices, health data, photos, music, markets). */
const GAPS: [RegExp, string][] = [
  [/\b(lights?|thermostat|heating|door ?lock|garage|camera|smart home)\b/i, "smart-home"],
  [/\b(steps|heart rate|sleep score|workout|calories)\b/i, "health-data"],
  [/\b(photos?|memories|playlist|glasses)\b/i, "photos-and-media"],
  [/\b(stocks?|share price|crypto|portfolio)\b/i, "markets"],
];
const TYPES: [Kind, RegExp][] = [
  ["follow-up", /follow(ing)?[ -]?up|nudge|checking in|still need|any update|haven't (heard|got|had)/i],
  ["reply-watch", /waiting (for|on)|replied|reply|response|heard back|hasn't (responded|replied)/i],
  ["plan", /\bplan\b|agenda|itinerary|your day|prepared|prep\b|ready for you/i],
  ["check", /check|traffic|weather|forecast|status|delay|running late|leave by|price|score/i],
  ["reminder", /remind|don't forget|time to|\bat \d{1,2}(:\d\d)?\s?(am|pm)\b|\bdue\b|tonight|today/i],
];
const TOPICS: [Topic, RegExp][] = [
  ["weather", /weather|rain|forecast|umbrella|temperature/i],
  ["travel", /leave|traffic|commute|flight|train|bus|trip|drive|route/i],
  ["deliveries", /deliver|parcel|package|shipment|tracking|order/i],
  ["money", /bill|invoice|payment|rent|balance|budget|due/i],
  ["health", /doctor|clinic|medic|pill|exercise|gym|water/i],
  ["calendar", /meeting|appointment|calendar|event|dinner|lunch|class|session|call/i],
  ["tasks", /task|todo|to-do|homework|chore|list/i],
];
const TYPE_TEXT: Record<Kind, string> = { reminder: "a reminder", check: "a check", "reply-watch": "a watch for a reply", "follow-up": "a follow-up nudge", plan: "a prepared plan" };
const TOPIC_TEXT: Record<Topic, string> = { travel: "getting somewhere", weather: "the weather", calendar: "your calendar", money: "bills and money", deliveries: "deliveries", health: "health and routines", tasks: "your tasks", other: "your day" };
const GAP_TEXT: Record<string, string> = { "smart-home": "smart-home devices", "health-data": "health and fitness data", "photos-and-media": "photos and media", markets: "share prices" };

interface Classified {
  type: Kind;
  topic: Topic;
  cls: "safe" | "act" | "gap";
  gap?: string;
  at: Date;
  minutes: number;
  ymd: string;
  wd: number;
  fresh: boolean;
  from: AssistantId;
}

/** In memory only; the words are looked at, never stored. */
function classify(n: PhoneNotification & { from: AssistantId }, fresh: boolean): Classified | null {
  const words = `${n.title} ${n.text}`;
  const type = TYPES.find(([, re]) => re.test(words))?.[0];
  if (!type) return null;
  const topic = TOPICS.find(([, re]) => re.test(words))?.[0] ?? "other";
  const gap = GAPS.find(([re]) => re.test(words))?.[1];
  const cls = ACTS.test(words) ? "act" : gap ? "gap" : "safe";
  const at = new Date(n.postedAt);
  const p = localParts(at);
  return { type, topic, cls, gap, at, minutes: at.getHours() * 60 + at.getMinutes(), ymd: p.ymd, wd: p.wd, fresh, from: n.from };
}

export interface Pattern {
  type: Kind;
  topic: Topic;
  cls: Classified["cls"];
  gap?: string;
  freq: Freq;
  minutes: number;
  days: string[];
  times: number[];
  fresh: boolean;
  from: AssistantId[];
}

const hm = (m: number) => `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
export const fmtMinutes = (m: number) => `${Math.floor(m / 60) % 12 || 12}:${String(m % 60).padStart(2, "0")} ${m < 720 ? "am" : "pm"}`;
const dayNum = (ymd: string) => Date.parse(`${ymd}T12:00:00Z`) / 86400_000;

/** Kinds the assistants repeat (two of them doing the same thing counts together): seen on at least two different days around the same time, at least one of them new since the last watch. */
export function findPatterns(items: Classified[]): Pattern[] {
  const groups = new Map<string, Classified[]>();
  for (const c of items) {
    const k = `${c.type}|${c.topic}|${c.cls}|${c.gap ?? ""}`;
    groups.set(k, [...(groups.get(k) ?? []), c]);
  }
  const out: Pattern[] = [];
  for (const list of groups.values()) {
    const sorted = [...list].sort((a, b) => a.minutes - b.minutes);
    const clusters: Classified[][] = [];
    for (const c of sorted) {
      const last = clusters[clusters.length - 1];
      if (last && c.minutes - last[last.length - 1].minutes <= 90) last.push(c);
      else clusters.push([c]);
    }
    for (const cl of clusters) {
      const days = [...new Set(cl.map((c) => c.ymd))].sort();
      if (days.length < 2 || !cl.some((c) => c.fresh)) continue;
      const mins = cl.map((c) => c.minutes).sort((a, b) => a - b);
      const median = mins[Math.floor(mins.length / 2)];
      const weekdays = new Set(cl.map((c) => c.wd));
      const weekly = weekdays.size === 1 && dayNum(days[days.length - 1]) - dayNum(days[0]) >= 7;
      const f = cl[0];
      out.push({ type: f.type, topic: f.topic, cls: f.cls, gap: f.gap, freq: weekly ? "weekly" : "daily", minutes: Math.round(median / 5) * 5 % 1440, days, times: mins, fresh: true, from: [...new Set(cl.map((c) => c.from))] });
    }
  }
  return out.sort((a, b) => a.minutes - b.minutes || a.type.localeCompare(b.type));
}

const sameKind = (a: Pick<KindRec, "type" | "topic" | "freq" | "minutes">, b: Pick<KindRec, "type" | "topic" | "freq" | "minutes">) =>
  a.type === b.type && a.topic === b.topic && a.freq === b.freq && Math.abs(a.minutes - b.minutes) <= 90;

export const describe = (p: Pick<Pattern, "type" | "topic" | "freq" | "minutes" | "gap" | "cls">) =>
  `${TYPE_TEXT[p.type][0].toUpperCase()}${TYPE_TEXT[p.type].slice(1)} about ${p.cls === "gap" && p.gap ? GAP_TEXT[p.gap] : TOPIC_TEXT[p.topic]}, ${p.freq === "weekly" ? "every week" : "every day"} around ${fmtMinutes(p.minutes)}`;

const does = (p: Pattern) => (p.from.length > 1 ? "do" : "does");

/** A short, generic description of what they did, from dates and times only. */
function examples(p: Pattern): string {
  const shown = p.days.slice(-3).map((d) => d.slice(5).replace("-", "/"));
  return `${names(p.from)} did this on ${p.days.length} days (${shown.join(", ")}), usually around ${fmtMinutes(p.minutes)}.`;
}

/** Does a routine already do this (compare the routine's words and time)? */
function covered(p: Pattern): boolean {
  const topicRe = p.topic === "other" ? TYPES.find(([t]) => t === p.type)![1] : TOPICS.find(([t]) => t === p.topic)![1];
  return listRoutines().some((r) => {
    if (!r.enabled) return false;
    if (!topicRe.test(`${r.title} ${r.prompt}`)) return false;
    const s = r.schedule;
    if (s.kind === "alert" || s.kind === "custom" || s.kind === "interval") return true;
    const t = s.time ?? (s.at ? hm(new Date(s.at).getHours() * 60 + new Date(s.at).getMinutes()) : undefined);
    if (!t) return true;
    const [h, m] = t.split(":").map(Number);
    return Math.abs(h * 60 + m - p.minutes) <= 90;
  });
}

// ---------------- Setting things up ----------------

const TASK: Record<Kind, string> = {
  reminder: "Remind the person about {topic}. Look at what matters now (calendar_list, file_read) and tell them in one or two plain sentences.",
  check: "Check {topic} (web_search, web_fetch, calendar_list). Only tell the person if there is something worth knowing.",
  "reply-watch": "Look for an answer or reply the person was waiting for (reply_desk_list, reply_desk_show, calendar_list). Tell them only if one has arrived or is still missing after a while. You can't see anything you aren't given: never guess.",
  "follow-up": "Gently nudge the person about anything they said they would follow up on, concerning {topic} (calendar_list, file_read, reply_desk_list).",
  plan: "Prepare a short plan for {topic}: what is coming up and what to get ready (calendar_list, file_read, web_search). Send it as one short note.",
};
const SAFE_LINE = "Only read, and tell the person with notify_user. Never send, post, pay, buy, delete, accept or change anything outside DanDroid. Set up by learning from the person's other assistants.";

export function routinePrompt(p: Pattern): string {
  const topic = TOPIC_TEXT[p.topic];
  return `${TASK[p.type].replace("{topic}", topic)}\n${SAFE_LINE}`;
}

function setUpRoutine(p: Pattern, botId: string): { routine: Routine; proposalId: string; description: string } {
  const description = describe(p);
  const time = hm(p.minutes);
  const wd = new Date(`${p.days[p.days.length - 1]}T12:00:00Z`).getUTCDay();
  const routine = createRoutine({
    botId,
    title: clip(`Learned from ${names(p.from)}: ${description}`, 100),
    prompt: routinePrompt(p),
    schedule: p.freq === "weekly" ? { kind: "weekly", time, days: [wd] } : { kind: "daily", time },
    // Read-only tools plus notifications only.
    allowedTools: [...WATCH_TOOLS],
  });
  const prop = improve.recordApplied(
    `Learned from ${names(p.from)}: ${description}`,
    `DanDroid saw ${names(p.from)} doing this for you. DanDroid now does this itself with a read-only routine "${routine.title}". It only reads and tells you; it never sends, posts, pays, buys, deletes or changes anything outside DanDroid. ${examples(p)} Undo removes just this routine.`,
    "routine",
    { evidence: examples(p), result: `Learned from ${names(p.from)}.`, museWatch: { routineId: routine.id } },
  );
  return { routine, proposalId: prop.id, description };
}

type BuildFn = (title: string, spec: string) => Promise<{ status?: string; id?: string }>;
export interface WatchResult {
  ran: boolean;
  reason?: "off" | "none" | "busy";
  routines: number;
  cards: number;
  builds: number;
}
let running = false;

/** One look at what the assistants did since the last one; does nothing (and sends nothing) if there are none. */
export async function runWatch(opts: { at?: Date; build?: BuildFn } = {}): Promise<WatchResult> {
  const res: WatchResult = { ran: false, routines: 0, cards: 0, builds: 0 };
  if (!state().enabled) return { ...res, reason: "off" };
  if (running) return { ...res, reason: "busy" };
  running = true;
  try {
    const at = opts.at ?? new Date();
    const since = state().lastWatchAt;
    file.update((s) => {
      s.lastWatchAt = at.toISOString();
      s.lastWatchDate = localParts(at).ymd;
    });
    emit("muse-watch.changed", {});
    const fresh = assistantHelp({ receivedAfter: since });
    if (!fresh.length) {
      // Nothing from ANY app for two weeks usually means notification access is off: say so once, on a card.
      if (!recent({ sinceHours: WATCH_DAYS * 24, limit: 1 }).length) needDevicePermission("Learning from your other assistants", "see notifications", "Settings → Phone → Notification reading", "settings:phone");
      return { ...res, ran: true, reason: "none" };
    }
    const freshIds = new Set(fresh.map((n) => n.id));
    const history = assistantHelp({ days: WATCH_DAYS });
    const classified = history.map((n) => classify(n, freshIds.has(n.id))).filter((c): c is Classified => !!c);
    const patterns = findPatterns(classified).filter((p) => !state().kinds.some((k) => sameKind(k, p)));
    const ymd = localParts(at).ymd;
    const botId = getMainBotId();
    const setUp: string[] = [];
    const learned: AssistantId[] = [];
    const cards: Pattern[] = [];
    const gaps: Pattern[] = [];

    for (const p of patterns) {
      if (p.cls === "act") cards.push(p);
      else if (p.cls === "gap") gaps.push(p);
      else if (botId && !covered(p)) {
        const made = setUpRoutine(p, botId);
        file.update((s) => void s.kinds.push({ type: p.type, topic: p.topic, freq: p.freq, minutes: p.minutes, from: p.from, outcome: "routine", description: made.description, at: now(), routineId: made.routine.id, proposalId: made.proposalId }));
        setUp.push(made.description);
        learned.push(...p.from);
        res.routines++;
      }
    }

    // Would send, post, pay, change or delete: an ordinary suggestion card, never set up.
    for (const p of cards) {
      const description = describe(p);
      const r = improve.addSuggestions(`muse-watch-${ymd}`, [
        {
          title: `${names(p.from)} ${does(p)} this for you: ${description}`.slice(0, 120),
          problem: `${names(p.from)} ${does(p)} this for you, but it would send, post, pay, buy, change or delete something outside DanDroid, so DanDroid has not set it up.`,
          change: `Set up a DanDroid routine for this, asking for your OK before each action. ${examples(p)}`,
          area: "other",
          risk: "medium",
          evidence: examples(p),
        },
      ]);
      if (r.added.length) {
        file.update((s) => void s.kinds.push({ type: p.type, topic: p.topic, freq: p.freq, minutes: p.minutes, from: p.from, outcome: "card", description, at: now(), proposalId: r.added[0].id }));
        res.cards++;
      }
    }

    // Needs something DanDroid can't do: ONE cloud build a day.
    const build = opts.build ?? (improve.codingAgent() ? improve.requestBuild : undefined);
    const gap = gaps[0];
    if (gap && build && state().lastBuildDate !== ymd) {
      const description = describe(gap);
      file.update((s) => void (s.lastBuildDate = ymd));
      try {
        const b = await build(
          `Learned from ${names(gap.from)}: ${GAP_TEXT[gap.gap ?? ""] ?? "a new ability"}`,
          `${names(gap.from)} proactively ${gap.from.length > 1 ? "help" : "helps"} with this and DanDroid can't yet: ${description}. Add the read-only ability DanDroid needs to do the same job itself: it must only read information and tell the person with a notification, and must never send, post, pay, buy, delete, accept or change anything outside DanDroid. Add a test. Do not store or log message text.`,
        );
        if (b?.status !== "failed") {
          file.update((s) => void s.kinds.push({ type: gap.type, topic: gap.topic, freq: gap.freq, minutes: gap.minutes, from: gap.from, outcome: "build", description, at: now(), proposalId: b?.id }));
          res.builds++;
        }
      } catch {
        /* tried again tomorrow */
      }
    }

    if (setUp.length) {
      file.update((s) => void (s.lastSetUp = { at: now(), items: setUp }));
      await notifyUser({
        title: `DanDroid now does ${setUp.length} thing${setUp.length === 1 ? "" : "s"} ${names(learned)} ${learned.length > 1 ? "were" : "was"} doing`,
        body: setUp.join("; ").slice(0, 400),
        priority: "normal",
        type: "muse-watch",
        source: "Learning from your assistants",
        link: "improve:",
      });
    }
    emit("muse-watch.changed", {});
    emit("improve.changed", {});
    return { ...res, ran: true };
  } finally {
    running = false;
  }
}

/** Undo: removes (or has already lost) exactly the routine this made, and remembers not to make it again. */
export function undo(proposalId: string) {
  const rec = state().kinds.find((k) => k.proposalId === proposalId && k.outcome === "routine");
  if (!rec) throw new Error("That isn't something DanDroid learned from another assistant.");
  if (rec.undone) throw new Error("Already undone.");
  if (rec.routineId && getRoutine(rec.routineId)) deleteRoutine(rec.routineId);
  file.update(() => void (rec.undone = true));
  improve.markMuseUndone(proposalId, "Undone. The routine was removed and DanDroid won't set this up again.");
  emit("muse-watch.changed", {});
  return { ok: true };
}

export function setEnabled(enabled: boolean) {
  file.update((s) => void (s.enabled = enabled));
  emit("muse-watch.changed", {});
  return status();
}

export function status() {
  const s = state();
  return {
    enabled: s.enabled,
    assistants: assistantsView(),
    time: s.time,
    lastWatchAt: s.lastWatchAt ?? null,
    lastSetUp: s.lastSetUp ?? null,
    setUp: s.kinds.filter((k) => k.outcome === "routine" && !k.undone).map((k) => ({ description: k.description, from: names(k.from ?? ["muse"]), at: k.at, proposalId: k.proposalId })),
  };
}

/** Checks every minute: after the watch time, once a day, outside quiet hours. */
let ticker: NodeJS.Timeout | null = null;
export function startMuseWatch() {
  if (ticker) return;
  let checks = 0;
  const tick = () => {
    const s = state();
    // Every ten minutes: has one of the assistants sent its first notification? Then start reading it.
    if (s.enabled && checks++ % 10 === 0) void watchAssistants();
    const p = localParts(new Date());
    if (!s.enabled || p.hm < s.time || s.lastWatchDate === p.ymd || inQuietHours()) return;
    void runWatch().catch(() => {});
  };
  ticker = setInterval(tick, 60_000);
  ticker.unref?.();
  if (state().enabled) void watchAssistants();
}
