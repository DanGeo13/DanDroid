import { getBot } from "./bots.ts";
import { getMainBotId } from "./playbook.ts";
import { pendingCards, requestNeed, settle } from "./approvals.ts";
import { getRoutine, updateRoutine } from "./routines.ts";
import { routineAllowlist } from "./request-size.ts";
import { getDestination, setDestination, type CalendarInfo } from "./calendar.ts";
import * as improve from "./improve.ts";

/**
 * When a feature can't run because a choice, a permission or a key is missing, it posts ONE card here
 * instead of only logging it. At most one open card per missing thing (its key); the next one is only
 * posted after the person answers it, or the card goes away. Answering applies only that one choice.
 * Things only Android can grant (notification access, location) can't be granted from a card: the card
 * says so in one line and links to the setting.
 */
const open = new Map<string, string>(); // key → card id

const cardBot = () => {
  const imp = improve.improverBot();
  return imp?.id ?? getMainBotId() ?? undefined;
};

/** Is a card for this missing thing still waiting for an answer? */
export const needIsOpen = (key: string) => {
  const id = open.get(key);
  return Boolean(id && pendingCards().some((c) => c.id === id));
};

interface NeedSpec {
  kind: "approval" | "question";
  title: string;
  detail: string;
  options?: string[];
  link?: string;
}

/** Posts the card unless one for `key` is already open. `onAnswer` runs only when the person answers; it never throws out. */
export function postNeed(key: string, spec: NeedSpec, onAnswer: (r: { allow: boolean; answer?: string }) => void | Promise<void>): { posted: boolean; cardId?: string } {
  if (needIsOpen(key)) return { posted: false, cardId: open.get(key) };
  const botId = cardBot();
  if (!botId || !getBot(botId)) return { posted: false };
  const { cardId, result } = requestNeed(botId, spec);
  open.set(key, cardId);
  void result.then(async (r) => {
    if (open.get(key) === cardId) open.delete(key);
    if (r.answer === "(stopped)" || r.answer === "(expired)") return;
    try {
      await onAnswer(r);
    } catch {
      /* a failed answer changes nothing; the feature asks again next time */
    }
  });
  return { posted: true, cardId };
}

/** Closes a card whose need went away by itself (e.g. the setting was turned on). */
export function clearNeed(key: string) {
  const id = open.get(key);
  open.delete(key);
  if (id) settle(id, { allow: false, answer: "(expired)" });
}

/** "Which calendar is Compass?": the candidates become the options; the answer sets only the destination calendar. */
export function needCalendarChoice(calendars: CalendarInfo[], what = "new events"): { posted: boolean } {
  const writable = calendars.filter((c) => c.writable).slice(0, 8);
  if (!writable.length) return { posted: false };
  const label = (c: CalendarInfo) => (writable.filter((x) => x.name === c.name).length > 1 ? `${c.name} (${c.accountAlias})` : c.name);
  return postNeed(
    "calendar-destination",
    { kind: "question", title: `Which calendar should DanDroid use for ${what}?`, detail: "DanDroid never guesses which calendar to write to. Pick one.", options: writable.map(label) },
    (r) => {
      if (getDestination()) return; // already chosen another way meanwhile
      const hit = writable.find((c) => label(c) === r.answer);
      if (hit) setDestination({ accountId: hit.accountId, calendarId: hit.calendarId, name: hit.name, accountAlias: hit.accountAlias });
    },
  );
}

/** A permission only Android can grant: the card explains in one line and links to the setting. Answering changes nothing. */
export function needDevicePermission(feature: string, what: string, settingText: string, link: string) {
  return postNeed(`device:${feature}:${link}`, { kind: "question", title: `${feature} can't ${what}`, detail: `Turn it on in ${settingText}. Android has to allow this, so it can't be done from here.`, options: ["OK"], link }, () => {});
}

/** A routine tried to use a tool it isn't allowed: an approval card that grants exactly that tool to that routine. */
export function needRoutineTool(routineId: string, tool: string) {
  const r = getRoutine(routineId);
  if (!r) return { posted: false };
  return postNeed(
    `routine-tool:${routineId}:${tool}`,
    { kind: "approval", title: `Let "${r.title}" use ${tool}?`, detail: `This routine tried to use ${tool}, which it isn't allowed to. Allow adds only that tool to this routine. Nothing else changes.` },
    (a) => {
      if (!a.allow) return;
      const cur = getRoutine(routineId);
      if (!cur) return;
      const list = routineAllowlist(cur);
      if (!list) return; // it already has all of its bot's tools
      if (!list.includes(tool)) updateRoutine(routineId, { allowedTools: [...list, tool] });
    },
  );
}
