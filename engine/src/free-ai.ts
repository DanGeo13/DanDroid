/**
 * Free AI first: everyday requests go to a free model at Groq or OpenRouter, so the ChatGPT allowance is kept for what
 * needs it. Everything here is plain code: whether a request suits a free model, which model has room for it, and what
 * each service last said about its limits. agent.ts (tryFree) does the asking; any doubt means ChatGPT.
 *
 * What goes where:
 *  - Groq: everyday requests, with a short packet (a few tools, a little memory, only the last few messages).
 *  - OpenRouter's free models: only requests that stand on their own, with no memory, tools or earlier messages, and only
 *    at companies that promise not to keep or train on them (data_collection: deny).
 *  - ChatGPT: hard work, messages and email, files, anything that acts, and whatever a free model couldn't do well.
 */
import { collection } from "./store.ts";
import { getSecret, hasSecret } from "./secrets.ts";
import { settings, type ProviderConfig } from "./settings.ts";
import { classify } from "./routing/route.ts";
import { carriesOn } from "./side-work.ts";
import type { RequestSignals, Tier } from "./routing/types.ts";

export const FREE_IDS = ["groq", "openrouter"] as const;
export const freeFirstOn = () => settings().freeFirst !== false;

// ---------------- Does it suit a free model? ----------------

export interface Suits {
  tier: Tier;
  /** Tools it may use: all of them only read. */
  tools: string[];
  /** Makes sense with nothing else attached, and says nothing sensitive: may go to OpenRouter. */
  standsAlone: boolean;
  /** Carries on from an answer a free model gave, so the last few messages go with it. */
  followUp: boolean;
  why: string;
}

/** Private messages, files, accounts, DanDroid itself, or doing something: ChatGPT, with all its tools. */
const NEEDS_MORE = new RegExp(
  "\\b(e-?mails?|inbox|gmail|outlook|messages?|texts?|sms|whatsapp|messenger|facebook|instagram|slack|teams|repl(?:y|ies)|notifications?|voicemail|missed calls?" +
  "|files?|folders?|documents?|docs?|pdfs?|spreadsheets?|photos?|pictures?|images?|screenshots?|attach(?:ed|ment)?s?|drive|notion|github|compass" +
  "|bank|bills?|pay(?:day|ment|ments|ing)?|invoices?|transactions?|passwords?|accounts?|sign ?in|log ?in" +
  "|dandroid|settings?|routines?|bots?|helpers?|skills?|goals?|playbook|remember|forget|memory|chatgpt|yesterday(?:'s)? chat|we (?:talked|discussed|said)|you (?:said|told)" +
  "|buy|order|book|send|delete|cancel|post|publish|share|install|update|download|upload|call|ring|navigate|directions|drive to|traffic|trains?|bus(?:es)?|open the|click)\\b", "i");
const DOES = /^(?:(?:can|could|would|will) you |please |i (?:want|need) you to )*(?:add|remind|set|schedule|create|make me a (?:reminder|routine)|turn|start|stop|save|move|change|put|mute|wake|track|monitor|watch|check my)\b/i;
const SELF = /^(?:(?:can|could|would|will) you |please |help me (?:to )?|i need (?:you to )?)*(?:write|re-?write|reword|rephrase|draft|compose|translate|explain|define|describe|brainstorm|suggest|proofread|simplify|spell|give me (?:\w+ ){0,3}(?:ideas?|tips?|examples?|names?|options)|come up with|name (?:\w+ )?(?:ideas?|\d+)|what does .{1,60} mean|how do (?:you|i) (?:say|spell)|what (?:should|can|could) (?:i|we) (?:cook|make|have|do|wear)|ideas for)\b/i;
const WEATHER = /\b(weather|forecast|rain(?:ing)?|umbrella|temperature|how hot|how cold|storms?)\b/i;
const CALENDAR = /\b(calendar|what(?:'s| is) on\b|what do i have (?:on|today|tomorrow)|am i (?:free|busy)|my (?:next )?(?:event|meeting|appointment|day|week|lesson|class)\b)/i;
const TASKS = /\b(my (?:tasks?|to-?dos?|to-?do list)|what(?:'s| is) on my list)\b/i;
const LOOKUP = /^(?:(?:can|could|would) you |please |tell me |do you know )*(?:what|who|when|where|which|why|how|is|are|does|do|did|has|have|was|were|find|search|look ?up|google|compare|show me)\b/i;
const MINE = /\b(my|mine|our|ours)\b/i;
/** Never to OpenRouter: other people, children, health, work and money. */
const SENSITIVE = /\b(students?|pupils?|child(?:ren)?|kids?|son|daughter|wife|husband|partner|parents?|mum|dad|class|school|teachers?|principal|report comments?|doctor|medical|medicines?|medications?|diagnos\w*|health|anxi\w*|depress\w*|sick|pregnan\w*|lawyer|legal|court|salary|wage|super|tax|loan|mortgage|debt|address|phone number|birth ?days?)\b/i;
/** A name in the middle of a sentence ("for Sam"), an address, a number that could be a phone or card. */
const PERSONAL = /[a-z,] (?:for|to|from|with|about|and|named|called) [A-Z][a-z]+\b|@|\d{6,}/;
/** Says nothing about a particular person, their family, health, work or money. */
export const nothingPersonal = (t: string) => !MINE.test(t) && !SENSITIVE.test(t) && !PERSONAL.test(t);
const ASKED_FOR_CHATGPT = /\b(chat ?gpt|open ?ai|better model|stronger model|best model)\b/i;

export interface Ask {
  text: string;
  surface: RequestSignals["surface"];
  attachments: number;
  routineId?: string;
  /** Who gave the answer just before this, and how long ago (a follow-up stays with the same AI). */
  previous?: { free: boolean; ago: number; asked: string };
}

/** Whether a free model can do this well, and what it needs. null = ChatGPT. */
export function suitsFree(a: Ask): Suits | null {
  const t = a.text.replace(/’/g, "'").replace(/\s+/g, " ").trim();
  if (!t || t.length > 1500 || a.attachments || a.routineId || ASKED_FOR_CHATGPT.test(t)) return null;
  // Asked the same thing again straight away: the first answer wasn't good enough.
  if (a.previous?.free && a.previous.ago < 5 * 60_000 && a.previous.asked.trim().toLowerCase() === t.toLowerCase()) return null;
  const { tier } = classify({ text: t, promptTokens: 0, attachments: [], tools: [], surface: a.surface, retries: 0 }, false);
  if (tier !== "quick" && tier !== "everyday") return null;
  if (NEEDS_MORE.test(t) || DOES.test(t)) return null;
  const follows = carriesOn(t);
  if (follows && !(a.previous?.free && a.previous.ago < 30 * 60_000)) return null;
  const has = (tools: string[], why: string): Suits => ({ tier, tools, followUp: follows, why, standsAlone: !tools.length && !follows && nothingPersonal(t) });
  if (CALENDAR.test(t)) return has(["calendar_day", "calendar_list", "weather_forecast"], "your calendar");
  if (TASKS.test(t)) return has(["task_list"], "your tasks");
  if (WEATHER.test(t)) return has(["weather_forecast", "weather_warnings"], "the weather");
  if (SELF.test(t)) return has([], "writing or explaining");
  // Something of yours that isn't covered above needs the full set of tools.
  if (MINE.test(t)) return null;
  if (follows || LOOKUP.test(t)) return has(["web_search", "web_fetch"], "an everyday question");
  // Small talk in a voice conversation: a reply in a second matters more than a clever one.
  // Not in the middle of something with ChatGPT ("Yes please" means whatever it had just offered).
  const lately = a.previous && a.previous.ago < 10 * 60_000 ? a.previous : undefined;
  if (a.surface === "voice-call" && t.split(" ").length <= 12 && lately?.free !== false)
    return { tier, tools: [], followUp: Boolean(lately), why: "a quick spoken chat", standsAlone: !lately && nothingPersonal(t) };
  return null;
}

// ---------------- Which models are free right now ----------------

export interface FreeModel {
  id: string;
  /** Most tokens it can read and write in one request. */
  context: number;
  /** Size in billions of parameters from its name: bigger is usually more accurate. */
  size: number;
  tools: boolean;
}
const NOT_CHAT = /whisper|tts|speech|audio|orpheus|guard|safety|safeguard|moderation|embed|rerank|ocr|image|compound|router|tool-?call/i;
const sizeOf = (s: string) => Math.max(0, ...[...s.matchAll(/(?:^|[^a-z0-9.])(\d+(?:\.\d+)?)b\b/gi)].map((m) => Number(m[1])));

/** Reads a service's own list. Names are never written into DanDroid: free models come and go every few weeks. */
export function readCatalogue(providerId: string, data: any[]): FreeModel[] {
  const zero = (v: unknown) => v !== undefined && Number(v) === 0;
  return (Array.isArray(data) ? data : [])
    .filter((m) => typeof m?.id === "string" && !NOT_CHAT.test(m.id) && m.active !== false)
    // "~maker/name-latest" is a second name for a model that's listed anyway: it would "check" its own work.
    .filter((m) => !m.id.startsWith("~"))
    .filter((m) => providerId !== "openrouter" || (/:free$/.test(m.id) && zero(m.pricing?.prompt) && zero(m.pricing?.completion)))
    .map((m) => ({
      id: m.id,
      context: Number(m.context_window ?? m.context_length) || 8192,
      size: sizeOf(`${m.id} ${m.name ?? ""}`),
      tools: providerId !== "openrouter" || (m.supported_parameters ?? []).includes("tools"),
    }))
    // Tiny models get everyday things wrong; one that doesn't say its size is tried after those that do.
    .filter((m) => m.context >= 8000 && (m.size === 0 || m.size >= 12))
    .sort((a, b) => b.size - a.size || a.id.localeCompare(b.id));
}

const DAY = 86_400_000;
const lists = collection<Record<string, { at: number; failedAt?: number; models: FreeModel[]; perDay?: number }>>("free-models", {});
const loading = new Map<string, Promise<void>>();

export function refreshCatalogue(p: ProviderConfig, now = Date.now()): Promise<void> {
  const had = lists.get()[p.id];
  if (had && (now - had.at < DAY || now - (had.failedAt ?? 0) < DAY / 24)) return Promise.resolve();
  const going = loading.get(p.id);
  if (going) return going;
  const work = (async () => {
    try {
      const key = getSecret(`provider:${p.id}`);
      const get = (what: string) => fetch(`${p.baseUrl!.replace(/\/$/, "")}/${what}`, { headers: key ? { authorization: `Bearer ${key}` } : {}, signal: AbortSignal.timeout(15_000) });
      const res = await get("models");
      if (!res.ok) throw new Error(String(res.status));
      const models = readCatalogue(p.id, ((await res.json()) as any)?.data);
      // OpenRouter says how many free requests a day this account has.
      const account = p.id === "openrouter" ? await get("key").then((x) => (x.ok ? x.json() : undefined)).catch(() => undefined) as any : undefined;
      const perDay = Number(account?.data?.free_model_daily_requests?.limit) || undefined;
      lists.update((l) => void (l[p.id] = { at: now, models, ...(perDay ? { perDay } : {}) }));
    } catch {
      lists.update((l) => void (l[p.id] = { at: had?.at ?? 0, models: had?.models ?? [], failedAt: now }));
    } finally {
      loading.delete(p.id);
    }
  })();
  loading.set(p.id, work);
  return work;
}

/** Straight after a key is added there's no list yet: a short wait for it beats missing the first request. */
export async function listsReady(maxMs = 4000) {
  const missing = freeProviders().filter((p) => !lists.get()[p.id]);
  if (missing.length) await Promise.race([Promise.all(missing.map((p) => refreshCatalogue(p))), new Promise((r) => setTimeout(r, maxMs).unref?.())]);
}

/** A new key: forget what the old one was told. */
export function freeKeyChanged(id: string) {
  if (!FREE_IDS.includes(id as any)) return;
  lists.update((l) => void delete l[id]);
  rooms.update((r) => { for (const k of Object.keys(r)) if (k === id || k.startsWith(`${id}|`)) delete r[k]; });
  startFreeAi();
}

/** Groq as a backup: its saved model, or the best one it lists now if that one was withdrawn. */
export function listedModel(p: ProviderConfig): string {
  const models = p.id === "groq" ? lists.get().groq?.models ?? [] : [];
  return !models.length || models.some((m) => m.id === p.defaultModel) ? p.defaultModel : models[0].id;
}

// ---------------- Limits ----------------

interface Room {
  /** Tokens a minute, as the service last said. */
  tokensPerMin?: number;
  tokensLeft?: number;
  tokensBack?: number;
  requestsPerDay?: number;
  requestsLeft?: number;
  requestsBack?: number;
  /** Don't ask before this time. */
  restUntil?: number;
  why?: string;
  /** When requests went to this model in the last minute. */
  recent?: number[];
  /** It doesn't take the "think briefly" setting. */
  noEffort?: boolean;
  /** Typical seconds for one reply (a moving average, in ms). */
  ms?: number;
}
const rooms = collection<Record<string, Room>>("free-limits", {});
/** Requests sent to each service: OpenRouter counts them for the whole account and doesn't say how many are left. */
const sent = collection<Record<string, { day: string; n: number; recent: number[] }>>("free-sent", {});

/** Before a service has said its limit: small enough for the lowest free limits there have been. */
const ASSUMED_PER_MIN = 6000;
/** Groq: 10 a minute for each model. Its replies only say how many are left today. */
const GROQ_PER_MIN = 9;
/** OpenRouter: 20 a minute and 50 a day for the whole account (1,000 a day once 10 credits have ever been bought). */
const ROUTER_PER_MIN = 18, ROUTER_PER_DAY = 50;
export const REPLY_TOKENS = 1500;
const utcDay = (now: number) => new Date(now).toISOString().slice(0, 10);
const nextUtcDay = (now: number) => Date.parse(`${utcDay(now)}T00:00:00Z`) + DAY;

/** "7.66s", "2m59.56s", "1h2m", "250ms" or plain seconds, in ms. */
export function duration(v: string | null | undefined): number | undefined {
  if (!v) return undefined;
  if (/^\d+(\.\d+)?$/.test(v)) return Number(v) * 1000;
  const unit: Record<string, number> = { ms: 1, s: 1000, m: 60_000, h: 3600_000, d: DAY };
  const parts = [...v.matchAll(/(\d+(?:\.\d+)?)(ms|[smhd])/g)];
  return parts.length ? parts.reduce((a, m) => a + Number(m[1]) * unit[m[2]], 0) : undefined;
}

const keyOf = (providerId: string, model: string) => `${providerId}|${model}`;

/** Every reply says what's left: remember it, so the next request is only sent where there's room. */
export function noteHeaders(providerId: string, model: string, h: { get(name: string): string | null }, now = Date.now()) {
  const num = (n: string) => { const v = h.get(n); return v !== null && v !== "" && Number.isFinite(Number(v)) ? Number(v) : undefined; };
  const seen: Room = {
    tokensPerMin: num("x-ratelimit-limit-tokens"), tokensLeft: num("x-ratelimit-remaining-tokens"),
    requestsPerDay: num("x-ratelimit-limit-requests"), requestsLeft: num("x-ratelimit-remaining-requests"),
  };
  const back = duration(h.get("x-ratelimit-reset-tokens")), day = duration(h.get("x-ratelimit-reset-requests"));
  if (back !== undefined) seen.tokensBack = now + back;
  if (day !== undefined) seen.requestsBack = now + day;
  const got = Object.fromEntries(Object.entries(seen).filter(([, v]) => v !== undefined));
  if (Object.keys(got).length) rooms.update((r) => void (r[keyOf(providerId, model)] = { ...r[keyOf(providerId, model)], ...got }));
}

/** A request is about to go: count it now, so two at once don't both take the last place. */
export function noteSent(providerId: string, model: string, tokens: number, now = Date.now()) {
  sent.update((s) => {
    const d = utcDay(now), had = s[providerId];
    s[providerId] = { day: d, n: (had?.day === d ? had.n : 0) + 1, recent: [...(had?.recent ?? []).filter((t) => now - t < 60_000), now] };
  });
  rooms.update((r) => {
    const x = (r[keyOf(providerId, model)] ??= {});
    x.recent = [...(x.recent ?? []).filter((t) => now - t < 60_000), now];
    if (x.tokensLeft !== undefined) x.tokensLeft = Math.max(0, x.tokensLeft - tokens);
  });
}

export function noteAnswered(providerId: string, model: string, ms: number) {
  rooms.update((r) => {
    const x = (r[keyOf(providerId, model)] ??= {});
    x.ms = Math.round(x.ms === undefined ? ms : x.ms * 0.7 + ms * 0.3);
  });
}

/** A refused, slow or missing model rests: for as long as the service says, else long enough to matter. */
export function noteTrouble(providerId: string, model: string, status: number | undefined, text: string, retryAfter?: number, now = Date.now()) {
  const wholeAccount = providerId === "openrouter" && status === 429 && /per-day|daily|free-models-per-day/i.test(text);
  if (status === 400 && /reasoning/i.test(text) && !rooms.get()[keyOf(providerId, model)]?.noEffort) {
    rooms.update((r) => void ((r[keyOf(providerId, model)] ??= {}).noEffort = true));
    return "again" as const;
  }
  const rest = wholeAccount ? nextUtcDay(now) - now
    : status === 429 ? retryAfter ?? (/per day|\(TPD\)|\(RPD\)|daily/i.test(text) ? 3600_000 : 60_000)
    : status === 401 || status === 402 ? 6 * 3600_000
    : status === 403 || status === 404 || status === 400 || status === 413 ? DAY
    : 10 * 60_000;
  const why = status === 429 ? "reached its free limit" : status === 401 ? "didn't accept the key"
    : status === 403 || status === 404 ? "isn't offered to this account" : status === undefined ? "was too slow or didn't answer" : "couldn't take the request";
  const everything = wholeAccount || status === 401 || status === 402;
  rooms.update((r) => {
    const k = everything ? providerId : keyOf(providerId, model);
    r[k] = { ...r[k], restUntil: now + rest, why };
  });
}

/** Asks for short thinking, which counts towards the limits. Learned per model, as not all of them take it. */
export const thinkBriefly = (providerId: string, model: string) => rooms.get()[keyOf(providerId, model)]?.noEffort ? {} : providerId === "openrouter" ? { reasoning: { effort: "low" } } : { reasoning_effort: "low" };

export interface Pick {
  provider: ProviderConfig;
  model: FreeModel;
  /** The largest request, reply included, that fits now. */
  budget: number;
}

export const freeProviders = () => FREE_IDS.map((id) => settings().providers.find((p) => p.id === id)).filter((p): p is ProviderConfig => !!p && p.enabled && p.kind === "openai" && hasSecret(`provider:${p.id}`));

/** Most a reply may take (ms) before ChatGPT is asked instead: someone listening waits less than a background job. */
export const patience = (surface: RequestSignals["surface"]) => (surface === "voice-call" || surface === "assistant-popup" ? 6000 : surface === "chat" ? 15_000 : 45_000);

/** How long until a free model has room for this again (ms), or undefined when that isn't soon known. */
export function roomIn(s: Want, now = Date.now()): number | undefined {
  const waits: number[] = [];
  for (const p of freeProviders()) {
    if (p.id === "openrouter" && !s.standsAlone) continue;
    const whole = rooms.get()[p.id]?.restUntil ?? 0;
    for (const m of lists.get()[p.id]?.models ?? []) {
      if (s.tools && !m.tools) continue;
      const x = rooms.get()[keyOf(p.id, m.id)] ?? {};
      if (x.requestsLeft !== undefined && x.requestsLeft < 2 && (x.requestsBack ?? 0) > now) { waits.push(x.requestsBack! - now); continue; }
      const minute = (x.recent ?? []).filter((t) => now - t < 60_000);
      waits.push(Math.max(whole, x.restUntil ?? 0, x.tokensBack ?? 0, p.id === "groq" && minute.length >= GROQ_PER_MIN ? minute[0] + 60_000 : 0, now + 1000) - now);
    }
  }
  return waits.length ? Math.min(...waits) : undefined;
}

/** The models with room for this request, best first. `needed` is the smallest useful packet with its reply. */
export function picksFor(s: Want, needed: number, now = Date.now()): Pick[] {
  const out: Pick[] = [];
  for (const provider of freeProviders()) {
    void refreshCatalogue(provider, now);
    const router = provider.id === "openrouter";
    if (router && (!s.standsAlone || patience(s.surface) < 10_000)) continue;
    if ((rooms.get()[provider.id]?.restUntil ?? 0) > now) continue;
    const used = sent.get()[provider.id];
    if (router && used && (used.recent.filter((t) => now - t < 60_000).length >= ROUTER_PER_MIN || (used.day === utcDay(now) && used.n >= (lists.get().openrouter?.perDay ?? ROUTER_PER_DAY)))) continue;
    for (const model of lists.get()[provider.id]?.models ?? []) {
      if (s.tools && !model.tools) continue;
      const r = rooms.get()[keyOf(provider.id, model.id)] ?? {};
      if ((r.restUntil ?? 0) > now) continue;
      if (r.requestsLeft !== undefined && r.requestsLeft < 2 && (r.requestsBack ?? 0) > now) continue;
      if (!router && (r.recent ?? []).filter((t) => now - t < 60_000).length >= GROQ_PER_MIN) continue;
      if ((r.ms ?? 0) > patience(s.surface)) continue;
      const limit = router ? model.context : r.tokensPerMin ?? ASSUMED_PER_MIN;
      const left = router || r.tokensLeft === undefined || (r.tokensBack ?? 0) <= now ? limit : r.tokensLeft;
      // A tenth is kept back: token counts here are estimates.
      const budget = Math.floor(Math.min(limit, left, model.context) * 0.9);
      if (budget >= needed) out.push({ provider, model, budget });
    }
  }
  return out;
}
export interface Want { standsAlone: boolean; tools: boolean; surface: RequestSignals["surface"] }

// ---------------- The answer ----------------

/** What a free model writes when it can't do it properly. */
export const HAND_OVER = "NEEDS_CHATGPT";

/** Free of "thinking out loud"; null when it isn't an answer to show. */
export function goodAnswer(text: string, stopReason?: string): string | null {
  const t = text.replace(/<think>[\s\S]*?(?:<\/think>|$)/gi, "").trim();
  if (!t || t.includes(HAND_OVER) || stopReason === "max_tokens") return null;
  if (t.length < 500 && /\b(?:i(?:'m| am) (?:unable|not able) to|i (?:can(?:'|’)?t|cannot|don(?:'|’)t have)(?: \w+){0,3} (?:access|browse|check|look up|find|see|real-time|live)|as an ai|my (?:knowledge|training) (?:cutoff|data))\b/i.test(t)) return null;
  // A tool call written as text, or the same line over and over.
  if (/^\s*[{[][\s\S]*"(?:name|arguments|tool)"\s*:/.test(t) || /<\/?(?:tool_call|function)/i.test(t)) return null;
  const lines = t.split("\n").map((l) => l.trim()).filter((l) => l.length > 20);
  if (lines.length > 5 && new Set(lines).size < lines.length / 2) return null;
  return t;
}

// ---------------- For Settings ----------------

export function freeView(now = Date.now()) {
  const ready = freeProviders();
  return {
    on: freeFirstOn(),
    providers: FREE_IDS.map((id) => {
      const p = settings().providers.find((x) => x.id === id);
      const isReady = ready.some((x) => x.id === id);
      if (isReady && p) void refreshCatalogue(p, now);
      const models = lists.get()[id]?.models ?? [];
      const all = rooms.get();
      const whole = all[id];
      const free = models.filter((m) => (all[keyOf(id, m.id)]?.restUntil ?? 0) <= now);
      const resting = (whole?.restUntil ?? 0) > now ? whole : !free.length && models.length ? all[keyOf(id, models[0].id)] : undefined;
      const used = sent.get()[id];
      const state = !isReady ? "Add its free key below and switch it on"
        : !models.length ? (lists.get()[id]?.failedAt ? "Couldn't get its list of models. DanDroid tries again within the hour" : "Getting its list of models")
        : resting ? `Resting: it ${resting.why}` : "Ready";
      return {
        id, label: id === "groq" ? "Groq" : "OpenRouter", ready: isReady && !resting && models.length > 0, state, models: models.length,
        today: used?.day === utcDay(now) ? used.n : 0,
        ...(resting?.restUntil ? { until: new Date(resting.restUntil).toISOString() } : {}),
        ...(id === "openrouter" ? { perDay: lists.get().openrouter?.perDay ?? ROUTER_PER_DAY } : {}),
      };
    }),
  };
}

/** At start-up: have the lists ready before the first request. */
export function startFreeAi() {
  if (freeFirstOn()) for (const p of freeProviders()) void refreshCatalogue(p);
}
