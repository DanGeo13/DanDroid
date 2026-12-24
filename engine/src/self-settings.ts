/**
 * Settings DanDroid changes for you when you ask in chat ("quiet hours from 10pm to 6:30", "don't read replies
 * aloud", "turn on check-ins"), so you never have to find them yourself. The Settings screen still shows them. Every
 * optional feature (features.ts) is here under its own name, so a new one can be switched on by asking from day one.
 *
 * Each setting has a plain name, how to read it, how to set it (with the same checks the Settings screen uses), and
 * whether a change LOOSENS a safety limit or shares more (more automatic actions, a bigger AI budget, an action going
 * from "ask" to automatic, text going to an online AI). That is flagged, so the bot tells you what it means;
 * the change itself happens straight away. Only your own message can change a setting: a routine or an automatic run can't. Every change is written to the "What I did" log with how to undo it.
 * Keys, passwords, accounts and spending are not here and can't be changed this way.
 */
import { setTaking, taking } from "./asked-of-me.ts";
import { settings, updateSettings, speechPrefs } from "./settings.ts";
import { ACTION_KINDS, policy, savePolicy, type ActionKind } from "./proactive/policy.ts";
import { emit } from "./events.ts";
import { logAction } from "./process-log.ts";
import { FEATURES, feature, setFeature, type FeatureName } from "./features.ts";
import { briefSettings, saveBriefSettings, type BriefPrefs } from "./brief.ts";
import { journeySettings, saveJourneySettings } from "./journeys.ts";
import { setWeatherEnabled, weatherView } from "./weather.ts";
import { callSettings, saveCallSettings } from "./calls.ts";
import { audioSettings, saveAudioSettings } from "./audio-overview.ts";
import { decisionPrefs, saveDecisionPrefs } from "./decision/manager.ts";
import * as museWatch from "./muse-watch.ts";
import { ASSISTANTS, ASSISTANT_IDS, learnsFrom, setLearnsFrom } from "./assistants.ts";

type Value = string | number | boolean | null;
interface SettingDef {
  label: string;
  /** What values look like, for the AI and the list. */
  values: string;
  get: () => Value;
  set: (v: string) => unknown;
  /** A short reason when changing from `before` to `after` loosens a safety limit (needs one OK). */
  loosens?: (before: Value, after: string) => string | null;
}

const onOff = (v: string) => {
  const t = v.trim().toLowerCase();
  if (["on", "true", "yes", "1"].includes(t)) return true;
  if (["off", "false", "no", "0"].includes(t)) return false;
  throw new Error('Use "on" or "off".');
};
const HM = /^([01]?\d|2[0-3]):([0-5]\d)$/;
const hm = (t: string) => {
  const m = t.trim().match(HM);
  if (!m) throw new Error(`"${t}" isn't a time like 22:00.`);
  return `${m[1].padStart(2, "0")}:${m[2]}`;
};
const pick = <T extends string>(v: string, allowed: readonly T[]): T => {
  const t = v.trim().toLowerCase() as T;
  if (!allowed.includes(t)) throw new Error(`Choose one of: ${allowed.join(", ")}.`);
  return t;
};
const num = (v: string) => {
  const n = Number(String(v).replace(/[, _]/g, ""));
  if (!Number.isFinite(n)) throw new Error(`"${v}" isn't a number.`);
  return n;
};
const speech = (patch: Record<string, unknown>) => updateSettings((s) => void (s.voice.speech = { ...(s.voice.speech ?? {}), ...patch }));

export const SELF_SETTINGS: Record<string, SettingDef> = {
  quiet_hours: {
    label: "Quiet hours (automatic actions and check-ins wait until they end)",
    values: '"22:00-06:30" or "off"',
    get: () => (settings().quietHours ? `${settings().quietHours!.start}-${settings().quietHours!.end}` : "off"),
    set: (v) => {
      if (v.trim().toLowerCase() === "off") return updateSettings((s) => void (s.quietHours = null));
      const [a, b] = v.split(/\s*(?:-|–|to)\s*/i);
      if (!a || !b) throw new Error('Give a start and end, like "22:00-06:30".');
      const q = { start: hm(a), end: hm(b) };
      if (q.start === q.end) throw new Error("Start and end can't be the same time.");
      updateSettings((s) => void (s.quietHours = q));
    },
  },
  notify_updates: {
    label: "Also put updates (brief ready, routine results) on the phone, silently",
    values: "on / off",
    get: () => Boolean(settings().notifyUpdates),
    set: (v) => updateSettings((s) => void (s.notifyUpdates = onOff(v))),
  },
  free_ai_first: {
    label: "Use Groq's and OpenRouter's free models for everyday requests, to save the ChatGPT allowance",
    values: "on / off",
    get: () => settings().freeFirst !== false,
    set: (v) => updateSettings((s) => void (s.freeFirst = onOff(v))),
  },
  several_at_once: {
    label: "Start a new request straight away while another is still being worked on",
    values: "on / off",
    get: () => settings().sideBySide !== false,
    set: (v) => updateSettings((s) => void (s.sideBySide = onOff(v))),
  },
  read_replies: {
    label: "Read replies aloud",
    values: "voice (only when you spoke) / always / never",
    get: () => settings().voice.readReplies,
    set: (v) => updateSettings((s) => void (s.voice.readReplies = pick(v, ["voice", "always", "never"] as const))),
  },
  spoken_updates: {
    label: "Say what needs the person in their earbuds (approvals, questions, finished requests, reminders), when they're not on a call",
    values: "on / off",
    get: () => settings().voice.updates?.on !== false,
    set: (v) => updateSettings((s) => void (s.voice.updates = { ...s.voice.updates, on: onOff(v) })),
  },
  speech_rate: {
    label: "Speaking speed",
    values: "0.5 to 2 (1 = normal)",
    get: () => settings().voice.rate,
    set: (v) => {
      const n = num(v);
      if (n < 0.5 || n > 2) throw new Error("Speaking speed must be between 0.5 and 2.");
      updateSettings((s) => void (s.voice.rate = Math.round(n * 100) / 100));
    },
  },
  natural_conversation: {
    label: "Natural conversation in calls (spoken style, reply length by what you said)",
    values: "on / off",
    get: () => speechPrefs().naturalConversation,
    set: (v) => speech({ naturalConversation: onOff(v) }),
  },
  reply_length: {
    label: "How long spoken replies are",
    values: "brief / adaptive / detailed",
    get: () => speechPrefs().responseLength,
    set: (v) => speech({ responseLength: pick(v, ["brief", "adaptive", "detailed"] as const) }),
  },
  checkin_minutes: {
    label: "How often check-ins look for new things (minutes)",
    values: "5 to 240",
    get: () => policy().heartbeatMinutes,
    set: (v) => void savePolicy({ heartbeatMinutes: num(v) }),
  },
  daily_action_limit: {
    label: "Most actions DanDroid takes on its own per day",
    values: "1 to 500",
    get: () => policy().dailyActionLimit,
    set: (v) => void savePolicy({ dailyActionLimit: num(v) }),
    loosens: (b, a) => (num(a) > Number(b) ? `Raise the daily limit on automatic actions from ${b} to ${num(a)}` : null),
  },
  daily_ai_budget: {
    label: "Daily AI budget for automatic runs (tokens, paid-key runs only)",
    values: "1000 to 50000000",
    get: () => policy().dailyTokenBudget,
    set: (v) => void savePolicy({ dailyTokenBudget: num(v) }),
    loosens: (b, a) => (num(a) > Number(b) ? `Raise the daily AI budget for automatic runs from ${b} to ${num(a)} tokens` : null),
  },
  tool_gateway: {
    label: "One-tool gateway for all API bots",
    values: "all / off",
    get: () => settings().gateway ?? "off",
    set: (v) => {
      const m = String(v).trim().toLowerCase();
      if (m !== "all" && m !== "off") throw new Error("Use all or off.");
      updateSettings((s) => void (s.gateway = m));
    },
  },
  share_chats_across_bots: {
    label: "Bots can see each other's chats (one conversation across bots)",
    values: "on / off",
    get: () => settings().sharedContext?.acrossBots !== false,
    set: (v) => updateSettings((s) => void (s.sharedContext = { ...(s.sharedContext ?? {}), acrossBots: onOff(v) })),
  },
};
// One setting per kind of automatic action: auto / ask / never.
for (const [kind, info] of Object.entries(ACTION_KINDS)) {
  SELF_SETTINGS[`consent_${kind.replace(/-/g, "_")}`] = {
    label: `When DanDroid would "${info.label.toLowerCase()}" on its own`,
    values: info.canAuto ? "auto / ask / never" : "ask / never (this one always asks first)",
    get: () => policy().consent[kind as ActionKind] ?? info.default,
    set: (v) => void savePolicy({ consent: { [kind]: pick(v, ["auto", "ask", "never"] as const) } }),
    loosens: (b, a) => {
      const order = { never: 0, ask: 1, auto: 2 } as const;
      const after = a.trim().toLowerCase() as keyof typeof order;
      return order[after] > order[b as keyof typeof order] ? `Let DanDroid "${info.label.toLowerCase()}" ${after === "auto" ? "without asking" : "after asking"} (was: ${b})` : null;
    },
  };
}


// ---------------- Voice, calls, brief, journeys and other screens' switches ----------------

const SPEECH_SWITCHES = {
  natural: "Phrase-by-phrase natural speech",
  reactions: 'Short listening sounds ("mm-hmm")',
  smartWaiting: "Calls: wait when you pause mid-thought",
  interruptByVoice: "Calls: interrupt just by talking",
  holdByVoice: 'Calls: "hold on a sec" by voice',
  delegate: "Calls: keep working on slow jobs while you talk",
  humanStyle: "Warm, direct writing and speaking style",
  emotionalDelivery: "Calls: warm, gentle or curious tones",
  naturalPauses: "Calls: short silences between phrases",
} as const;
for (const [key, label] of Object.entries(SPEECH_SWITCHES) as [keyof typeof SPEECH_SWITCHES, string][]) {
  SELF_SETTINGS[`speech_${key.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`)}`] = { label, values: "on / off", get: () => speechPrefs()[key], set: (v) => speech({ [key]: onOff(v) }) };
}
const briefPref = (patch: Partial<BriefPrefs>) => void saveBriefSettings({ prefs: patch });
Object.assign(SELF_SETTINGS, {
  speech_pause: { label: "Calls: the pause before answering", values: "quick / normal / relaxed", get: () => speechPrefs().beat, set: (v) => speech({ beat: pick(v, ["quick", "normal", "relaxed"] as const) }) },
  todos_from_messages: { label: "Tasks: suggest jobs people ask for in messages and emails", values: "on / off", get: () => taking(), set: (v) => setTaking(onOff(v)) },
  speech_breaths: { label: "Soft breaths between sentences when speaking", values: "on / off", get: () => speechPrefs().breaths, set: (v) => speech({ breaths: onOff(v) }) },
  speech_pace_variety: { label: "How much the speaking pace moves about inside a sentence", values: "even / natural / lively", get: () => speechPrefs().paceVariety, set: (v) => speech({ paceVariety: pick(v, ["even", "natural", "lively"] as const) }) },
  speech_expressiveness: { label: "Calls: how strong tones are", values: "subtle / balanced / expressive", get: () => speechPrefs().expressiveness, set: (v) => speech({ expressiveness: pick(v, ["subtle", "balanced", "expressive"] as const) }) },
  assistant_speaks: { label: "The phone's assistant pop-up reads its answers aloud", values: "on / off", get: () => settings().assistant.speak, set: (v) => updateSettings((s) => void (s.assistant.speak = onOff(v))) },
  calls: { label: "DanDroid may phone you", values: "on / off", get: () => callSettings().enabled, set: (v) => void saveCallSettings({ enabled: onOff(v) }) },
  brief_waiting_and_working: { label: "Morning Brief: show what's waiting on your OK and what DanDroid is working on", values: "on / off", get: () => briefSettings().prefs.progress, set: (v) => briefPref({ progress: onOff(v) }) },
  brief_goals: { label: "Morning Brief: show progress on your goals", values: "monday / daily / off", get: () => briefSettings().prefs.goals, set: (v) => briefPref({ goals: pick(v, ["monday", "daily", "off"] as const) }) },
  brief_events: { label: "Morning Brief: suggest events to add to your calendar", values: "propose / never", get: () => briefSettings().prefs.eventCreation, set: (v) => briefPref({ eventCreation: pick(v, ["propose", "never"] as const) }) },
  brief_holidays: { label: "Morning Brief in the school holidays", values: "short / skip", get: () => briefSettings().prefs.holidays, set: (v) => briefPref({ holidays: pick(v, ["short", "skip"] as const) }) },
  journey_alerts: { label: "Tell you when it's time to leave, and about delays", values: "on / off", get: () => journeySettings().alerts, set: (v) => saveJourneySettings({ alerts: onOff(v) }) },
  journey_sound: { label: 'Play a sound for "leave now"', values: "on / off", get: () => journeySettings().sound, set: (v) => saveJourneySettings({ sound: onOff(v) }) },
  weather_warnings: { label: "Weather warnings for your places and plans", values: "on / off", get: () => weatherView().enabled, set: (v) => void setWeatherEnabled(onOff(v)) },
  audio_overviews: { label: "Audio overviews (the podcast version of your brief)", values: "on / off", get: () => audioSettings().enabled, set: (v) => void saveAudioSettings({ enabled: onOff(v) }) },
  learn_from_assistants: { label: "Once a day, learn from the notifications of your other assistants (Muse, Duet, Dots) and do the safe, read-only things they do", values: "on / off", get: () => museWatch.status().enabled, set: (v) => void museWatch.setEnabled(onOff(v)) },
  decision_intelligence: {
    label: "Decision Intelligence (how much DanDroid weighs up for you)",
    values: "disabled / advisory (suggestions only) / assisted / proactive",
    get: () => decisionPrefs().mode,
    set: (v) => void saveDecisionPrefs({ mode: pick(v, ["disabled", "advisory", "assisted", "proactive"] as const) }),
    loosens: (b, a) => {
      const order = ["disabled", "advisory", "assisted", "proactive"];
      const n = order.indexOf(a.trim().toLowerCase());
      return n >= 2 && n > order.indexOf(String(b)) ? `Let Decision Intelligence do more by itself (${order[n]}, was: ${b})` : null;
    },
  },
} satisfies Record<string, SettingDef>);

for (const id of ASSISTANT_IDS) {
  const { name } = ASSISTANTS[id];
  SELF_SETTINGS[`learn_from_${id}`] = { label: `Learn from ${name}${id === "dots" ? " (the ChatGPT app)" : ""}: off also stops reading its notifications`, values: "on / off", get: () => learnsFrom(id), set: (v) => setLearnsFrom(id, onOff(v)) };
}

// ---------------- Optional features (features.ts), each under its own name ----------------

/** What turning one on (or off) means for privacy or safety, for the ones where it does. */
const FEATURE_CONCERN: Partial<Record<FeatureName, { on?: string; off?: string }>> = {
  "proactive.codo": { off: "Turn off the guard rails: automatic actions no longer follow the daily limit, budget and consent settings" },
  "memory.mcpService": { on: "Let AI apps on your paired devices search and add to shared memory" },
  "decisions.paydayBudget": { on: "Share four Payday totals with the AI when it compares options within what you can afford" },
  "offers.email": { on: "Send up to 5 emails a day, with your event titles and times for four weeks, to your main bot's AI to prepare steps for you" },
  "prowlarr.builtin": { on: "Allow installing Prowlarr, which downloads other programs when you tap Install" },
};
for (const name of Object.keys(FEATURES) as FeatureName[]) {
  const info = FEATURES[name];
  if (!info.available) continue;
  SELF_SETTINGS[name] = {
    label: `${info.label}: ${info.note}`,
    values: "on / off",
    get: () => feature(name),
    set: (v) => void setFeature(name, onOff(v)),
    loosens: (b, a) => {
      const on = onOff(a);
      if (on === b) return null;
      const sends = on && name.startsWith("decisions.") && /ChatGPT \(quick\) receives? (.+?)\. /.exec(info.note)?.[1];
      return FEATURE_CONCERN[name]?.[on ? "on" : "off"] ?? (sends ? `With "${info.label}" on, ChatGPT may be sent ${sends}` : null);
    },
  };
}

/** All of them, with their current values. */
export function listSelfSettings() {
  return Object.entries(SELF_SETTINGS).map(([name, d]) => ({ name, label: d.label, values: d.values, value: d.get() }));
}

/** Why changing `name` to `value` needs one OK (it loosens a safety limit), or null. */
export function loosening(name: string, value: string): string | null {
  const d = SELF_SETTINGS[name];
  if (!d?.loosens) return null;
  try {
    return d.loosens(d.get(), value);
  } catch {
    return null;
  }
}

/** Changes one setting. Returns before/after for the reply and the log. Throws a plain reason when the value is wrong. */
export async function changeSelfSetting(name: string, value: string, by = "DanDroid") {
  const d = SELF_SETTINGS[name];
  if (!d) throw new Error(`There's no setting called "${name}". Use list to see them.`);
  const before = d.get();
  await d.set(String(value));
  const after = d.get();
  emit("settings.changed", {});
  // A feature's label carries its description after the colon for the AI; the log and the reply need only its name.
  const label = name in FEATURES ? FEATURES[name as FeatureName].label : d.label;
  logAction({ who: "dandroid", by, what: `Changed a setting: ${label}`, why: "You asked in chat", tools: ["Settings"], outcome: "done", detail: `${String(before)} → ${String(after)} (to undo, ask to set ${name} back to ${String(before)})` });
  return { name, label, before, after };
}
