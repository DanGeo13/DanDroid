import { collection } from "./store.ts";

/**
 * Feature flags for the update plan. The single source of truth: every flag is OFF unless the person turns it on.
 * Flags for work that isn't built yet are listed (so the plan's names are fixed) but can't be turned on.
 * The usage ledger is not a flag: it is always on and only records numbers.
 */
export interface FeatureInfo {
  /** Can it be turned on in this version? */
  available: boolean;
  label: string;
  /** Why it can't be turned on, or what it does. */
  note: string;
}

export const FEATURES = {
  "mastra.responseCache": { available: true, label: "Reuse identical answers", note: "An identical request (same AI, model, instructions, chat and tools) within the time limit reuses the earlier answer. Only answers that ran no actions are reused. Built into DanDroid (DanDroid doesn't use Mastra)." },
  "mastra.toolSearch": { available: false, label: "Load tool details on demand", note: "Planned. DanDroid already sends only the tools a routine needs, with shortened descriptions." },
  "compress.paritok": { available: false, label: "Compress requests (Paritok)", note: "Paritok is a Python proxy with its own AI model, so it can't run inside the phone engine. Its history summary and tool trimming are already in DanDroid." },
  "compress.tzero": { available: false, label: "Code-context compression", note: "No such project was found. DanDroid doesn't read code on the phone." },
  "compress.contextGuru": { available: true, label: "Shrink old tool output", note: "In earlier turns, a tool result repeated by a later identical call is replaced by a pointer, and very long results are shortened. The saved chat is unchanged; only what's sent is smaller." },
  "compress.layerCache": { available: true, label: "Prompt caching (Claude API)", note: "Marks the instructions, tool list and chat so Claude's API bills repeated parts at about a tenth of the price. Applies to the Claude API key only; ChatGPT/OpenAI cache automatically." },
  "router.llmRouter": { available: false, label: "Cheapest capable model", note: "Already in DanDroid: set a bot's model to Smart (Settings → AI)." },
  "shell.snip": { available: false, label: "Shell output filter (snip)", note: "DanDroid has no shell-command tool on the phone, so there is no shell output to filter." },
  "shell.rtk": { available: false, label: "Shell output filter (rtk)", note: "DanDroid has no shell-command tool on the phone, so there is no shell output to filter." },
  "local.bocconcini": { available: false, label: "Honest local context window", note: "Phase 6 (offline AI)." },
  "local.beeLlama": { available: false, label: "BeeLlama.cpp local model", note: "Phase 6: DanDroid has no local model build yet." },
  "proactive.openDuet": { available: false, label: "While-you're-away mode (OpenDuet)", note: "OpenDuet is a CopilotKit app that needs CopilotKit's hosted service for memory, so it isn't self-hosted. The same idea is covered by Automations + Check-ins: work queues up while you're away and waits for your OK." },
  "proactive.codo": { available: true, label: "Automation guard rails + new triggers", note: "Everything DanDroid starts by itself follows your consent settings, a daily action limit, quiet hours and a daily AI budget, and every decision is logged. Also switches on webhook and new-file triggers for workflows." },
  "proactive.heartbeats": { available: true, label: "Check-ins", note: "Every 15 minutes (changeable), without using AI: new unread mail, events in the next hour, automations that failed, and things waiting on you for over a day. One summary, only when something is new; failed routines get a \"Run it again?\" card." },
  "proactive.gaia": { available: false, label: "Broad app connectors (GAIA)", note: "GAIA is a large server platform, not something that runs inside the phone engine. DanDroid's connected apps cover this. A wake word would need an app (APK) update." },
  "memory.eidetic": { available: false, label: "Layered memory", note: "Phase 3." },
  "memory.cognee": { available: false, label: "Relational memory", note: "Phase 3." },
  "memory.gbrain": { available: false, label: "Git-backed memory", note: "Phase 3." },
  "memory.mcpService": { available: false, label: "Shared memory over MCP", note: "Phase 3." },
  "memory.lettaCoreBlock": { available: false, label: "Pinned core memory block", note: "Phase 3." },
  "ui.nebula": { available: false, label: "New UI components", note: "Phase 4." },
  "ui.pant": { available: false, label: "Mobile UI components", note: "Phase 4." },
  "agent.adkHybrid": { available: false, label: "Hybrid cloud/local agents", note: "Phase 5." },
  "agent.koog": { available: false, label: "Agent state restore", note: "Phase 5." },
  "marketplace.slim": { available: false, label: "Skills marketplace (slim)", note: "Phase 7." },
} satisfies Record<string, FeatureInfo>;

export type FeatureName = keyof typeof FEATURES;

export interface FeatureState {
  flags: Partial<Record<FeatureName, boolean>>;
  /** How long a reused answer stays valid (mastra.cacheTTLSeconds). */
  cacheTTLSeconds: number;
}
export const DEFAULT_TTL = 300;
const store = collection<FeatureState>("features", { flags: {}, cacheTTLSeconds: DEFAULT_TTL });

/** On only if the person turned it on AND it's built in this version. */
export function feature(name: FeatureName): boolean {
  return FEATURES[name].available && store.get().flags[name] === true;
}
export const cacheTTLSeconds = () => {
  const n = Number(store.get().cacheTTLSeconds);
  return Number.isFinite(n) && n >= 10 && n <= 86_400 ? n : DEFAULT_TTL;
};

export function listFeatures() {
  return {
    cacheTTLSeconds: cacheTTLSeconds(),
    features: (Object.keys(FEATURES) as FeatureName[]).map((name) => ({ name, ...FEATURES[name], on: feature(name) })),
  };
}

export function setFeature(name: string, on: boolean) {
  if (!(name in FEATURES)) throw new Error(`Unknown feature "${name}".`);
  const info = FEATURES[name as FeatureName];
  if (on && !info.available) throw new Error(`${info.label} can't be turned on yet: ${info.note}`);
  store.update((s) => void (s.flags[name as FeatureName] = on === true));
  return listFeatures();
}

export function setCacheTTL(seconds: number) {
  const n = Math.round(Number(seconds));
  if (!Number.isFinite(n) || n < 10 || n > 86_400) throw new Error("The time limit must be between 10 seconds and 24 hours.");
  store.update((s) => void (s.cacheTTLSeconds = n));
  return listFeatures();
}

/** Back to how DanDroid worked before the update plan (support / rollback). */
export function disableAllFeatures() {
  store.set({ flags: {}, cacheTTLSeconds: DEFAULT_TTL });
  return listFeatures();
}
