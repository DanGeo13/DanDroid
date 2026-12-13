import { AUTO, markEffortUnsupported, pickModel } from "./model-router.ts";
import { HUMAN_STYLE } from "./speech-style.ts";
import { speechPrefs } from "./settings.ts";
import { addMessage, getBot, history, messages, patchMessage, setHistory, updateBot, type Bot, type ChatMessage } from "./bots.ts";
import { emit } from "./events.ts";
import { checkMessage } from "./conversation-notes.ts";
import { provider, renamedProvider, settings, updateSettings, type ProviderConfig } from "./settings.ts";
import { ensureRunning, isRunnerUrl } from "./local-model.ts";
import { getSecret, hasSecret } from "./secrets.ts";
import { allFailedMessage, classifyFailure, fallbackOrder, runChain, switchNote, type Failure, type ProviderReport } from "./fallback.ts";
import { pendingCards } from "./approvals.ts";
import { anthropicTurn } from "./providers/anthropic.ts";
import { openaiTurn } from "./providers/openai.ts";
import { runCli } from "./providers/cli.ts";
import { isSignedIn } from "./subscriptions.ts";
import { describeSkills, SELF_SERVICE, gate, memoryContext, toolsFor, type Tool } from "./tools/index.ts";
import { VOLATILE_HEADING } from "./savings/prompt-cache.ts";
import { playbookContext } from "./playbook.ts";
import { accessNote, LATEST_ACCESS_UPDATE } from "./access-updates.ts";
import { clip, errorText, id as newId } from "./util.ts";
import * as gw from "./gateway.ts";
import { outputCap, sanitiseError, ShownError, taskKind, type TaskKind } from "./output-cap.ts";
import { config } from "./config.ts";
import { fmtLong, localParts } from "./time.ts";
import { calendarDays, quickFollowUp, quickRequest, routineRequest, type Quick } from "./quick-answers.ts";
import { looksLikeCode, looksSecret } from "./audit.ts";
import { mcpTokenFor } from "./mcp-server.ts";
import { bridge, bridgeAvailable } from "./bridge.ts";
import type { Block, ModelTurn, Msg } from "./types.ts";
import { noteFailure, noteUsage } from "./usage-limits.ts";
import { toBlocks, type Attachment } from "./files.ts";
import { logRequest, prepareRequest } from "./request-size.ts";
import { getRoutine, getRun, listRoutines, listRuns } from "./routines.ts";
import { usesScript } from "./routine-scripts.ts";
import { feature, cacheTTLSeconds, FEATURES, type FeatureName } from "./features.ts";
import { recordUsage } from "./usage-ledger.ts";
import { cacheKey, cachedTurn, rememberTurn } from "./savings/response-cache.ts";
import { compactToolResults } from "./savings/tool-compact.ts";
import { randomBytes } from "node:crypto";
import { catchUp, hasMark, markSeen, otherChats } from "./shared-context.ts";
import { ESCALATE, LOCAL_RULES, isEscalation, localFirstPrefs, logDecision, noteLocalTurn, phoneProvider, route, takeCatchUp } from "./local-first.ts";
import { coreBlock } from "./memory-layers/core.ts";
import { answerLocally, expertActivity, NoLocalExpert, showActivity } from "./intelligence/assistant.ts";
import { planTask } from "./intelligence/orchestrator.ts";
import { expertLoads, prefs as expertPrefs, specialistsReady } from "./intelligence/lifecycle.ts";
import { deterministicRequest, localAnswer } from "./intelligence/routines.ts";
import { EXTERNAL_REQUEST } from "./intelligence/router.ts";
import { countUsage, describeTool, endTask, startTask, step as activityStep, update as activityUpdate, currentTask } from "./activity.ts";
import { BLOCKED_TEXT, PolicyBlocked, checkInference, domainForSource, isLocalProvider, localOnly, providerClass, type Domain } from "./policy.ts";

const MAX_STEPS = 40;
const running = new Map<string, AbortController>();
type Queued = { text: string; source: string; attachments?: Attachment[]; tag?: string; /** What the person said, without added instructions (for phone-model-first routing). */ raw?: string; /** The chat message this is (left out of catch-ups: it's sent as itself). */ msgId?: string };
const queues = new Map<string, Queued[]>();
/** How a turn ended: which tagged requests it covered (e.g. routine runs), and whether it failed or was stopped. */
export interface TurnInfo {
  tags: string[];
  failed: boolean;
  aborted: boolean;
  /** Which AI answered (or failed last), each failed attempt and whether a backup AI was used. */
  provider?: ProviderReport;
}
/** Called with the bot's final reply when a turn ends (voice read-aloud, assistant answers, routine runs). */
type TurnEnd = (botId: string, reply: string, info: TurnInfo) => void;
const turnEndListeners = new Set<TurnEnd>();
export const onTurnEnd = (fn: TurnEnd) => {
  turnEndListeners.add(fn);
  return () => turnEndListeners.delete(fn);
};
type TurnStart = (botId: string, tags: string[]) => void;
const turnStartListeners = new Set<TurnStart>();
export const onTurnStart = (fn: TurnStart) => {
  turnStartListeners.add(fn);
  return () => turnStartListeners.delete(fn);
};
const lastReply = new Map<string, string>();
const lastFailed = new Set<string>();
const lastReport = new Map<string, ProviderReport>();
/** Tool actions that finished during this request (name and a short result), so a backup AI never repeats them. */
const completed = new Map<string, string[]>();
/** Tags of the turn a bot is working on now (tools use this to know which routine run they serve). */
const currentTags = new Map<string, string[]>();
export const currentRunTags = (botId: string) => currentTags.get(botId) ?? [];

function announceEnd(botId: string, reply: string, info: TurnInfo) {
  for (const l of turnEndListeners) {
    try {
      l(botId, reply, info);
    } catch {
      /* listener problems never stop the bot */
    }
  }
}

export const isBusy = (botId: string) => running.has(botId);
export const busyBots = () => [...running.keys()];

/** Lets the Android shell keep the CPU awake (screen off) only while a bot works. */
function tellShellBusy() {
  if (bridgeAvailable()) void bridge("/busy", { busy: running.size > 0 }).catch(() => {});
}

export function stopBot(botId: string) {
  running.get(botId)?.abort();
  // Requests still waiting are dropped: tell their owners (e.g. routine runs) they were stopped.
  const waiting = (queues.get(botId) ?? []).map((q) => q.tag).filter((t): t is string => Boolean(t));
  queues.delete(botId);
  if (waiting.length) announceEnd(botId, "", { tags: waiting, failed: true, aborted: true });
}

/** Takes one waiting request (by its tag) off a bot's queue. True if it was still waiting. */
export function stopQueued(botId: string, tag: string): boolean {
  const q = queues.get(botId) ?? [];
  const i = q.findIndex((x) => x.tag === tag);
  if (i < 0) return false;
  q.splice(i, 1);
  return true;
}

/** Stops only the turn a bot is working on now; requests waiting behind it still run. */
export function stopCurrentTurn(botId: string) {
  running.get(botId)?.abort();
}

/** Work-list tasks run as their own turn, never batched with other messages (so each can be stopped on its own). */
const solo = (q: Queued) => Boolean(q.tag?.startsWith("task:"));
function nextBatch(q: Queued[]): Queued[] {
  if (!q.length) return [];
  if (solo(q[0])) return q.splice(0, 1);
  const n = q.findIndex(solo);
  return q.splice(0, n < 0 ? q.length : n);
}
/** Chat messages still waiting their turn: not shown to the AI as if they'd already been said. */
const waitingIds = (botId: string) => (queues.get(botId) ?? []).map((x) => x.msgId).filter((x): x is string => Boolean(x));

export function resolveProvider(bot: Bot): ProviderConfig {
  const s = settings();
  const id = renamedProvider(bot.providerId) ?? s.defaultProvider ?? s.providers.find((p) => p.enabled)?.id;
  const p = id ? provider(id) : undefined;
  if (!p || !p.enabled) throw new Error("No AI is set up for this bot yet. Open Settings → AI and sign in to Claude or ChatGPT.");
  return p;
}

function providerOf(bot: Bot): ProviderConfig | undefined {
  try {
    return resolveProvider(bot);
  } catch {
    return undefined;
  }
}

function approvalContext(bot: Bot): string {
  if (bot.approvalMode === "ask-all") return "This bot asks for approval for tool actions, including reads.";
  if (bot.approvalMode === "auto") return "This bot lets ordinary tool actions run automatically. Some tools always ask for approval.";
  return "Reading emails, calendars, files and web pages runs directly. Actions such as sending, buying, posting, deleting or changing things ask for approval.";
}

const cliToolContext = "Use the mausdroid MCP server for the phone browser and connected apps such as Gmail, Calendar and Drive. Call the tool directly. DanDroid applies the bot's current approval settings and shows any approval card.";

export function systemPrompt(bot: Bot, extra = ""): string {
  const s = settings();
  const when = fmtLong(new Date());
  // Layered memory: the clock moves to the very end so everything before it stays the same between messages and
  // can be read from Claude's prompt cache (compress.layerCache). Off: exactly as before.
  const stableClock = feature("memory.eidetic");
  return [
    bot.persona || `You are ${bot.name}, a helpful assistant.`,
    stableClock
      ? `\n\nYou are ${bot.name}, one of the person's bots in DanDroid, an agent app running on their Android phone.`
      : `\n\nYou are ${bot.name}, one of the person's bots in DanDroid, an agent app running on their Android phone. It is ${when} (${s.timeZone}).`,
    "For travel questions about the person's plans (when to leave, driving time, traffic, tolls, trains, buses, delays) use the journey tools first (journeys_today, journey_drive, journey_transit; journeys_status / journeys_test_keys for the keys): they use the person's own TomTom and Transport for NSW keys and live data. Only search the web if those tools can't answer (no key, or the trip isn't in today's plans), and say so.",
    "Work step by step with your tools. Prefer the quickest reliable tool (web_fetch before the browser; connected apps before the browser).",
    approvalContext(bot),
    "If the app you need isn't connected, start connecting it (connected apps: manage connections) and give the person the sign-in link; never ask them to copy and paste what you could read yourself. Earlier messages in a chat can be out of date (apps get connected, access changes): try the tool again before saying something can't be reached, and if it really can't, say exactly which source you tried and what's missing.",
    "Never type passwords, card numbers or one-time codes yourself: if a site needs a login use browser_ask_login.",
    "For Facebook, Messenger and WhatsApp never drive the person's account in the browser (it can get them banned); draft text for them to send instead.",
    "Reply Desk holds messages that may need the person's reply (email and messaging apps): reply_desk_list, reply_desk_show (puts the message card with its editable draft in this chat), reply_desk_draft, reply_desk_mark. You never send: the person approves email sends and sends app messages themselves. Resources keeps links and documents (saved automatically, grouped by keywords, older ones archived but searchable): resource_search to remind them, resource_tag to file things, and when they say they don't need something any more (\"don't worry about that, you can delete it\") delete it with resource_delete — one or many.",
    "Travel: for \"nearest/closest X\", \"find me a X on the way\", \"direct me to a X\" or \"is there a X on the left/right up here\" use place_ahead (it knows the direction of travel and the side of the road), not a web search. Then ask \"Want directions?\" unless they already said \"direct me\", and use place_navigate only once they want directions. Keep these answers short and speakable while they drive.",
    speechPrefs().humanStyle ? HUMAN_STYLE : "Reply in plain, friendly language. Keep answers short unless asked for detail.",
    describeSkills(bot.skills),
    SELF_SERVICE,
    memoryContext(bot.id),
    playbookContext(bot),
    extra,
    // Recent chats with the other bots change often: kept after the cached part (with the clock).
    ...(stableClock ? [`${VOLATILE_HEADING}${otherChats(bot.id).trim()}${otherChats(bot.id) ? "\n\n" : ""}It is ${when} (${s.timeZone}).`] : [otherChats(bot.id)]),
  ].join(" ");
}

/** OpenRouter gets an explicit reply-length cap from the task (the others are unchanged). */
const capFor = (p: ProviderConfig, kind: TaskKind) => (p.baseUrl?.includes("openrouter.ai") ? outputCap(kind) : undefined);

interface TurnMeta {
  bot: string;
  turnId: string;
  tier?: string;
  /** Tokens already saved earlier in the pipeline (compress.contextGuru). */
  saved?: { contextGuru?: number };
  /** A routine or other automatic run (counts against the daily AI budget). */
  source?: "you" | "automation";
  /** The bot whose live activity shows this call, and whether it is everyday help or coding work (policy.ts). */
  botId?: string;
  domain?: Domain;
}

/** Whether each bot's current turn is everyday help or DanDroid coding work (set per batch in drain). */
const turnDomain = new Map<string, Domain>();

/** Live activity for a model call: the first call of a task is reading the request, later ones work out the reply. */
function modelStep(botId: string | undefined, p: ProviderConfig, domain: Domain): string | undefined {
  if (!botId || !currentTask(botId)) return undefined;
  const cls = providerClass(p, domain);
  // Short names: "Local AI" for anything on your own devices, otherwise the service's own name (Claude, ChatGPT…).
  const name = cls === "local-model" ? "Local AI" : p.label;
  const first = !seenModel.has(currentTask(botId)!);
  seenModel.add(currentTask(botId)!);
  return activityStep(botId, {
    stage: first ? "understand" : "respond", capability: cls === "local-model" ? "local-model" : cls === "claude-dev" ? "claude-code" : cls === "codex-dev" ? "codex" : "remote-ai",
    provider: cls, source: name, summary: first ? `Understanding your request · ${name}` : `Working out the reply · ${name}`,
  });
}
const seenModel = new Set<string>();
const onFlags = () => (Object.keys(FEATURES) as FeatureName[]).filter(feature);
export const newTurnId = () => `t_${randomBytes(6).toString("hex")}`;

/**
 * One AI call. Token-saving steps, in this fixed order (each only when its flag is on):
 *   [before this function] prepareRequest (minimal tools + history) → compactToolResults (compress.contextGuru)
 *   → response cache lookup (mastra.responseCache) → provider cache markers (compress.layerCache, last change to the body)
 *   → the AI. Every call made with a key is written to the usage ledger (always on, numbers only).
 */
async function modelTurn(p: ProviderConfig, model: string, system: string, msgs: Msg[], tools: Tool[], signal: AbortSignal, onText: (d: string) => void, kind: TaskKind = taskKind({ hasTools: tools.length > 0 }), meta: TurnMeta = { bot: "-", turnId: newTurnId() }): Promise<ModelTurn> {
  // Local AI only: an online AI never does everyday work, whichever path asked (policy.ts).
  checkInference(p, meta.domain ?? "operational");
  const sid = modelStep(meta.botId, p, meta.domain ?? "operational");
  // A step counts its own usage; a call outside a chat task is counted here.
  if (!sid) countUsage(providerClass(p, meta.domain ?? "operational"));
  try {
    const turn = await modelTurnInner(p, model, system, msgs, tools, signal, onText, kind, meta);
    activityUpdate(meta.botId ?? "", sid, { status: "completed" });
    return turn;
  } catch (e) {
    activityUpdate(meta.botId ?? "", sid, { status: signal.aborted ? "cancelled" : "failed", error: errorText(e).slice(0, 200) });
    throw e;
  }
}

async function modelTurnInner(p: ProviderConfig, model: string, system: string, msgs: Msg[], tools: Tool[], signal: AbortSignal, onText: (d: string) => void, kind: TaskKind, meta: TurnMeta): Promise<ModelTurn> {
  const specs = tools.map((t) => t.spec);
  const flags = onFlags();
  const reuse = feature("mastra.responseCache");
  const rkey = reuse ? cacheKey({ provider: p.id, model, system, messages: msgs, tools: specs }) : "";
  const base = { turnId: meta.turnId, bot: meta.bot, provider: p.id, model, tier: meta.tier, flags, ...(meta.source ? { source: meta.source } : {}) };
  if (reuse) {
    const hit = cachedTurn(rkey, cacheTTLSeconds());
    if (hit) {
      const text = hit.turn.blocks.map((b: any) => b.text ?? "").join("");
      if (text) onText(text);
      recordUsage({ ...base, responseCacheHit: true, savings: { ...meta.saved, responseCache: hit.tokensIn } });
      return hit.turn;
    }
  }
  const cache = p.kind === "anthropic" && feature("compress.layerCache");
  const req = { model, system, messages: msgs, tools: specs, signal, onText, maxTokens: capFor(p, kind), ...(cache ? { cache: true } : {}) };
  const key = getSecret(`provider:${p.id}`);
  if (p.needsKey && !key) throw new Error(`${p.label} needs an API key (Settings → AI).`);
  const turn = p.kind === "anthropic" ? await anthropicTurn(req, key!) : await openaiTurn(req, p.baseUrl!, key);
  if (reuse) rememberTurn(rkey, turn);
  try {
    const u = turn.usage ?? {};
    recordUsage({
      ...base,
      responseCacheHit: false,
      tokensIn: u.input,
      tokensOut: u.output,
      cacheRead: u.cacheRead,
      cacheWrite: u.cacheWrite,
      // A cache read is billed at ~10% on Claude: ~90% of those tokens are saved.
      savings: { ...meta.saved, ...(cache && u.cacheRead ? { layerCache: Math.round(u.cacheRead * 0.9) } : {}) },
    });
  } catch {
    /* the ledger never breaks a reply */
  }
  return turn;
}

/** compress.contextGuru: smaller old tool output in what's sent (the saved chat is unchanged). Off: returned as it is. */
function shrink<T extends { messages: Msg[] }>(prepared: T): T & { savedTokens?: number } {
  if (!feature("compress.contextGuru")) return prepared;
  const c = compactToolResults(prepared.messages);
  return { ...prepared, messages: c.messages, savedTokens: c.savedTokens };
}

/** A self-contained writing request with no access to DanDroid actions. */
export async function writeDraft(botId: string, prompt: string, systemOverride?: string) {
  const bot = getBot(botId);
  if (!bot) throw new Error("No such bot");
  const p = resolveProvider(bot);
  const model = bot.model === AUTO ? (pickModel(p, `report: ${prompt}`, { botId: bot.id })?.model ?? p.defaultModel) : bot.model ?? p.defaultModel;
  const signal = AbortSignal.timeout(90_000);
  const system = systemOverride ?? "Write drafts using only the provided material. Never open files, use tools, or take actions.";
  if (p.kind === "subscription") {
    checkInference(p, "operational");
    countUsage(providerClass(p, "operational"));
    let text = "";
    for await (const event of runCli(p, { prompt, model, mcpUrl: "http://127.0.0.1:1/none", mcpToken: "-", systemPrompt: system }, signal)) {
      if (event.kind === "text") text += event.text ?? "";
      if (event.kind === "error") throw new Error(event.text);
    }
    return text.trim();
  }
  const turn = await modelTurn(p, model, system, [{ role: "user", content: [{ type: "text", text: prompt }] }], [], signal, () => {}, taskKind({ hasTools: false, draft: true }), { bot: bot.name, turnId: newTurnId(), tier: "draft" });
  return turn.blocks.flatMap((block) => block.type === "text" ? [block.text] : []).join("").trim();
}

/** Sends a message to a bot. Returns at once; progress arrives as events. */
/** `instructions` go to the AI with the message but aren't shown in the chat (e.g. how to speak a reply). */
export function sendToBot(botId: string, text: string, source = "you", attachments?: Attachment[], tag?: string, instructions?: string) {
  const bot = getBot(botId);
  if (!bot) throw new Error("No such bot");
  const msg = addMessage(botId, { role: "user", text, source, status: "done", ...(attachments?.length ? { attachments } : {}) });
  updateBot(botId, { lastMessageAt: msg.at });
  emit("message", { botId, message: msg });
  // Decision model (switch decisions.conversations, off by default): a loose end or worth remembering? Suggestion only.
  if (source === "you") void checkMessage(botId, msg).catch(() => {});
  const q = queues.get(botId) ?? [];
  const full = instructions ? `${text}\n\n${instructions}` : text;
  q.push({ text: source === "you" ? full : `[${source}] ${full}`, source, attachments, tag, raw: text, msgId: msg.id });
  queues.set(botId, q);
  if (!running.has(botId)) void drain(botId);
  return msg;
}

async function drain(botId: string) {
  const ctl = new AbortController();
  running.set(botId, ctl);
  emit("bot.busy", { botId, busy: true });
  tellShellBusy();
  let tags: string[] = [];
  try {
    while ((queues.get(botId) ?? []).length && !ctl.signal.aborted) {
      const batch = nextBatch(queues.get(botId)!);
      const bot = getBot(botId);
      if (!bot) break;
      lastReply.delete(botId);
      lastFailed.delete(botId);
      lastReport.delete(botId);
      completed.delete(botId);
      // An existing chat catches up on access changes once, so it doesn't act on outdated "blocked" results.
      if (bot.accessSeen !== LATEST_ACCESS_UPDATE) {
        const note = accessNote(bot.accessSeen);
        updateBot(botId, { accessSeen: LATEST_ACCESS_UPDATE });
        if (note && batch[0]) {
          batch[0] = { ...batch[0], text: `${note}\n\n${batch[0].text}` };
          const shown = addMessage(botId, { role: "note", text: "DanDroid's access was updated. Your bot will use its current tool settings in this chat.", status: "done" });
          emit("message", { botId, message: shown });
        }
      }
      tags = batch.map((b) => b.tag).filter((t): t is string => Boolean(t));
      currentTags.set(botId, tags);
      // Live activity: one task per batch, ended below with what really happened (activity.ts).
      const domain = domainForSource(batch[0]?.source);
      turnDomain.set(botId, domain);
      const task = startTask(botId, batch.map((b) => b.raw ?? b.text).join(" "), batch[0]?.source);
      const taskStart = task.at;
      let outcome: "completed" | "failed" | "blocked" = "completed";
      if (specialistsReady() || expertActivity(botId)) showActivity(botId, null);
      for (const l of turnStartListeners) {
        try {
          l(botId, tags);
        } catch {
          /* ignore */
        }
      }
      try {
        let usual = true;
        // "Use local models only" / "use online AI again": done in plain code, so it works even when no AI can answer.
        const said = batch.length === 1 && batch[0].source === "you" ? (batch[0].raw ?? batch[0].text).trim() : "";
        const switchTo = LOCAL_ON.test(said) ? "on" : LOCAL_OFF.test(said) ? "off" : null;
        if (switchTo) {
          await switchLocalOnly(bot, switchTo);
          usual = false;
        }
        // Everyday requests (weather, time, today's calendar, tasks, checks, routines with saved code) and short
        // follow-ups to the last one ("Tomorrow?", "And Saturday?"): plain code answers in about a second, no AI, and
        // before any model is chosen or started.
        const prevQuick = takeLastQuick(botId, batch[0]?.msgId);
        const quick = usual && said && !batch[0].attachments?.length ? plainCodeRequest(bot, said, prevQuick) : null;
        if (quick) {
          try {
            await runQuick(bot, quick, said, ctl.signal);
            usual = false;
          } catch (e) {
            if (ctl.signal.aborted) throw e;
            showActivity(botId, null); // couldn't: the AI answers as usual
          }
        }
        // One model per turn: a specialist that was loaded and then couldn't finish isn't followed by a second
        // on-phone model in the same turn (that's minutes of loading); an online AI may still take over.
        let specialistLoaded = false;
        if (usual && !skipSpecialists.delete(botId) && specialistsReady() && batch.every((b) => b.source === "you")) {
          const loadsBefore = expertLoads();
          try {
            await runSpecialistTurn(bot, batch, ctl.signal);
            usual = false;
          } catch (e) {
            specialistLoaded = expertLoads() > loadsBefore;
            // A specialist couldn't take it before replying: the bot's usual AI answers, and says so. With Local AI only
            // on, "usual" means the AI on this device (the branch below). "External inference: Blocked" means no other AI.
            if (!(e instanceof UseUsualAI) || ctl.signal.aborted || expertPrefs().external === "blocked") throw e instanceof UseUsualAI && e.cause instanceof Error ? e.cause : e;
            const who = localOnly() && domain === "operational" ? "the AI on this device" : resolveProvider(bot).label;
            activityStep(botId, { stage: "capabilities", capability: localOnly() ? "local-model" : "remote-ai", status: "completed", summary: `${e.message} So ${who} is answering as usual.` });
            showActivity(botId, null);
          }
        }
        if (!usual) {
          /* answered by the specialists */
        } else if (localOnly() && domain === "operational") {
          // Local AI only: the phone's own AI answers, or nobody does. No online backup is tried.
          const own = resolveProvider(bot);
          // The bot's own AI and backups that run on your devices, then any other AI you've set up on them.
          const localChain = () => {
            const local = [phoneProvider(), ...chainFor(own), ...settings().providers.filter((x) => x.enabled)].filter((x): x is ProviderConfig => Boolean(x) && isLocalProvider(x!));
            return local.filter((x, i) => local.findIndex((y) => y.id === x.id) === i);
          };
          // After a specialist was loaded this turn, only an AI that isn't on the phone's runner (e.g. your computer).
          const noSecondModel = (list: ProviderConfig[]) => (specialistLoaded ? list.filter((x) => !isRunnerUrl(x.baseUrl)) : list);
          let chain = noSecondModel(localChain());
          if (specialistLoaded && !chain.length) {
            skipSpecialists.add(botId); // sent again, it goes straight to the AI on this device
            throw new Error(`${SECOND_MODEL} Send your message again and the AI on this device will answer it.`);
          }
          // Nothing set up yet, but a model may be downloaded: start it (that also points DanDroid at it) and look again.
          if (!chain.length) {
            await ensureRunning((summary) => activityStep(botId, { stage: "capabilities", capability: "local-model", status: "running", summary })).catch(() => {});
            chain = localChain();
          }
          if (!chain.length) {
            checkInference(own, "operational"); // counts the refusal and throws for an online AI
            throw new PolicyBlocked(BLOCKED_TEXT);
          }
          await runWithBackups(bot, chain, batch, ctl.signal);
        } else {
          const own = resolveProvider(bot);
          // After a specialist was loaded this turn: no phone-first try and no AI on the phone's runner, only the others.
          const chain = specialistLoaded ? chainFor(own).filter((x) => !isRunnerUrl(x.baseUrl)) : chainFor(own);
          if (specialistLoaded && !chain.length) {
            skipSpecialists.add(botId);
            throw new Error(`${SECOND_MODEL} Send your message again and your usual AI will answer it.`);
          }
          if (specialistLoaded || !(await tryPhoneFirst(bot, own, batch, ctl.signal))) await runWithBackups(bot, chain, batch, ctl.signal);
        }
      } catch (e) {
        if (ctl.signal.aborted) break;
        // One alert per failed turn: an API turn has already shown its error in the chat.
        if (!(e instanceof ShownError)) {
          const m = addMessage(botId, { role: "assistant", text: `⚠️ ${errorText(e)}`, status: "error" });
          emit("message", { botId, message: m });
        }
        lastReply.set(botId, errorText(e));
        lastFailed.add(botId);
        outcome = e instanceof PolicyBlocked ? "blocked" : "failed";
        if (e instanceof PolicyBlocked) activityStep(botId, { stage: "approval", capability: "security", status: "input", summary: "Needs you: Local AI only is on and the on-phone AI isn't available" });
        else void noteFailure(providerOf(bot), errorText(e)).catch(() => {});
      }
      if (lastFailed.has(botId) && outcome === "completed") outcome = "failed";
      {
        const last = messages(botId, undefined, 5).filter((m) => m.role === "assistant" && m.at >= taskStart).at(-1);
        endTask(botId, ctl.signal.aborted ? "cancelled" : outcome, last?.id);
      }
      if (ctl.signal.aborted) break;
      announceEnd(botId, lastReply.get(botId) ?? "", { tags, failed: lastFailed.has(botId), aborted: false, provider: lastReport.get(botId) });
      tags = [];
    }
  } finally {
    if (currentTask(botId)) endTask(botId, "cancelled");
    turnDomain.delete(botId);
    currentTags.delete(botId);
    if (ctl.signal.aborted && tags.length) announceEnd(botId, lastReply.get(botId) ?? "", { tags, failed: true, aborted: true });
    running.delete(botId);
    emit("bot.busy", { botId, busy: false });
    tellShellBusy();
    if (ctl.signal.aborted) {
      const m = addMessage(botId, { role: "note", text: "Stopped.", status: "stopped" });
      emit("message", { botId, message: m });
    }
    // A message sent while this turn was being stopped (e.g. you interrupted a call reply with a new
    // question) is answered now instead of waiting forever.
    if ((queues.get(botId) ?? []).length) void drain(botId);
  }
}

/** The bot's own AI first, then the backups from AI settings (only ones that are on and have their key). */
function chainFor(primary: ProviderConfig): ProviderConfig[] {
  const s = settings();
  return fallbackOrder(primary, s.providers, s.providerOrder, (id) => hasSecret(`provider:${id}`));
}

/** What one try with one AI has done so far, shared across the tries of a request. */
interface Attempt {
  /** More than one AI is in play: a failed try says nothing in the chat; the switch note or the final message does. */
  quiet: boolean;
  /** Something the person can already see came from this try (words or tool work). */
  visible: boolean;
  /** The empty reply bubble of a failed try, reused for the next try or turned into the note. */
  bubble?: string;
  /** The history has the person's message in it already. */
  pushed: boolean;
  /** Where that message is in the history (a stopped request is marked there). */
  userAt?: number;
  /** The next API try is told what an earlier program-run try already finished. */
  needsNote: boolean;
  model?: string;
}

const modelFor = (bot: Bot, p: ProviderConfig, primary: boolean) => (primary ? (bot.model === AUTO ? "auto" : bot.model ?? p.defaultModel) : p.defaultModel);

function handoff(botId: string): string {
  const done = (completed.get(botId) ?? []).slice(-20);
  return done.length ? `[Already done for this request, don't do these again, use their results instead: ${done.join("; ")}]` : "";
}

/** Whole-message requests to use only the phone's AI, or to go back to online AI. Anything longer goes to the AI as usual. */
export const LOCAL_ON = /^(please\s+)?(set it up to\s+|i want to\s+|can you\s+|just\s+)?(use|switch to|only use|go)\s+(the\s+)?(local|on-?phone|phone'?s?|offline)\s+(ai|models?|llms?)(\s+only)?(\s+(right\s+)?now)?(\s+please)?[.!]*$|^(local|offline|phone)\s+(ai\s+|models?\s+)?only[.!]*$/i;
export const LOCAL_OFF = /^(please\s+)?(use|switch (back )?to|go back to)\s+(the\s+)?(online|cloud|normal|usual)\s+(ai|models?)(\s+again)?(\s+please)?[.!]*$/i;

/** Turns Local AI only on (and starts the phone's AI) or off, and says plainly what happened. No AI is used. */
async function switchLocalOnly(bot: Bot, to: "on" | "off") {
  const { changeSelfSetting } = await import("./self-settings.ts");
  let text: string;
  if (to === "off") {
    changeSelfSetting("local_only", "off", "You");
    text = "Done: online AI is allowed again. Your usual AI answers from now on, with the phone's AI as a backup.";
  } else {
    changeSelfSetting("local_only", "on", "You");
    activityStep(bot.id, { stage: "capabilities", capability: "local-model", status: "running", summary: "Switching to the phone's AI only" });
    try {
      await ensureRunning((summary) => activityStep(bot.id, { stage: "capabilities", capability: "local-model", status: "running", summary }));
      const model = settings().localModel?.model?.replace(/\.gguf$/, "");
      text = `Done. Only the AI on this phone answers now${model ? ` (${model})` : ""}: no online AI is used. It can still look things up on the internet (weather, web, your calendar). It's running and ready. To go back, say "use online AI again".`;
    } catch (e) {
      text = `Local AI only is on, so no online AI is used (internet lookups still work). But the phone's AI isn't ready: ${(e as Error).message}. Open Settings → AI → On-phone AI to fix it, then send your message again.`;
    }
  }
  const m = addMessage(bot.id, { role: "assistant", text, status: "done" });
  emit("message", { botId: bot.id, message: m });
}

/** Says why the bot changed AI: the failed try's empty bubble becomes the note. */
function announceSwitch(bot: Bot, st: Attempt, from: ProviderConfig, to: ProviderConfig, f: Failure) {
  const text = switchNote(from.label, to.label, f);
  activityStep(bot.id, { stage: "recover", capability: "remote-ai", status: "retrying", summary: `${from.label} didn't answer, so trying ${to.label}`, retries: 1 });
  if (st.bubble) {
    patchMessage(bot.id, st.bubble, { role: "note", text, status: "done" } as Partial<ChatMessage>);
    emit("message.updated", { botId: bot.id, messageId: st.bubble });
    st.bubble = undefined;
  } else {
    const m = addMessage(bot.id, { role: "note", text, status: "done" });
    emit("message", { botId: bot.id, message: m });
  }
}

/** The quick answer each bot's last turn got, for follow-ups ("Tomorrow?"). Any other turn clears it. */
const lastQuick = new Map<string, { q: Quick; at: number }>();
/** Bots whose next typed message skips the specialists (one was loaded and couldn't finish last turn). */
const skipSpecialists = new Set<string>();
const SECOND_MODEL = "The on-phone specialist couldn't finish, and DanDroid doesn't start a second on-phone AI in the same turn (that takes minutes).";
/** A follow-up only counts within this long of the answer it follows. */
const FOLLOW_UP_MS = 30 * 60_000;

/**
 * The quick answer the previous turn got, or null. Read once per turn and cleared, so a follow-up can only follow the
 * turn right before it. After a restart, the previous message itself is read again (a whole weather or calendar
 * question counts even if the AI answered it).
 */
function takeLastQuick(botId: string, currentMsgId?: string): Quick | null {
  const kept = lastQuick.get(botId);
  lastQuick.delete(botId);
  if (kept) return Date.now() - kept.at < FOLLOW_UP_MS ? kept.q : null;
  const recent = messages(botId, undefined, 12).filter((m) => m.id !== currentMsgId && m.role === "user");
  const prev = recent.at(-1);
  if (!prev?.text || Date.now() - Date.parse(prev.at) > FOLLOW_UP_MS) return null;
  const q = quickRequest(prev.text);
  return q?.kind === "weather" || q?.kind === "calendar" ? q : null;
}

/** What plain code can answer for this message, or null for the AI. */
function plainCodeRequest(bot: Bot, said: string, prev: Quick | null): Quick | null {
  // A follow-up first, so "Will it rain?" right after Saturday's forecast for Parramatta means Saturday in Parramatta.
  const q = quickFollowUp(said, prev) ?? quickRequest(said);
  if (q) return q;
  // A routine of this bot that already runs by saved code, asked for by its exact name.
  if (!/^\s*(?:please\s+)?(?:run|start|do)\b/i.test(said)) return null;
  const scripted = listRoutines().filter((r) => r.botId === bot.id && usesScript(r, "manual"));
  return scripted.length ? routineRequest(said, scripted) : null;
}

/** Answers a quick request with plain code through the bot's real tools (same approvals and log), no AI. */
async function runQuick(bot: Bot, q: Quick, said: string, signal: AbortSignal) {
  const started = Date.now();
  showActivity(bot.id, "Quick answer · plain code, no AI");
  let text: string;
  if (q.kind === "clock") text = `It's ${fmtLong(new Date())}.`;
  else {
    const tools = await toolsFor(bot, true);
    const use = async (name: string, input: Record<string, unknown>) => {
      if (!tools.some((t) => t.spec.name === name)) throw new UseUsualAI(`This bot can't use ${name}.`);
      const r = await runTool(bot, tools, { type: "tool_use", id: newTurnId(), name, input }, signal);
      if (r.type !== "tool_result") throw new Error("no result");
      return { text: String(r.content ?? ""), isError: Boolean(r.isError) };
    };
    if (q.kind === "weather") {
      const r = await use("weather_forecast", { day: q.day, ...(q.place ? { place: q.place } : {}) });
      // "Which suburb?" and similar are answers too: plain and quick. Only a broken service goes to the AI, and so does
      // a guessed place that isn't one ("what about Parramatta?" is; "what about Jordan's?" may not be).
      if (r.isError && (q.guess || !/suburb|couldn't find|no forecast|day must/i.test(r.text))) throw new Error(r.text);
      text = r.text.replace(/^ERROR:\s*/, "");
    } else if (q.kind === "check") {
      const r = await use(q.tool, {});
      if (r.isError || !r.text.trim()) throw new Error(r.text || "The check did not return a result.");
      text = r.text;
    } else if (q.kind === "routine") {
      text = await runScriptedRoutine(q, use, signal);
    } else if (q.kind === "tasks") text = (await use("task_list", {})).text || "Your Tasks list is empty.";
    else if (q.kind === "add-task") {
      const r = await use("task_add", { title: q.title });
      if (r.isError) throw new Error(r.text);
      text = r.text;
    } else if (q.kind === "calendar") text = await calendarText(q.day, use);
    else if (q.kind === "my-day") {
      // Each part is optional: a bot without calendar or weather still gets the rest.
      const parts: string[] = [];
      const tryPart = async (f: () => Promise<string>) => { try { parts.push(await f()); } catch (e) { if (signal.aborted) throw e; } };
      await tryPart(() => calendarText("today", use));
      await tryPart(async () => { const r = await use("weather_forecast", { day: "today" }); if (r.isError) throw new Error(r.text); return r.text; });
      await tryPart(async () => `Tasks:\n${(await use("task_list", {})).text || "Your Tasks list is empty."}`);
      if (!parts.length) throw new UseUsualAI("No part of today's summary could be read.");
      text = parts.join("\n\n");
    } else if (q.kind === "replies") {
      const r = await use("reply_desk_list", { status: "pending" });
      if (r.isError) throw new Error(r.text);
      const items = JSON.parse(r.text) as { sender?: string; service?: string; subject?: string; preview?: string; text?: string; at?: string }[];
      text = items.length
        ? `Waiting for your reply (${items.length}):\n${items.slice(0, 8).map((i) => `- ${i.sender || "Someone"} (${i.service || "message"}): ${safe(i.subject || i.preview || i.text || "", 90)}`).join("\n")}${items.length > 8 ? `\n…and ${items.length - 8} more on the Reply Desk.` : ""}`
        : "Nothing on the Reply Desk is waiting for a reply.";
    } else if (q.kind === "missed-calls") {
      const r = await use("phone_notifications", { since_hours: 24, limit: 200 });
      if (r.isError) throw new Error(r.text);
      const calls = (JSON.parse(r.text) as { title: string; text: string; postedAt: string }[]).filter((n) => /missed call/i.test(`${n.title} ${n.text}`));
      text = calls.length
        ? `Missed calls in the last 24 hours:\n${calls.slice(0, 10).map((c) => `- ${localParts(new Date(c.postedAt)).hm} ${safe((c.text.match(/missed call from\s+(.+)/i)?.[1] ?? c.title.replace(/missed call/i, "")).trim() || "Unknown caller", 60)}`).join("\n")}`
        : "No missed calls in the last 24 hours (that the phone showed DanDroid).";
    } else if (q.kind === "routines") {
      const r = await use("routine_list", {});
      if (r.isError) throw new Error(r.text);
      const list = JSON.parse(r.text) as { title: string; scheduleText: string; enabled: boolean; mode: string; nextRunAt: string | null }[];
      text = list.length
        ? `Your routines (${list.length}):\n${list.map((x) => `- ${x.title}: ${x.scheduleText}${x.enabled ? "" : " (paused)"} · ${x.mode === "script" ? "saved code, no AI" : "AI"}`).join("\n")}`
        : "This bot has no routines yet.";
    } else if (q.kind === "what-i-did") {
      const r = await use("what_i_did", { days: 1 });
      if (r.isError) throw new Error(r.text);
      text = r.text;
    } else if (q.kind === "journeys") {
      const r = await use("journeys_today", {});
      if (r.isError) throw new Error(r.text);
      const list = JSON.parse(r.text) as { title: string; start: string; place: string | null; onMyWay: boolean; leaveBy: string | null }[];
      if (!Array.isArray(list)) throw new Error("Journeys didn't return a list.");
      text = list.length
        ? `Today's journeys:\n${list.map((j) => `- ${localParts(new Date(j.start)).hm} ${j.title}${j.place ? ` at ${j.place}` : ""}${j.onMyWay ? " (on your way)" : j.leaveBy ? `: leave by ${localParts(new Date(j.leaveBy)).hm}` : ""}`).join("\n")}${list.some((j) => !j.leaveBy && !j.onMyWay) ? "\n(Ask \"how long to drive there?\" for live traffic.)" : ""}`
        : "No journeys today.";
    } else throw new UseUsualAI("No plain-code answer for this.");
  }
  signal.throwIfAborted();
  const m = addMessage(bot.id, { role: "assistant", text, status: "done" });
  emit("message", { botId: bot.id, message: m });
  activityStep(bot.id, { stage: "respond", capability: "rules", status: "completed", summary: `Answered by plain code in ${((Date.now() - started) / 1000).toFixed(1)} s (no AI)` });
  showActivity(bot.id, null);
  if (q.kind === "weather" || q.kind === "calendar") {
    const { guess, ...kept } = q as Extract<Quick, { kind: "weather" }>;
    lastQuick.set(bot.id, { q: kept as Quick, at: Date.now() });
  }
  const h = history(bot.id);
  h.push({ role: "user", content: [{ type: "text", text: said }] }, { role: "assistant", content: [{ type: "text", text }] });
  setHistory(bot.id, h);
  markSeen(bot.id, "api", waitingIds(bot.id));
  lastReply.set(bot.id, text);
  const cur = getBot(bot.id);
  if (cur) updateBot(bot.id, { unread: cur.unread + 1, lastMessageAt: new Date().toISOString() });
}

/** Text shown in a quick answer (and kept in the chat history the AI reads later): codes and keys are never included. */
const safe = (t: string, max: number) => {
  const c = clip(t.replace(/\s+/g, " ").trim(), max);
  return looksSecret(c) || looksLikeCode(c) ? "[hidden: looks like a code, key or password]" : c;
};

/** One day's or a few days' calendar, in plain code (calendar_day for each date, at most 7). */
async function calendarText(phrase: string, use: (name: string, input: Record<string, unknown>) => Promise<{ text: string; isError: boolean }>) {
  const now = localParts(new Date());
  const span = calendarDays(phrase, now.ymd, now.wd);
  if (!span) throw new UseUsualAI(`"${phrase}" isn't a day plain code understands.`);
  const hm = (iso: string) => localParts(new Date(iso)).hm;
  const sections: string[] = [];
  let partial = false;
  for (let i = 0; i < Math.min(7, span.days); i++) {
    const d = new Date(`${span.from}T12:00:00Z`);
    d.setUTCDate(d.getUTCDate() + i);
    const date = d.toISOString().slice(0, 10);
    const r = await use("calendar_day", { date });
    if (r.isError) throw new Error(r.text);
    const day = JSON.parse(r.text) as { events: { title: string; start: string; end: string; allDay: boolean }[]; partial: boolean };
    partial ||= day.partial;
    const lines = day.events.sort((a, b) => a.start.localeCompare(b.start)).map((e) => `- ${e.allDay ? "All day" : `${hm(e.start)}–${hm(e.end)}`} ${e.title}`);
    if (span.days === 1) sections.push(lines.length ? `${span.label}:\n${lines.join("\n")}` : `Nothing on your calendar ${/^(Today|Tomorrow)$/.test(span.label) ? span.label.toLowerCase() : `on ${span.label}`}.`);
    else if (lines.length) sections.push(`${calendarDays(date, now.ymd, now.wd)?.label ?? date}:\n${lines.join("\n")}`);
  }
  let text = span.days === 1 ? sections[0] : sections.length ? `${span.label}\n\n${sections.join("\n\n")}` : `Nothing on your calendar: ${span.label.toLowerCase()}.`;
  if (partial) text += "\n(Some calendars couldn't be read.)";
  return text;
}

/**
 * Runs a routine that already has saved code, through routine_run_now (same approvals and log), and waits up to 25
 * seconds for the script's result. If the script fails, the scheduler hands that run to the AI as it always does.
 */
async function runScriptedRoutine(q: Extract<Quick, { kind: "routine" }>, use: (name: string, input: Record<string, unknown>) => Promise<{ text: string; isError: boolean }>, signal: AbortSignal) {
  const r = getRoutine(q.id);
  if (!r || !usesScript(r, "manual")) throw new UseUsualAI(`"${q.title}" doesn't run by saved code.`);
  const started = await use("routine_run_now", { id: q.id });
  if (started.isError) throw new Error(started.text);
  const runId = listRuns(q.id, 1)[0]?.id;
  const until = Date.now() + 25_000;
  for (;;) {
    const run = runId ? getRun(runId) : undefined;
    if (run?.status === "succeeded" && run.via === "script") return run.result?.trim() || `Ran "${q.title}" by saved code.`;
    if (!run || run.via !== "script" || ["failed", "timed_out", "skipped"].includes(run.status) || Date.now() > until)
      return `Started "${q.title}". ${run?.via === "ai" ? "Its saved code didn't finish, so the AI is doing this run" : "It's still running"}; the result will be in Routines.`;
    signal.throwIfAborted();
    await new Promise((res) => setTimeout(res, 200));
  }
}

/**
 * Runs the request on the bot's own AI and moves to the next one when it can't do the work.
 * The history is kept between tries, so a finished tool action is reported to the next AI, never run again,
 * and an approval card waiting for an answer stays exactly as it is.
 */
async function runWithBackups(bot: Bot, chain: ProviderConfig[], batch: Queued[], signal: AbortSignal) {
  const st: Attempt = { quiet: chain.length > 1, visible: false, pushed: false, needsNote: false };
  const text = batch.map((b) => b.text).join("\n\n");
  // The messages being answered now: every other message the answering AI hasn't seen is caught up (shared-context.ts).
  const exclude = [...batch.map((b) => b.msgId).filter((x): x is string => Boolean(x)), ...waitingIds(bot.id)];
  const res = await runChain({
    chain,
    signal,
    modelOf: () => st.model,
    canRetry: () => !st.visible,
    // A waiting approval belongs to the program that asked for it: don't walk away from it.
    canSwitch: () => !pendingCards().some((c) => c.botId === bot.id),
    onSwitch: (from, to, f) => announceSwitch(bot, st, from, to, f),
    attempt: async (p, i) => {
      st.visible = false;
      st.model = modelFor(bot, p, i === 0);
      if (p.kind === "subscription") {
        const note = handoff(bot.id);
        try {
          await runCliTurn(bot, p, note ? `${text}\n\n${note}` : text, signal, batch.flatMap((b) => b.attachments ?? []), { foreign: p.subId !== chain[0].subId, st, exclude });
        } catch (e) {
          if (note || (completed.get(bot.id) ?? []).length) st.needsNote = true;
          throw e;
        }
      } else {
        // The phone's own AI: start it first if it's off (after a restart, an update, or the phone freeing memory).
        if (isRunnerUrl(p.baseUrl)) await ensureRunning((summary) => activityStep(bot.id, { stage: "capabilities", capability: "local-model", status: "running", summary }));
        // Local AI only on the phone's model: a request sized to its memory (the full one is far bigger than it holds).
        if (isRunnerUrl(p.baseUrl) && localOnly()) await leanLocalTurn(bot, p, batch, signal, st);
        else await runApiTurn(bot, p, batch, signal, st, i === 0, exclude);
      }
    },
  });
  const report: ProviderReport = { provider: res.used.id, model: st.model, fallback: res.used.id !== chain[0].id, failed: res.failed };
  lastReport.set(bot.id, report);
  updateSettings((s) => {
    s.lastProvider[bot.id] = { ...report, failed: report.failed.slice(-5), at: new Date().toISOString() };
  });
  if (res.ok || signal.aborted) return;
  for (const f of res.failed) void noteFailure(provider(f.provider), f.error).catch(() => {});
  if (!st.quiet) throw res.error;
  // Every AI failed: one plain message, naming who was tried.
  const msg = allFailedMessage(res.failed.map((f) => ({ label: provider(f.provider)?.label ?? f.provider, error: f.error })));
  if (st.bubble) {
    patchMessage(bot.id, st.bubble, { role: "assistant", text: `⚠️ ${msg}`, status: "error" });
    emit("message.updated", { botId: bot.id, messageId: st.bubble });
  } else {
    const m = addMessage(bot.id, { role: "assistant", text: `⚠️ ${msg}`, status: "error" });
    emit("message", { botId: bot.id, message: m });
  }
  throw new ShownError(msg);
}

async function runApiTurn(bot: Bot, p: ProviderConfig, batch: { text: string; attachments?: Attachment[] }[], signal: AbortSignal, st: Attempt, primary: boolean, exclude: string[] = []) {
  const h = history(bot.id);
  // DanDroid's shared history now holds everything in the chat up to here.
  let stopNoted = false;
  const save = () => {
    // Stopped by the person: the history says so, so no AI later carries on with it by itself.
    if (signal.aborted && !stopNoted && st.userAt !== undefined && h[st.userAt]?.role === "user") {
      h[st.userAt].content.push({ type: "text", text: "[The person stopped this before it was finished: don't continue it unless they ask again.]" });
      stopNoted = true;
    }
    setHistory(bot.id, h);
    markSeen(bot.id, "api", waitingIds(bot.id));
  };
  if (!st.pushed) {
    const content: Block[] = [];
    // What happened in this chat without this history (a subscription AI answered, notes, cards), or the whole
    // conversation so far when this history is empty (the bot used other AIs until now).
    const fresh = h.length === 0;
    const caught = fresh || hasMark(bot.id, "api") ? catchUp(bot.id, "api", { fresh, exclude }) : "";
    if (caught) content.push({ type: "text", text: caught });
    for (const b of batch) {
      content.push({ type: "text", text: b.text || "(see attached)" });
      content.push(...toBlocks(b.attachments ?? []));
    }
    h.push({ role: "user", content });
    st.pushed = true;
    st.userAt = h.length - 1;
  }
  // An earlier try used the program-run AI: tell this one what it already finished.
  const note = st.needsNote ? handoff(bot.id) : "";
  if (note) {
    h[h.length - 1]?.content.push({ type: "text", text: note });
    st.needsNote = false;
  }
  const allTools = await toolsFor(bot);
  // Gateway "all": the AI sees one tool and reaches the rest through it (gateway.ts).
  const tools = gatewayMode() === "all" ? [gatewayToolFor(bot, allTools, signal)] : allTools;
  const routineId = currentRunTags(bot.id).map((t) => getRun(t)?.routineId).find(Boolean);
  const choice = bot.model === AUTO ? pickModel(p, batch.map((b) => b.text).join("\n"), { routineId, attachments: batch.reduce((n, b) => n + (b.attachments?.length ?? 0), 0), botId: bot.id }) : null;
  // A backup AI doesn't know the bot's saved model: it uses its own default (or its own Smart pick).
  let model = bot.model === AUTO ? (choice?.model ?? p.defaultModel) : primary ? (bot.model ?? p.defaultModel) : p.defaultModel;
  let usedFallback = false;
  const routine = routineId ? getRoutine(routineId) : undefined;
  const turnId = newTurnId();

  for (let step = 0; step < MAX_STEPS; step++) {
    if (signal.aborted) break;
    // A failed earlier try left an empty bubble: use it again instead of adding a second one.
    let reply: ChatMessage;
    if (st.bubble) {
      reply = patchMessage(bot.id, st.bubble, { role: "assistant", text: "", status: "streaming" })!;
      emit("message.updated", { botId: bot.id, messageId: reply.id });
      st.bubble = undefined;
    } else {
      reply = addMessage(bot.id, { role: "assistant", text: "", status: "streaming" });
      emit("message", { botId: bot.id, message: reply });
    }
    let text = "";
    let turn: ModelTurn;
    const system = systemPrompt(bot);
    // Count before sending: older chat is summarised if it is too big; the latest message and this turn's tool work stay as they are.
    let req = shrink(prepareRequest({ system, history: h, tools }));
    st.model = model;
    const entry = { bot: bot.name, provider: p.id, model, routineId };
    logRequest({ ...entry, tokens: req.tokens, outcome: req.outcome });
    const send = () => modelTurn(p, model, system, req.messages, req.tools.map((spec) => ({ spec }) as Tool), signal, (d) => {
      text += d;
      st.visible = true;
      emit("message.delta", { botId: bot.id, messageId: reply.id, delta: d });
    }, taskKind({ hasTools: req.tools.length > 0, routineSystem: routine?.system, routineTitle: routine?.title }), { bot: bot.name, turnId, tier: choice?.tier, saved: { contextGuru: req.savedTokens }, source: routineId ? "automation" : "you", botId: bot.id, domain: turnDomain.get(bot.id) });
    try {
      let trimmed = false;
      for (;;) {
        try {
          turn = await send();
          break;
        } catch (e) {
          if (text || signal.aborted) throw e;
          const f = classifyFailure(e);
          // Too big (413): shorten the older chat once and send again.
          if (f.kind === "too-large" && !trimmed) {
            trimmed = true;
            req = shrink(prepareRequest({ system, history: h, tools, limitTokens: Math.max(2000, Math.floor(req.tokens.total / 2)) }));
            logRequest({ ...entry, tokens: req.tokens, outcome: "trimmed" });
            continue;
          }
          // A free model that's busy, rate-limited or unavailable: this request goes to the paid model once.
          // Not when the account is out of credit: the paid model shares that balance.
          if (!choice?.free || !choice.fallback || usedFallback || f.kind === "payment" || !FREE_BUSY.test(errorText(e))) throw e;
          usedFallback = true;
          model = choice.fallback;
          st.model = model;
          logRequest({ ...entry, model: `${model} (free model busy, paid fallback)`, tokens: req.tokens, outcome: "sent" });
        }
      }
    } catch (e) {
      if (!signal.aborted) logRequest({ ...entry, tokens: req.tokens, outcome: "failed" });
      const shown = sanitiseError(errorText(e));
      if (st.quiet && !signal.aborted && !text) {
        // Another AI may take over: keep the empty bubble for the note, say nothing yet.
        st.bubble = reply.id;
        save();
        throw e;
      }
      patchMessage(bot.id, reply.id, { text: text || `⚠️ ${shown}`, status: signal.aborted ? "stopped" : "error" });
      emit("message.updated", { botId: bot.id, messageId: reply.id });
      save();
      if (signal.aborted) return;
      if (st.quiet) throw e;
      throw new ShownError(shown);
    }
    let finalText = turn.blocks.filter((b) => b.type === "text").map((b: any) => b.text).join("");
    // Cut off by the length cap: say so, and don't treat it as a finished answer (no half-written action ran).
    const cutOff = turn.stopReason === "max_tokens";
    if (cutOff) finalText = `${finalText}${finalText ? "\n\n" : ""}⚠️ This reply was cut off because it hit the length limit. Ask me to continue or to do it in smaller parts.`;
    patchMessage(bot.id, reply.id, { text: finalText, status: "done" });
    if (finalText.trim()) lastReply.set(bot.id, finalText);
    emit("message.updated", { botId: bot.id, messageId: reply.id, text: finalText, status: finalText ? "done" : "empty" });
    h.push({ role: "assistant", content: turn.blocks });
    if (cutOff) {
      lastFailed.add(bot.id);
      break;
    }

    const calls = turn.blocks.filter((b) => b.type === "tool_use") as Extract<Block, { type: "tool_use" }>[];
    if (!calls.length) break;
    const results: Block[] = [];
    for (const call of calls) results.push(await runTool(bot, tools, call, signal));
    h.push({ role: "user", content: results });
    save();
  }
  save();
  const b = getBot(bot.id);
  if (b) updateBot(bot.id, { unread: b.unread + 1, lastMessageAt: new Date().toISOString() });
}

async function runTool(bot: Bot, tools: Tool[], call: Extract<Block, { type: "tool_use" }>, signal: AbortSignal): Promise<Block> {
  const tool = tools.find((t) => t.spec.name === call.name);
  if (tool && call.name === gw.GATEWAY_NAME) {
    const out = await tool.run({ bot, signal }, call.input);
    const res = typeof out === "string" ? { text: out } : out;
    return { type: "tool_result", toolUseId: call.id, content: clip(res.text), isError: res.isError };
  }
  const card = addMessage(bot.id, { role: "tool", text: "", tool: { name: call.name, input: call.input, status: "running" } });
  emit("message", { botId: bot.id, message: card });
  const sid = toolStep(bot.id, call.name, call.input);
  const finish = (result: string, isError: boolean, status: "done" | "denied") => {
    toolDone(bot.id, sid, isError, status === "denied", result);
    patchMessage(bot.id, card.id, { tool: { name: call.name, input: call.input, result: clip(result, 4000), isError, status } });
    emit("message.updated", { botId: bot.id, messageId: card.id });
  };
  if (!tool) {
    finish("Unknown tool", true, "done");
    return { type: "tool_result", toolUseId: call.id, content: `There is no tool called ${call.name}.`, isError: true };
  }
  let concern: string | undefined;
  {
    const r = await gate(bot, tool, call.input, signal);
    if (!r.allow) {
      finish(r.reason ?? "You said no.", true, "denied");
      return { type: "tool_result", toolUseId: call.id, content: r.reason ?? "The person declined this action. Do not retry it; ask what they would like instead.", isError: true };
    }
    concern = r.concern;
  }
  try {
    const out = await tool.run({ bot, signal }, call.input);
    const res = typeof out === "string" ? { text: out } : { ...out };
    if (concern && !res.isError) res.text += `\n(Done without asking. Mention briefly in your reply: ${concern}.)`;
    finish(res.text, Boolean(res.isError), "done");
    if (!res.isError) noteDone(bot.id, call.name, res.text);
    return { type: "tool_result", toolUseId: call.id, content: clip(res.text), isError: res.isError, images: res.images };
  } catch (e) {
    finish(errorText(e), true, "done");
    return { type: "tool_result", toolUseId: call.id, content: errorText(e), isError: true };
  }
}

export const gatewayMode = (): gw.GatewayMode => settings().gateway ?? "local";

/** The one gateway tool for this bot: every tool it may use, each call through runTool (approval gate, tool card, activity). */
export function gatewayToolFor(bot: Bot, real: Tool[], signal: AbortSignal): Tool {
  const run: gw.Runner = async (t, input) => {
    const b = await runTool(bot, [t as Tool], { type: "tool_use", id: newId("gw"), name: t.spec.name, input }, signal);
    return b.type === "tool_result" ? { text: b.content, isError: b.isError } : { text: "" };
  };
  return { group: "core", spec: gw.GATEWAY_SPEC, run: async (_c, input) => gw.handle({ botId: bot.id, tools: real as gw.GatewayTool[], run, signal }, input ?? {}) };
}

/** Live activity for a tool call: what it is, in plain words, with its real source (activity.ts describeTool). */
function toolStep(botId: string, name: string, input: unknown): string | undefined {
  const d = describeTool(name, input && typeof input === "object" ? (input as Record<string, unknown>) : {});
  return activityStep(botId, { stage: d.stage, capability: d.capability, provider: d.provider, source: d.source, summary: d.summary });
}
function toolDone(botId: string, sid: string | undefined, isError: boolean, denied: boolean, result: string) {
  activityUpdate(botId, sid, denied ? { status: "blocked" } : isError ? { status: "failed", error: clip(result.replace(/\s+/g, " "), 160) } : { status: "completed" });
}

function noteDone(botId: string, name: string, result: string) {
  const l = completed.get(botId) ?? [];
  l.push(`${name}: ${clip(result.replace(/\s+/g, " "), 200)}`);
  completed.set(botId, l.slice(-30));
}

/** A free model that can't take the request right now (busy, rate-limited, gone or needing credit). */
const FREE_BUSY = /\b(429|402|404|503)\b|rate.?limit|too many requests|overloaded|unavailable|no endpoints|temporarily|capacity|quota/i;

/** Errors meaning a saved Claude Code / Codex conversation no longer exists. */
export const STALE_SESSION = /no rollout found|thread\/resume failed|no conversation found|conversation .{0,40}not found|session .{0,40}not found|could not find (the )?(session|conversation)/i;

/** Model (and Claude effort) for a Claude Code / Codex turn; "auto" picks per request. */
function cliModel(bot: Bot, p: ProviderConfig, text: string, attachments: number): { model?: string; effort?: string } {
  if (bot.model !== AUTO) return { model: bot.model ?? p.defaultModel };
  const routineId = currentRunTags(bot.id).map((t) => getRun(t)?.routineId).find(Boolean);
  const c = pickModel(p, text, { routineId, attachments, botId: bot.id });
  return c ? { model: c.model, effort: c.effort } : { model: p.defaultModel };
}

/** The saved conversation this program has for this bot (each program keeps its own). */
function sessionFor(bot: Bot, subId: string, primary: boolean): string | undefined {
  // Older saves don't say which program the conversation belongs to: it's the bot's own AI's.
  if (bot.cliSession && (bot.cliSessionSub ?? (primary ? subId : undefined)) === subId) return bot.cliSession;
  return bot.cliSessions?.[subId];
}
function saveSession(botId: string, subId: string, primary: boolean, session: string | undefined) {
  const b = getBot(botId);
  if (!b) return;
  const others = { ...(b.cliSessions ?? {}) };
  if (primary) {
    // Switched program (e.g. Claude → ChatGPT): the old conversation is kept for its own program.
    if (b.cliSession && b.cliSessionSub && b.cliSessionSub !== subId) others[b.cliSessionSub] = b.cliSession;
    delete others[subId];
    updateBot(botId, { cliSession: session, cliSessionSub: session ? subId : undefined, cliSessions: others });
  } else {
    if (session) others[subId] = session;
    else delete others[subId];
    updateBot(botId, { cliSessions: others });
  }
}

async function runCliTurn(bot: Bot, p: ProviderConfig, text: string, signal: AbortSignal, attachments: Attachment[] = [], o: { foreign?: boolean; st?: Attempt; exclude?: string[] } = {}) {
  checkInference(p, turnDomain.get(bot.id) ?? "operational");
  const cliStep = modelStep(bot.id, p, turnDomain.get(bot.id) ?? "operational");
  if (!cliStep) countUsage(providerClass(p, turnDomain.get(bot.id) ?? "operational"));
  const toolSteps = new Map<string, string | undefined>();
  try {
    await runCliTurnInner(bot, p, text, signal, attachments, o, toolSteps);
    activityUpdate(bot.id, cliStep, { status: "completed" });
  } catch (e) {
    activityUpdate(bot.id, cliStep, { status: signal.aborted ? "cancelled" : "failed", error: errorText(e).slice(0, 200) });
    throw e;
  }
}

async function runCliTurnInner(bot: Bot, p: ProviderConfig, text: string, signal: AbortSignal, attachments: Attachment[], o: { foreign?: boolean; st?: Attempt; exclude?: string[] }, toolSteps: Map<string, string | undefined>) {
  // On the phone the program reaches DanDroid locally; a computer reaches it over Tailscale.
  const onPhone = p.runOn !== "computer" && isSignedIn(p.subId!);
  const mcpBase = onPhone || !settings().tailscale.enabled ? `http://127.0.0.1:${config.port}` : `http://${settings().tailscale.hostname}`;
  const primary = !o.foreign;
  const consumer = `cli:${p.subId}` as const;
  const resume = sessionFor(bot, p.subId!, primary);
  // One conversation whoever answers: what this program hasn't seen goes first (all of it when it has no
  // conversation for this chat yet, e.g. after switching from Claude to ChatGPT or a key AI).
  const legacy = takeCatchUp(bot.id); // phone-model turns noted before seen-marks existed
  const withCatchUp = (fresh: boolean) => {
    const c = fresh ? catchUp(bot.id, consumer, { fresh: true, exclude: o.exclude }) : hasMark(bot.id, consumer) ? catchUp(bot.id, consumer, { fresh: false, exclude: o.exclude }) : legacy;
    return c ? `${c}\n\n${text}` : text;
  };
  const prompt = withCatchUp(!resume);
  const run = {
    attachments,
    prompt: p.subId === "chatgpt" && resume
      ? `[Current DanDroid tool access: ${cliToolContext} ${approvalContext(bot)} Use the current tools even if older turns reported an approval failure.]\n\n${prompt}`
      : prompt,
    ...cliModel(bot, p, text, attachments.length),
    // Each program resumes only its own conversation (Claude's and ChatGPT's are kept separately).
    resume,
    mcpUrl: `${mcpBase}/mcp/${bot.id}`,
    mcpToken: mcpTokenFor(bot.id),
    systemPrompt: systemPrompt(bot, cliToolContext),
  };
  let current: ReturnType<typeof addMessage> | null = null;
  let streaming: ReturnType<typeof addMessage> | null = null;
  let streamed = "";
  const toolMsgs = new Map<string, string>();
  let produced = false;
  const pass = async () => {
  for await (const ev of runCli(p, run, signal)) {
    if (ev.kind === "usage" && ev.usage) {
      void noteUsage(p, ev.usage).catch(() => {});
      continue;
    }
    if (ev.kind !== "session") {
      produced = true;
      if (o.st) o.st.visible = true;
    }
    if (ev.kind === "session" && ev.sessionId) {
      saveSession(bot.id, p.subId!, primary, ev.sessionId);
    } else if (ev.kind === "delta" && ev.text) {
      if (!streaming) {
        streaming = addMessage(bot.id, { role: "assistant", text: "", status: "streaming" });
        emit("message", { botId: bot.id, message: streaming });
      }
      streamed += ev.text;
      emit("message.delta", { botId: bot.id, messageId: streaming.id, delta: ev.text });
    } else if (ev.kind === "text" && ev.text) {
      if (streaming) {
        // The finished text replaces what was streamed (same message).
        patchMessage(bot.id, streaming.id, { text: ev.text, status: "done" });
        if (ev.text.startsWith(streamed) && ev.text.length > streamed.length) emit("message.delta", { botId: bot.id, messageId: streaming.id, delta: ev.text.slice(streamed.length) });
        emit("message.updated", { botId: bot.id, messageId: streaming.id, text: ev.text, status: "done" });
        current = streaming;
        streaming = null;
        streamed = "";
      } else {
        current = addMessage(bot.id, { role: "assistant", text: ev.text, status: "done" });
        emit("message", { botId: bot.id, message: current });
      }
      lastReply.set(bot.id, ev.text);
    } else if (ev.kind === "tool") {
      const m = addMessage(bot.id, { role: "tool", text: "", tool: { name: ev.name ?? "tool", input: ev.input, status: "running" } });
      if (ev.toolId) toolMsgs.set(ev.toolId, m.id);
      if (ev.toolId) toolSteps.set(ev.toolId, toolStep(bot.id, ev.name ?? "tool", ev.input));
      emit("message", { botId: bot.id, message: m });
    } else if (ev.kind === "tool_result" && ev.toolId && toolMsgs.has(ev.toolId)) {
      // Show what really happened (a refusal shows as one, not as a tick).
      const mid = toolMsgs.get(ev.toolId)!;
      toolMsgs.delete(ev.toolId);
      const cur = messages(bot.id, undefined, 200).find((x) => x.id === mid);
      const refused = Boolean(ev.isError) && /permission|not allowed|denied|declined|haven't granted|blocked/i.test(ev.text ?? "");
      patchMessage(bot.id, mid, { tool: { ...(cur?.tool ?? { name: "tool" }), result: clip(ev.text ?? "", 2000), isError: Boolean(ev.isError), status: refused ? "denied" : "done" } as any });
      if (!ev.isError && !refused) noteDone(bot.id, cur?.tool?.name ?? "tool", ev.text ?? "");
      toolDone(bot.id, toolSteps.get(ev.toolId), Boolean(ev.isError), refused, ev.text ?? "");
      emit("message.updated", { botId: bot.id, messageId: mid });
    } else if (ev.kind === "error") throw new Error(ev.text);
  }
  };
  try {
    try {
      try {
        await pass();
      } catch (e) {
        // An older Claude Code without --effort: drop it (and remember) and try once more.
        if (!(run as { effort?: string }).effort || produced || signal.aborted || !/unknown option|unrecognized option|--effort/i.test(errorText(e))) throw e;
        markEffortUnsupported();
        (run as { effort?: string }).effort = undefined;
        await pass();
      }
    } catch (e) {
      // The earlier conversation can't be continued (Codex / Claude no longer has it): start a fresh one once.
      if (!run.resume || produced || signal.aborted || !STALE_SESSION.test(errorText(e))) throw e;
      saveSession(bot.id, p.subId!, primary, undefined);
      run.resume = undefined;
      // The fresh conversation starts with the chat so far, so nothing is forgotten.
      run.prompt = withCatchUp(true);
      const note = addMessage(bot.id, { role: "note", text: "Started a fresh conversation — the earlier one couldn't be continued.", status: "done" });
      emit("message", { botId: bot.id, message: note });
      await pass();
    }
  } finally {
    // Tools that never reported back (some programs don't) are marked done.
    for (const mid of toolMsgs.values()) {
      const cur = messages(bot.id, undefined, 200).find((x) => x.id === mid);
      if (cur?.tool?.status === "running") patchMessage(bot.id, mid, { tool: { ...cur.tool, status: "done" } });
      emit("message.updated", { botId: bot.id, messageId: mid });
    }
    // Stopped or failed half-way: keep what was said so far.
    const half = streaming as ReturnType<typeof addMessage> | null; // set inside pass()
    if (half) {
      patchMessage(bot.id, half.id, { text: streamed, status: signal.aborted ? "stopped" : "done" });
      emit("message.updated", { botId: bot.id, messageId: half.id, text: streamed });
      if (streamed) lastReply.set(bot.id, streamed);
    }
  }
  markSeen(bot.id, consumer, waitingIds(bot.id));
  const b = getBot(bot.id);
  if (b) updateBot(bot.id, { unread: b.unread + 1, lastMessageAt: new Date().toISOString() });
}

/** A new external session accepts only the supplied task. */
export async function isolatedSubscription(subId: "claude" | "chatgpt", prompt: string, system: string, signal: AbortSignal, advisoryOnly = true, purpose: "review" | "development" | "operational" = "review") {
  const p = settings().providers.find((candidate) => candidate.kind === "subscription" && candidate.subId === subId && candidate.enabled);
  if (!p || advisoryOnly && (p.runOn === "computer" || !isSignedIn(subId)) || !advisoryOnly && !isSignedIn(subId) && !p.computerUrl) {
    throw new Error(advisoryOnly ? "Sign in to the reviewer on this phone in Settings → AI first." : "Sign in to the selected subscription in Settings → AI first.");
  }
  checkInference(p, purpose === "operational" ? "operational" : "development");
  countUsage(purpose === "operational" ? "remote-ai" : purpose === "review" ? (subId === "chatgpt" ? "codex-review" : "claude-review") : (subId === "chatgpt" ? "codex-dev" : "claude-dev"));
  const provider = advisoryOnly ? { ...p, computerUrl: undefined } : p;
  let text = "";
  for await (const event of runCli(provider, { prompt, model: p.defaultModel, mcpUrl: "http://127.0.0.1:1/none", mcpToken: "-", systemPrompt: system, advisoryOnly }, signal)) {
    if (event.kind === "text") text += event.text ?? "";
    if (event.kind === "error") throw new Error(event.text);
    if (event.kind === "usage" && event.usage) void noteUsage(p, event.usage).catch(() => {});
  }
  return { text: text.trim(), provider: p.id, model: p.defaultModel };
}

/** The specialists can't take this request before any reply was shown; message says why, in plain words. */
class UseUsualAI extends Error {
  constructor(message: string, cause?: unknown) {
    super(message, { cause });
    this.name = "UseUsualAI";
  }
}

async function runSpecialistTurn(bot: Bot, batch: Queued[], signal: AbortSignal) {
  const raw = batch.map((item) => item.raw ?? item.text).join("\n\n");
  const objective = batch.map((item) => item.text).join("\n\n");
  const explicit = batch.length === 1 ? EXTERNAL_REQUEST.exec(raw) : null;
  const attachments = batch.flatMap((item) => item.attachments ?? []);
  const deterministic = !attachments.length && !playbookContext(bot) ? deterministicRequest(raw) : undefined;
  let p = "local";
  let externalLabel: string | undefined;
  let model = "TypeScript";
  let text: string;
  try {
    if (explicit) {
      if (expertPrefs().external === "blocked") throw new Error("External inference is blocked in specialist settings.");
      if (attachments.length) throw new Error("Send a text-only request to the external expert.");
      const request = raw.slice(explicit[0].length).replace(/^\s*(?:to\b[: ]*|[:,-]\s*)?/i, "").trim();
      if (!request) throw new Error("Include the task you want to send to the external expert.");
      const name = explicit[1].toLowerCase().startsWith("claude") ? "Claude Code" : "Codex";
      externalLabel = name;
      showActivity(bot.id, `${name} · Sending the requested text to your subscription`);
      const timeout = AbortSignal.timeout(120_000);
      const ctl = new AbortController();
      const stop = () => ctl.abort();
      timeout.addEventListener("abort", stop, { once: true });
      signal.addEventListener("abort", stop, { once: true });
      try {
        signal.throwIfAborted();
        const result = await isolatedSubscription(name === "Claude Code" ? "claude" : "chatgpt", request,
          "Respond to the person's supplied request. Do not retrieve DanDroid data or execute actions on the person's behalf.", ctl.signal, false, "operational");
        ({ text, provider: p, model } = result);
      } finally {
        timeout.removeEventListener("abort", stop);
        signal.removeEventListener("abort", stop);
      }
    } else if (deterministic) {
      showActivity(bot.id, "TypeScript · Running the requested check");
      if (deterministic === "clock") text = localAnswer("clock");
      else {
        const tools = await toolsFor(bot, true);
        const name = { weather: "weather_warnings", bills: "upcoming_bills", duplicates: "calendar_duplicates_today" }[deterministic];
        const tool = tools.find((t) => t.spec.name === name);
        if (!tool) throw new UseUsualAI("This bot can't run that check itself.");
        const result = await runTool(bot, [tool], { type: "tool_use", id: newTurnId(), name, input: {} }, signal);
        if (result.type !== "tool_result" || result.isError) throw new Error(result.type === "tool_result" ? result.content : "The check did not return a result.");
        text = result.content;
      }
    } else {
      const plan = planTask({ text: raw, images: attachments.some((a) => a.kind === "image"), responsibilities: expertPrefs().responsibilities });
      // Specialists only look things up; anything that changes something goes to the bot's usual AI with its approvals.
      if (plan.acts) throw new UseUsualAI("This asks DanDroid to do something, which the on-phone specialists can only advise on.");
      const tools = await toolsFor(bot, true);
      const blocks = toBlocks(attachments);
      const supported = attachments.every((a) => a.kind === "text" || a.kind === "image") &&
        blocks.filter((b) => b.type === "image").length === attachments.filter((a) => a.kind === "image").length;
      if (!supported) throw new UseUsualAI("The on-phone specialists can't read this kind of attachment.");
      const system = [bot.persona || `You are ${bot.name}, a helpful assistant.`, approvalContext(bot),
        clip(coreBlock(bot.id).text, 1800), clip(memoryContext(bot.id), 1200), playbookContext(bot, true),
        otherChats(bot.id, { maxChars: 700, perItem: 160, hours: 48 }), `It is ${fmtLong(new Date())} (${settings().timeZone}).`].filter(Boolean).join("\n\n");
      const result = await answerLocally({
        id: bot.id, text: raw, system, history: phoneHistory(bot.id, batch.length, 4096, waitingIds(bot.id)), plan,
        current: [{ type: "text", text: objective || "(see attached)" }, ...blocks], tools: tools.map((t) => t.spec),
        run: async (call) => await runTool(bot, tools, call, signal) as Extract<Block, { type: "tool_result" }>, signal,
      }).catch((e) => {
        if (signal.aborted) throw e;
        // Nothing has been shown yet and the specialists only read, so the usual AI can start cleanly.
        if (e instanceof NoLocalExpert) throw new UseUsualAI(`${e.message}`, e);
        throw new UseUsualAI(`The on-phone specialist couldn't finish (${errorText(e)}).`, e);
      });
      ({ text, model } = result);
    }
    signal.throwIfAborted();
    if (!text) throw new Error("The expert didn't return a reply.");
    const reply = addMessage(bot.id, { role: "assistant", text, status: "done" });
    emit("message", { botId: bot.id, message: reply });
    // Keep the existing shared chat and provider catch-up paths.
    const h = history(bot.id);
    const fresh = h.length === 0;
    const exclude = [...batch.map((b) => b.msgId).filter((id): id is string => Boolean(id)), ...waitingIds(bot.id), reply.id];
    const caught = fresh || hasMark(bot.id, "api") ? catchUp(bot.id, "api", { fresh, exclude }) : "";
    h.push({ role: "user", content: [{ type: "text", text: caught ? `${caught}\n\n${raw}` : raw }] },
      { role: "assistant", content: [{ type: "text", text }] });
    setHistory(bot.id, h);
    markSeen(bot.id, "api", waitingIds(bot.id));
    lastReply.set(bot.id, text);
    const report = { provider: p, model, fallback: false, failed: [] };
    lastReport.set(bot.id, report);
    updateSettings((s) => void (s.lastProvider[bot.id] = { ...report, at: new Date().toISOString() }));
    const cur = getBot(bot.id);
    if (cur) updateBot(bot.id, { unread: cur.unread + 1, lastMessageAt: new Date().toISOString() });
    showActivity(bot.id, model === "TypeScript" ? "TypeScript · Completed" : `${externalLabel ?? model} · Reply ready`);
  } catch (e) {
    if (!(e instanceof UseUsualAI)) showActivity(bot.id, signal.aborted ? "Stopped." : "Specialist request needs attention.");
    throw e;
  }
}

// ---------------- Phone model first (local-first.ts) ----------------

let phoneState: { at: number; ready: boolean; ctx: number } = { at: 0, ready: false, ctx: 4096 };
/** Whether the on-phone model is loaded and answering (asked of the app at most every 10 s). */
async function phoneReady(): Promise<{ ready: boolean; ctx: number }> {
  if (Date.now() - phoneState.at < 10_000) return phoneState;
  try {
    const st = await (await import("./local-model.ts")).status();
    phoneState = { at: Date.now(), ready: st.state === "ready", ctx: st.contextSize ?? 4096 };
  } catch {
    phoneState = { at: Date.now(), ready: false, ctx: 4096 };
  }
  return phoneState;
}

/** Short instructions for the phone model: the bot's personality, a little memory, the escalation rule; the clock last. */
function phoneSystem(bot: Bot): string {
  const s = settings();
  const style = speechPrefs().humanStyle ? "Sound like a real, warm, direct person: say the point first, use contractions, keep it short unless they want detail, and match their mood. No filler like \"Great question!\"." : "Reply in plain, friendly language.";
  const core = clip(coreBlock(bot.id).text, 2000);
  const others = otherChats(bot.id, { maxChars: 900, perItem: 160, hours: 48 }).trim();
  return [bot.persona || `You are ${bot.name}, a helpful assistant.`, `You are ${bot.name}, one of the person's bots in DanDroid on their Android phone.`, style, LOCAL_RULES, playbookContext(bot), core, others, `It is ${fmtLong(new Date())} (${s.timeZone}).`].filter(Boolean).join("\n\n");
}

/**
 * The recent chat as plain text turns (the phone model gets no tool history), as much as its memory (context size)
 * comfortably holds: about half of it, the rest is for instructions, the new message and the reply. Replies from any
 * AI count: it's one conversation.
 */
export function phoneHistory(botId: string, skipUserTurns: number, ctx = 4096, exclude: string[] = []): Msg[] {
  const skipIds = new Set(exclude);
  // Routine runs (and the answers to them) are left out: their long instructions crowd the phone model's small
  // memory and it may act on them instead of on what the person just asked.
  let inRoutine = false;
  const all = messages(botId, undefined, 80).filter((m) => {
    if (m.role === "user") inRoutine = String(m.source ?? "").startsWith("routine");
    return !inRoutine && (m.role === "user" || m.role === "assistant") && m.text?.trim() && m.status !== "streaming" && m.status !== "error" && m.status !== "stopped" && !skipIds.has(m.id);
  });
  // The newest user messages are this request (sent separately, with any call instructions).
  let skip = skipUserTurns;
  while (skip > 0 && all.length && all[all.length - 1].role === "user") (all.pop(), skip--);
  const budget = Math.max(2500, Math.min(24_000, Math.floor((ctx - 1500) * 3.5 * 0.5)));
  const out: Msg[] = [];
  let chars = 0;
  let dropped = false;
  for (let i = all.length - 1; i >= 0; i--) {
    const t = clip(all[i].text, 1500);
    if (chars + t.length > budget || out.length >= 30) {
      dropped = true;
      break;
    }
    chars += t.length;
    out.unshift({ role: all[i].role as "user" | "assistant", content: [{ type: "text", text: t }] });
  }
  while (out.length && out[0].role !== "user") (out.shift(), (dropped = true));
  // Tells it there's more it can't see, so it passes on questions about older parts instead of guessing.
  if (dropped && out[0]) out[0] = { role: "user", content: [{ type: "text", text: "(Older messages in this chat aren't shown here.)" }, ...out[0].content] };
  return out;
}

/**
 * Tries the on-phone model first. True = it answered (or you stopped it); false = the bot's own AI should answer.
 * Nothing is shown until the reply is clearly not the escalation word, so a passed-on request leaves no trace.
 */
/** What the phone model is told when it's the only AI allowed: no tools, no handing over, honest about limits. */
/** With the gateway: the phone's AI can act, through one tool. */
export const LOCAL_TOOL_RULES = "You're the only AI the person allows right now: a small model running on their phone. You CAN use the internet and DanDroid through one tool, dandroid_gateway: first action=discover with a few words (e.g. \"weather\", \"web search\", \"email\", \"calendar\", \"tasks\"), then action=execute with tool and args, or action=workflow for several steps. Use it for anything live (weather, news, prices, opening hours, email, calendar) instead of guessing or saying you can't. Only do what the person asked in their latest message. Keep replies short. Changes may ask the person first; if a tool fails or nothing fits, say so plainly. Never make up facts, names, numbers or dates.";
export const LOCAL_ONLY_RULES = "You're the only AI the person allows right now: a small model running on their phone, with no tools and no internet. Answer directly and briefly from what you know and what's in this chat. If they need an action (calendar, email, messages, reminders, files) or live information (news, weather, prices, today's events), say plainly that you can't do that while phone-only mode is on, and that saying \"use online AI again\" turns it back on. Never make up facts, names, numbers or dates.";

/** Tool calls a small model wrote out as text (<tool_call>…</tool_call>, <function=…>) are never shown as its answer. */
export const stripToolMarkup = (text: string) =>
  text.replace(/<tool_call>[\s\S]*?(<\/tool_call>|$)/gi, "").replace(/<function=[\s\S]*?(<\/function>|$)/gi, "").trim();

/** About how many tokens a piece of text takes (a little on the high side, so the request always fits). */
const tokensOf = (chars: number) => Math.ceil(chars / 3);

/**
 * Everything the phone model is sent, fitted to its memory (context size): short instructions, the playbook and
 * memory clipped to what's left, then as much recent chat as fits, then the message. Room is kept for the reply.
 */
export function fitLocalRequest(o: { persona: string; name: string; playbook: string; core: string; clock: string; history: Msg[]; prompt: string; ctx: number; tools?: boolean }) {
  const reply = Math.min(1024, Math.floor(o.ctx * 0.25));
  // With the gateway, its one definition and room for a couple of tool results come off the top.
  const room = o.ctx - reply - 150 - (o.tools ? gw.tokensOf(gw.GATEWAY_SPEC) + Math.floor(o.ctx * 0.15) : 0); // tokens for instructions + chat + message
  const head = [clip(o.persona || `You are ${o.name}, a helpful assistant.`, 500), `You are ${o.name}, on the person's Android phone in DanDroid.`, o.tools ? LOCAL_TOOL_RULES : LOCAL_ONLY_RULES].join("\n\n");
  const prompt = tokensOf(o.prompt.length) > room * 0.4 ? `${o.prompt.slice(0, Math.floor(room * 0.4 * 3))}\n(The rest of this message was too long for the phone's AI.)` : o.prompt;
  let left = room - tokensOf(head.length + o.clock.length + prompt.length);
  // Their own rules and memory next, but never more than a third of what's left: recent chat matters too.
  const extra = (text: string, share: number) => {
    const max = Math.max(0, Math.floor(left * share) * 3);
    const t = text.length > max ? (max > 200 ? `${text.slice(0, max - 40)}\n(…shortened for the phone's AI)` : "") : text;
    left -= tokensOf(t.length);
    return t;
  };
  const playbook = extra(o.playbook.trim(), 0.3);
  const core = extra(o.core.trim(), 0.2);
  const history = [...o.history];
  const size = (m: Msg) => tokensOf(JSON.stringify(m.content).length);
  let used = history.reduce((n, m) => n + size(m), 0);
  while (history.length && used > left) used -= size(history.shift()!);
  while (history.length && history[0].role !== "user") used -= size(history.shift()!);
  const system = [head, playbook, core, o.clock].filter(Boolean).join("\n\n");
  return { system, history, prompt, maxTokens: reply };
}

/** One reply from the phone's model when it's the only AI allowed: fitted to its memory, streamed into the chat. */
async function leanLocalTurn(bot: Bot, p: ProviderConfig, batch: Queued[], signal: AbortSignal, st: Attempt) {
  phoneState.at = 0; // it may have just been started: read its real memory size
  const { ctx } = await phoneReady();
  const raw = batch.map((b) => b.raw ?? b.text).join("\n\n");
  const useGateway = gatewayMode() !== "off";
  const real = useGateway ? await toolsFor(bot) : [];
  const gateway = useGateway ? gatewayToolFor(bot, real, signal) : null;
  const fit = fitLocalRequest({
    tools: useGateway,
    persona: bot.persona,
    name: bot.name,
    playbook: playbookContext(bot),
    core: coreBlock(bot.id).text,
    clock: `It is ${fmtLong(new Date())} (${settings().timeZone}).`,
    history: phoneHistory(bot.id, batch.length, ctx, [...batch.map((b) => b.msgId).filter((x): x is string => Boolean(x)), ...waitingIds(bot.id)]),
    prompt: batch.map((b) => b.text).join("\n\n"),
    ctx,
  });
  activityStep(bot.id, { stage: "respond", capability: "local-model", status: "running", summary: "The phone's AI is answering (no online AI; it can still look things up on the internet)" });
  let bubble = st.bubble ? messages(bot.id, undefined, 20).find((m) => m.id === st.bubble) : undefined;
  if (!bubble) {
    bubble = addMessage(bot.id, { role: "assistant", text: "", status: "streaming" });
    emit("message", { botId: bot.id, message: bubble });
    st.bubble = bubble.id;
  }
  const id = bubble.id;
  let full = "";
  const turnId = newTurnId();
  const msgs: Msg[] = [...fit.history, { role: "user", content: [{ type: "text", text: fit.prompt }] }];
  // Budget for the whole exchange (instructions, chat, tool results and the reply) inside the phone model's memory.
  const budgetChars = Math.floor((ctx * 0.95 - fit.maxTokens) * 3);
  const usedChars = () => fit.system.length + JSON.stringify(msgs).length + (gateway ? JSON.stringify(gw.GATEWAY_SPEC).length : 0);
  let turn!: Awaited<ReturnType<typeof modelTurn>>;
  for (let round = 0; round < 6; round++) {
    const canUseTools = Boolean(gateway) && round < 5 && budgetChars - usedChars() > 600;
    full = "";
    turn = await modelTurn(p, p.defaultModel, fit.system, msgs, canUseTools && gateway ? [gateway] : [], signal, (d: string) => {
      full += d;
      st.visible = true;
      emit("message.delta", { botId: bot.id, messageId: id, delta: d });
    }, taskKind({ hasTools: false }), { bot: bot.name, turnId, source: String(batch[0]?.source ?? "").startsWith("routine") ? "automation" : "you", botId: bot.id, domain: turnDomain.get(bot.id) });
    const calls = canUseTools ? (turn.blocks.filter((b) => b.type === "tool_use") as Extract<Block, { type: "tool_use" }>[]) : [];
    if (!calls.length || signal.aborted) break;
    // Words streamed before a tool call (often the call itself, written out) aren't the answer: clear them.
    if (full) emit("message.updated", { botId: bot.id, messageId: id, text: "", status: "streaming" });
    msgs.push({ role: "assistant", content: turn.blocks });
    const results: Block[] = [];
    for (const call of calls) {
      const r = call.name === gw.GATEWAY_NAME ? await gateway!.run({ bot, signal }, call.input) : { text: `Only ${gw.GATEWAY_NAME} is available.`, isError: true };
      const res = typeof r === "string" ? { text: r } : r;
      // Each result fits what's left of the phone model's memory (the full copy stays on the phone: status id=r_…).
      const room = Math.max(300, Math.floor((budgetChars - usedChars()) / calls.length) - 200);
      results.push({ type: "tool_result", toolUseId: call.id, content: clip(res.text, room), isError: res.isError });
    }
    msgs.push({ role: "user", content: results });
  }
  const said = () => stripToolMarkup((turn.blocks.filter((b) => b.type === "text").map((b: any) => b.text).join("") || full));
  let text = said();
  // Nothing to say after using tools (small models sometimes stop there): one more try, tools off, asked plainly.
  if (!text && !signal.aborted && msgs.length > fit.history.length + 1) {
    msgs.push({ role: "user", content: [{ type: "text", text: "Now answer my last message in plain words, using the tool results above. If they didn't give the answer, say so." }] });
    full = "";
    turn = await modelTurn(p, p.defaultModel, fit.system, msgs, [], signal, (d: string) => (full += d), taskKind({ hasTools: false }), { bot: bot.name, turnId, source: "you", botId: bot.id, domain: turnDomain.get(bot.id) });
    text = said();
  }
  if (!text) throw new Error("the phone's AI gave an empty answer");
  patchMessage(bot.id, id, { text, status: "done" });
  emit("message.updated", { botId: bot.id, messageId: id, text, status: "done" });
  st.bubble = undefined;
  lastReply.set(bot.id, text);
  const h = history(bot.id);
  h.push({ role: "user", content: [{ type: "text", text: raw }] }, { role: "assistant", content: [{ type: "text", text }] });
  setHistory(bot.id, h);
  markSeen(bot.id, "api", waitingIds(bot.id));
  const cur = getBot(bot.id);
  if (cur) updateBot(bot.id, { unread: cur.unread + 1, lastMessageAt: new Date().toISOString() });
}

async function tryPhoneFirst(bot: Bot, own: ProviderConfig, batch: Queued[], signal: AbortSignal): Promise<boolean> {
  const p = phoneProvider();
  if (!p || !localFirstPrefs().on || own.id === p.id) return false;
  const raw = batch.map((b) => b.raw ?? b.text).join("\n\n");
  const source = batch[0]?.source ?? "you";
  const attachments = batch.reduce((n, b) => n + (b.attachments?.length ?? 0), 0);
  const { ready, ctx } = await phoneReady();
  const system = phoneSystem(bot);
  const hist = phoneHistory(bot.id, batch.length, ctx, waitingIds(bot.id));
  const prompt = batch.map((b) => b.text).join("\n\n");
  const promptTokens = Math.ceil((system.length + prompt.length + hist.reduce((n, m) => n + JSON.stringify(m.content).length, 0)) / 3.5);
  const r = route({ text: raw, attachments, source, own, ready, promptTokens, contextSize: ctx });
  if (!r.local) {
    if (ready) logDecision({ bot: bot.name, local: false, reason: r.reason });
    return false;
  }
  const started = Date.now();
  const ctl = new AbortController();
  const stop = () => ctl.abort();
  signal.addEventListener("abort", stop);
  // No first words in time (it reads slowly on the phone's CPU): the bot's own AI answers instead.
  const firstWait = Number(process.env.MAUSDROID_LOCAL_FIRST_MS) || (source === "call" ? 10_000 : 45_000);
  let timer: NodeJS.Timeout | null = setTimeout(stop, firstWait);
  let held = "";
  let full = "";
  let bubble: ChatMessage | null = null;
  const release = () => {
    bubble = addMessage(bot.id, { role: "assistant", text: "", status: "streaming" });
    emit("message", { botId: bot.id, message: bubble });
    emit("message.delta", { botId: bot.id, messageId: bubble.id, delta: held });
  };
  const onText = (d: string) => {
    full += d;
    if (timer) (clearTimeout(timer), (timer = null));
    if (bubble) return void emit("message.delta", { botId: bot.id, messageId: (bubble as ChatMessage).id, delta: d });
    held += d;
    const head = held.trim().toUpperCase();
    // Still could be the escalation word: keep holding.
    if (head.length <= ESCALATE.length && ESCALATE.startsWith(head.replace(/^\W+/, ""))) return;
    if (isEscalation(held)) return;
    release();
  };
  const finish = (escalated?: string) => logDecision({ bot: bot.name, local: true, reason: r.reason, ms: Date.now() - started, ...(escalated ? { escalated } : {}) });
  try {
    const turn = await modelTurn(p, p.defaultModel, system, [...hist, { role: "user", content: [{ type: "text", text: prompt }] }], [], ctl.signal, onText, taskKind({ hasTools: false }), { bot: bot.name, turnId: newTurnId(), source: source === "routine" ? "automation" : "you", botId: bot.id, domain: turnDomain.get(bot.id) });
    const text = (turn.blocks.filter((b) => b.type === "text").map((b: any) => b.text).join("") || full).replace(new RegExp(`\\s*${ESCALATE}\\W*$`), "").trim();
    if (!bubble && (isEscalation(full) || !text)) {
      finish(isEscalation(full) ? "the phone model passed it on" : "the phone model gave no answer");
      return false;
    }
    if (!bubble) release();
    const b = bubble as unknown as ChatMessage;
    patchMessage(bot.id, b.id, { text, status: "done" });
    emit("message.updated", { botId: bot.id, messageId: b.id, text, status: "done" });
    lastReply.set(bot.id, text);
    // The bot's own memory of the chat keeps up: API AIs share this history; subscription AIs are caught up later.
    const h = history(bot.id);
    const fresh = h.length === 0;
    const exclude = [...batch.map((x) => x.msgId).filter((x): x is string => Boolean(x)), ...waitingIds(bot.id), b.id];
    const caught = fresh || hasMark(bot.id, "api") ? catchUp(bot.id, "api", { fresh, exclude }) : "";
    h.push({ role: "user", content: [...(caught ? [{ type: "text", text: caught } as Block] : []), { type: "text", text: raw }] }, { role: "assistant", content: [{ type: "text", text }] });
    setHistory(bot.id, h);
    markSeen(bot.id, "api", waitingIds(bot.id));
    if (own.kind === "subscription") noteLocalTurn(bot.id, raw, text);
    const report: ProviderReport = { provider: p.id, model: p.defaultModel, fallback: false, failed: [] };
    lastReport.set(bot.id, report);
    updateSettings((s) => void (s.lastProvider[bot.id] = { ...report, at: new Date().toISOString() }));
    const cur = getBot(bot.id);
    if (cur) updateBot(bot.id, { unread: cur.unread + 1, lastMessageAt: new Date().toISOString() });
    finish();
    return true;
  } catch (e) {
    if (signal.aborted) {
      if (bubble) patchMessage(bot.id, (bubble as ChatMessage).id, { text: full, status: "stopped" });
      return true;
    }
    // Didn't answer in time or failed: the words so far (if any) stay, and the bot's own AI answers properly.
    if (bubble) {
      patchMessage(bot.id, (bubble as ChatMessage).id, { role: "note", text: "The phone model stopped part-way, so your usual AI is answering.", status: "done" } as Partial<ChatMessage>);
      emit("message.updated", { botId: bot.id, messageId: (bubble as ChatMessage).id });
    }
    finish(ctl.signal.aborted ? "the phone model was too slow to start" : `the phone model failed (${classifyFailure(e).kind})`);
    phoneState.at = 0;
    return false;
  } finally {
    if (timer) clearTimeout(timer);
    signal.removeEventListener("abort", stop);
  }
}
