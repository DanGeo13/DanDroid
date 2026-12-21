/**
 * Short-lived helpers: instead of keeping a row of bots that sit idle, the main assistant starts a helper for one
 * separate job (research, a comparison, a long check), and the helper closes itself when it's no longer needed:
 *   - "done": as soon as its job is finished (the result goes back to the main chat as a note);
 *   - "chat": when the main chat starts a new conversation (or goes back to an earlier one);
 *   - "date": on a date (at most 30 days away).
 * Every helper also has a closing date as a safety net, so none is left behind.
 *
 * A helper is an ordinary bot with `helper` set, so it uses the same agent loop, tools and approval rules. It can
 * never have looser rules or more tool groups than the bot that started it, and it can't start helpers itself.
 * Closing removes the helper and its chat; routines it made move to the bot that started it, so nothing stops.
 */
import { addMessage, createBot, deleteBot, getBot, listBots, updateBot, type Bot, type HelperInfo } from "./bots.ts";
import { clearMarks } from "./shared-context.ts";
import { isBusy, stopBot } from "./agent.ts";
import { emit } from "./events.ts";
import { listRoutines, updateRoutine } from "./routines.ts";
import { assignTask, getTask, onTaskFinish } from "./work-list.ts";
import { logAction } from "./process-log.ts";
import { clip, now } from "./util.ts";

const DAY = 86_400_000;
export const MAX_HELPERS = 4;
export const MAX_HELPER_DAYS = 30;
/** How long each kind lives at most, as a safety net. */
const SAFETY_DAYS: Record<HelperInfo["closeWhen"], number> = { done: 3, chat: 7, date: MAX_HELPER_DAYS };
const RANK: Record<Bot["approvalMode"], number> = { "ask-all": 0, "ask-risky": 1, auto: 2 };

export const helpers = () => listBots().filter((b) => b.helper);

export interface StartInput {
  byBot: string;
  name: string;
  job: string;
  instructions?: string;
  closeWhen?: HelperInfo["closeWhen"];
  /** For "date": days from now (1–30). */
  days?: number;
  /** Tool groups the helper may use; never more than the starter has. */
  tools?: Partial<Bot["tools"]>;
}

/** Starts a helper and gives it its job. */
export function startHelper(input: StartInput, at = new Date()) {
  const by = getBot(input.byBot);
  if (!by) throw new Error("Unknown bot.");
  if (by.helper) throw new Error("A helper can't start helpers; do the work yourself or report back.");
  const job = String(input.job ?? "").trim();
  if (!job) throw new Error("Say what the helper should do.");
  if (job.length > 4000) throw new Error("Keep the job under 4,000 characters.");
  if (helpers().length >= MAX_HELPERS) throw new Error(`There are already ${MAX_HELPERS} helpers open. Close one first (helper_close) or wait for one to finish.`);
  const closeWhen = input.closeWhen ?? "done";
  if (!["done", "chat", "date"].includes(closeWhen)) throw new Error("closeWhen must be done, chat or date.");
  let days = SAFETY_DAYS[closeWhen];
  if (closeWhen === "date") {
    days = Math.round(Number(input.days));
    if (!Number.isFinite(days) || days < 1 || days > MAX_HELPER_DAYS) throw new Error(`Give the number of days, 1 to ${MAX_HELPER_DAYS}.`);
  }
  const name = clip(String(input.name ?? "").trim() || "Helper", 30);
  if (listBots().some((b) => b.name.toLowerCase() === name.toLowerCase())) throw new Error(`There's already a bot called ${name}; choose another name.`);
  const tools = { ...by.tools };
  for (const k of Object.keys(tools) as (keyof Bot["tools"])[]) if (input.tools && input.tools[k] === false) tools[k] = false;
  const info: HelperInfo = { job: clip(job, 300), startedBy: by.id, startedAt: at.toISOString(), closeWhen, closeAt: new Date(at.getTime() + days * DAY).toISOString() };
  const extra = String(input.instructions ?? "").trim();
  const bot = createBot({
    name,
    emoji: "🧩",
    color: "#7b6ef6",
    persona: `You are ${name}, a short-lived helper that ${by.name} started for one job. Do the job with your tools, then finish with a short summary of what you found or did and anything left; it goes back to ${by.name}. You close by yourself afterwards, so don't offer ongoing help.${extra ? `\n\n${clip(extra, 2000)}` : ""}`,
    providerId: by.providerId,
    model: by.model,
    // Never looser than the bot that started it.
    approvalMode: RANK[by.approvalMode] < RANK["ask-risky"] ? by.approvalMode : "ask-risky",
    tools,
    skills: by.skills,
  });
  updateBot(bot.id, { helper: info });
  emit("settings.changed", {});
  const task = assignTask({ botId: bot.id, request: job, byBot: by.id, internal: true });
  updateBot(bot.id, { helper: { ...info, taskId: task.task.id } });
  logAction({ who: "dandroid", by: by.name, what: `Started helper ${name}`, why: clip(job, 200), tools: ["Helpers"], outcome: "done", detail: closeWhen === "date" ? `Closes in ${days} days` : closeWhen === "chat" ? "Closes when the main chat starts a new conversation" : "Closes when its job is done" });
  return { bot: getBot(bot.id)!, taskId: task.task.id, closeAt: info.closeAt };
}

/** Closes a helper: tells the bot that started it, moves any routines, then removes the helper and its chat. */
export function closeHelper(botId: string, reason: string): boolean {
  const bot = getBot(botId);
  if (!bot?.helper) return false;
  if (isBusy(bot.id)) stopBot(bot.id);
  const starter = getBot(bot.helper.startedBy);
  for (const r of listRoutines(bot.id)) if (starter) updateRoutine(r.id, { botId: starter.id });
  if (starter) {
    const m = addMessage(starter.id, { role: "note", text: `🧩 Helper ${bot.name} closed (${reason}).`, status: "done", source: "helper" });
    emit("message", { botId: starter.id, message: m });
  }
  deleteBot(bot.id);
  clearMarks(bot.id);
  emit("settings.changed", {});
  logAction({ who: "dandroid", by: starter?.name ?? "DanDroid", what: `Closed helper ${bot.name}`, why: reason, tools: [], outcome: "done" });
  return true;
}

/** The main chat started a new conversation (or reopened an earlier one): close its "until this chat ends" helpers. */
export function chatChanged(botId: string) {
  for (const h of helpers()) if (h.helper!.startedBy === botId && h.helper!.closeWhen === "chat") closeHelper(h.id, "the chat it was helping with ended");
}

/** Closes helpers whose time is up (or whose starter is gone). Run every few minutes and at start-up. */
export function sweepHelpers(at = new Date()) {
  let closed = 0;
  for (const h of helpers()) {
    const info = h.helper!;
    const due = Date.parse(info.closeAt) <= at.getTime();
    const orphan = !getBot(info.startedBy);
    if ((due || orphan) && !isBusy(h.id)) closed += Number(closeHelper(h.id, orphan ? "the bot that started it is gone" : info.closeWhen === "date" ? "its time was up" : "it wasn't needed any more"));
  }
  return closed;
}

/** For the main assistant and the screens: what's open and when each closes. */
export function helperList() {
  return helpers().map((h) => {
    const t = h.helper!.taskId ? getTask(h.helper!.taskId) : undefined;
    return { id: h.id, name: h.name, job: h.helper!.job, closeWhen: h.helper!.closeWhen, closeAt: h.helper!.closeAt, status: t?.status ?? "idle", busy: isBusy(h.id) };
  });
}

let timer: ReturnType<typeof setInterval> | null = null;
/** Follows helper jobs (close when done) and checks closing dates every 5 minutes. */
export function startHelpers() {
  if (timer) return;
  onTaskFinish((t) => {
    const h = getBot(t.botId);
    if (h?.helper?.closeWhen === "done" && h.helper.taskId === t.id) setTimeout(() => closeHelper(h.id, t.status === "done" ? "its job is done" : `its job ${t.status === "failed" ? "couldn't be finished" : "was stopped"}`), 0);
  });
  sweepHelpers();
  timer = setInterval(() => {
    try {
      sweepHelpers();
    } catch {
      /* try again next time */
    }
  }, 5 * 60_000);
  timer.unref?.();
}
