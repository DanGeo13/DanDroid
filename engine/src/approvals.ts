import { emit } from "./events.ts";
import { currentTask, getTask, step as activityStep, update as activityUpdate } from "./activity.ts";
import { id } from "./util.ts";
import { getBot, updateBot } from "./bots.ts";
import { notifyUser } from "./notify.ts";
import { workerFor } from "./side-work.ts";

/**
 * Approval and question cards. A bot that wants to do something risky
 * pauses here until you tap Allow / Deny (on the phone, in the
 * notification, or on the website). Questions work the same way.
 */
interface Pending {
  id: string;
  kind: "approval" | "question";
  botId: string;
  /** The worker that asked, when it is one request of several (side-work.ts). */
  worker?: string;
  /** The request it's about (the chat shows it only when the bot is working on more than one). */
  about?: string;
  title: string;
  detail: string;
  tool?: string;
  /** Plain description of the permission type ("changing things in googlecalendar"). */
  toolLabel?: string;
  options?: string[];
  /** Where the card points the person (e.g. a settings screen), for things only Android can grant. */
  link?: string;
  resolve: (r: { allow: boolean; answer?: string; always?: boolean }) => void;
  createdAt: string;
}
const pending = new Map<string, Pending>();

export function pendingCards() {
  return [...pending.values()].map(({ resolve, ...rest }) => rest);
}

/** tool = the permission type key; a bot that was told "always allow" for it isn't asked again. */
export function requestApproval(botId: string, tool: string, title: string, detail: string, signal?: AbortSignal, label?: string) {
  const bot = getBot(botId);
  if (bot?.alwaysAllow.includes(tool)) return Promise.resolve({ allow: true });
  return open({ kind: "approval", botId, tool, toolLabel: label, title, detail }, signal);
}

/**
 * A one-off approval with a phone notification but no "always allow" option: every request is asked on its own.
 * Returns the card id so the caller can expire it (settle) if what it was asked about changes.
 */
export function requestBoundApproval(botId: string, title: string, detail: string, options?: { toolLabel: string; skipRoutineTriggers: boolean }) {
  let cardId = "";
  const result = open({ kind: "approval", botId, title, detail, toolLabel: options?.toolLabel }, undefined, (card) => { cardId = card.id; }, true, options?.skipRoutineTriggers);
  return { cardId, result };
}

/** A user-initiated card with no standing permission option or phone notification. */
export function requestOneTimeApproval(botId: string, title: string, detail: string, signal: AbortSignal) {
  let cardId = "";
  const result = open({ kind: "approval", botId, title, detail }, signal, (card) => { cardId = card.id; });
  return { cardId, result };
}

/** A card for something a feature is missing (a choice, a permission, a key). Notifies like any card; `link` points at the setting when the card can't grant it itself. */
export function requestNeed(botId: string, spec: { kind: "approval" | "question"; title: string; detail: string; options?: string[]; link?: string }) {
  let cardId = "";
  const result = open({ kind: spec.kind, botId, title: spec.title, detail: spec.detail, options: spec.options, link: spec.link }, undefined, (card) => { cardId = card.id; }, true);
  return { cardId, result };
}

export function askQuestion(botId: string, question: string, options: string[] | undefined, signal?: AbortSignal) {
  return open({ kind: "question", botId, title: question, detail: "", options }, signal);
}

/** Live-activity step for each waiting card. */
const steps = new Map<string, string | undefined>();

function open(p: Omit<Pending, "id" | "resolve" | "createdAt">, signal?: AbortSignal, userInitiated?: (card: Pending) => void, notifyAnyway = false, skipRoutineTriggers = false) {
  return new Promise<{ allow: boolean; answer?: string; always?: boolean }>((resolve) => {
    const worker = workerFor(p.botId);
    const about = getTask(currentTask(p.botId) ?? "")?.title;
    const card: Pending = { ...p, ...(about ? { about } : {}), ...(worker !== p.botId ? { worker } : {}), id: id("card"), createdAt: new Date().toISOString(), resolve };
    pending.set(card.id, card);
    // Live activity: the bot is now waiting on the person (only shows while that bot has a task running).
    steps.set(card.id, activityStep(p.botId, {
      stage: "approval", capability: "approval", status: p.kind === "approval" ? "approval" : "input",
      summary: p.kind === "approval" ? `Waiting for your OK: ${p.title.slice(0, 80)}` : "Waiting for your answer",
    }));
    const { resolve: _r, ...pub } = card;
    emit("card", { card: pub });
    const bot = getBot(p.botId);
    if (userInitiated) userInitiated(card);
    if (!userInitiated || notifyAnyway) void notifyUser({
      title: `${bot?.emoji ?? "🤖"} ${bot?.name ?? "Bot"} ${p.kind === "approval" ? "needs your OK" : "has a question"}`,
      body: p.kind === "approval" ? `${p.title}\n${p.detail}`.slice(0, 300) : p.title,
      botId: p.botId,
      cardId: card.id,
      link: p.link,
      actions: p.kind === "approval" ? ["Allow", "Deny"] : undefined,
      priority: "high",
      skipRoutineTriggers,
    });
    signal?.addEventListener("abort", () => settle(card.id, { allow: false, answer: "(stopped)" }), { once: true });
  });
}

export function settle(cardId: string, r: { allow: boolean; answer?: string; always?: boolean }) {
  const card = pending.get(cardId);
  if (!card) return false;
  pending.delete(cardId);
  activityUpdate(card.botId, steps.get(cardId), { status: r.allow ? "completed" : card.kind === "approval" ? "blocked" : "completed", ...(card.kind === "approval" ? { summary: r.allow ? `You said yes: ${card.title.slice(0, 80)}` : `You said no: ${card.title.slice(0, 80)}` } : {}) });
  steps.delete(cardId);
  if (r.always && card.tool) {
    const bot = getBot(card.botId);
    if (bot && !bot.alwaysAllow.includes(card.tool)) updateBot(bot.id, { alwaysAllow: [...bot.alwaysAllow, card.tool] });
  }
  emit("card.settled", { cardId, allow: r.allow, answer: r.answer });
  card.resolve(r);
  return true;
}
