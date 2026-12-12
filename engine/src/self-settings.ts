/**
 * Settings DanDroid changes for you when you ask in chat ("quiet hours from 10pm to 6:30", "don't read replies
 * aloud", "check in every half hour"), so you never have to find them yourself. The Settings screen still shows them.
 *
 * Each setting has a plain name, how to read it, how to set it (with the same checks the Settings screen uses), and
 * whether a change LOOSENS a safety limit. Loosening (more automatic actions, a bigger AI budget, an action going
 * from "ask" to automatic, turning off "Local AI only") is flagged so the tool asks you once before doing it;
 * everything else happens straight away. Every change is written to the "What I did" log with how to undo it.
 * Keys, passwords, accounts and spending are not here and can't be changed this way.
 */
import { settings, updateSettings, speechPrefs } from "./settings.ts";
import { ACTION_KINDS, policy, savePolicy, type ActionKind } from "./proactive/policy.ts";
import { emit } from "./events.ts";
import { logAction } from "./process-log.ts";

type Value = string | number | boolean | null;
interface SettingDef {
  label: string;
  /** What values look like, for the AI and the list. */
  values: string;
  get: () => Value;
  set: (v: string) => void;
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
  read_replies: {
    label: "Read replies aloud",
    values: "voice (only when you spoke) / always / never",
    get: () => settings().voice.readReplies,
    set: (v) => updateSettings((s) => void (s.voice.readReplies = pick(v, ["voice", "always", "never"] as const))),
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
  local_only: {
    label: "Local AI only (everyday help uses only the phone's own AI)",
    values: "on / off",
    get: () => Boolean(settings().policy?.localOnly),
    set: (v) => updateSettings((s) => void (s.policy = { ...(s.policy ?? {}), localOnly: onOff(v) })),
    loosens: (b, a) => (b === true && !onOff(a) ? "Turn off Local AI only (online AIs may be used again)" : null),
  },
  tool_gateway: {
    label: "One-tool gateway (local = the phone's AI reaches every tool through one tool; all = every bot does; off)",
    values: "local / all / off",
    get: () => settings().gateway ?? "local",
    set: (v) => {
      const m = String(v).trim().toLowerCase();
      if (m !== "local" && m !== "all" && m !== "off") throw new Error("Use local, all or off.");
      updateSettings((s) => void (s.gateway = m));
    },
  },
  phone_model_first: {
    label: "Try the phone's own AI first for simple requests",
    values: "on / off",
    get: () => settings().localFirst?.on !== false,
    set: (v) => updateSettings((s) => void (s.localFirst = { ...(s.localFirst ?? {}), on: onOff(v) })),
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
export function changeSelfSetting(name: string, value: string, by = "DanDroid") {
  const d = SELF_SETTINGS[name];
  if (!d) throw new Error(`There's no setting called "${name}". Use list to see them.`);
  const before = d.get();
  d.set(String(value));
  const after = d.get();
  emit("settings.changed", {});
  logAction({ who: "dandroid", by, what: `Changed a setting: ${d.label}`, why: "You asked in chat", tools: ["Settings"], outcome: "done", detail: `${String(before)} → ${String(after)} (to undo, ask to set ${name} back to ${String(before)})` });
  return { name, label: d.label, before, after };
}
