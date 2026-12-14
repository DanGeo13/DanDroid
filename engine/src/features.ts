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
  "mastra.responseCache": { available: true, label: "Reuse identical answers", note: "An identical request (same AI, model, instructions, chat and tools) within the time limit reuses the earlier answer. Only answers that ran no actions are reused." },
  "mastra.toolSearch": { available: false, label: "Load tool details on demand", note: "Planned. DanDroid already sends only the tools a routine needs, with shortened descriptions." },
  "compress.paritok": { available: false, label: "Compress requests (Paritok)", note: "Paritok is a Python proxy with its own AI model, so it can't run inside the phone engine. Its history summary and tool trimming are already in DanDroid." },
  "compress.tzero": { available: false, label: "Code-context compression", note: "No such project was found. DanDroid doesn't read code on the phone." },
  "compress.contextGuru": { available: true, label: "Shrink old tool output", note: "In earlier turns, a tool result repeated by a later identical call is replaced by a pointer, and very long results are shortened. The saved chat is unchanged; only what's sent is smaller." },
  "compress.layerCache": { available: true, label: "Prompt caching (Claude API)", note: "Marks the instructions, tool list and chat so Claude's API bills repeated parts at about a tenth of the price. Applies to the Claude API key only; ChatGPT/OpenAI cache automatically." },
  "router.llmRouter": { available: false, label: "Cheapest capable model", note: "Already in DanDroid: set a bot's model to Smart (Settings → AI)." },
  "shell.snip": { available: false, label: "Shell output filter (snip)", note: "DanDroid has no shell-command tool on the phone, so there is no shell output to filter." },
  "shell.rtk": { available: false, label: "Shell output filter (rtk)", note: "DanDroid has no shell-command tool on the phone, so there is no shell output to filter." },
  "local.bocconcini": { available: false, label: "Honest local context window", note: "Phase 6 (offline AI)." },
  "local.beeLlama": { available: false, label: "BeeLlama.cpp local model", note: "DanDroid's on-phone model uses upstream llama.cpp (Settings → AI → On-phone model). BeeLlama's KV-cache changes can be compared once it runs on the phone." },
  "proactive.openDuet": { available: false, label: "While-you're-away mode (OpenDuet)", note: "OpenDuet is a CopilotKit app that needs CopilotKit's hosted service for memory, so it isn't self-hosted. The same idea is covered by Automations + Check-ins: work queues up while you're away and waits for your OK." },
  "proactive.codo": { available: true, label: "Automation guard rails + new triggers", note: "Everything DanDroid starts by itself follows your consent settings, a daily action limit, quiet hours and a daily AI budget, and every decision is logged. Also switches on webhook and new-file triggers for workflows." },
  "proactive.heartbeats": { available: true, label: "Check-ins", note: "Every 15 minutes (changeable), without using AI: new unread mail, events in the next hour, automations that failed, and things waiting on you for over a day. One summary, only when something is new; failed routines get a \"Run it again?\" card." },
  "proactive.gaia": { available: false, label: "Broad app connectors (GAIA)", note: "GAIA is a large server platform, not something that runs inside the phone engine. DanDroid's connected apps cover this. A wake word would need an app (APK) update." },
  "memory.eidetic": { available: true, label: "Layered memory", note: "Sends only a small capped memory block with each message (max 500 tokens) instead of all your notes; bots search the rest when they need it." },
  "memory.cognee": { available: false, label: "Relational memory", note: "Cognee is a Python service that needs an AI to build its graph. Layered memory already keeps a connections graph on the phone (memory_link, memory_deep)." },
  "memory.gbrain": { available: true, label: "Markdown memory with history", note: "Keeps MEMORY.md and a dated copy each time memory changes, so you can see what changed. Git isn't on the phone; the copies are plain files you can put in Git on a computer." },
  "memory.mcpService": { available: true, label: "Shared memory for your other devices", note: "Lets AI apps on your paired devices (through MCP) search and add to shared memory (not each bot's private notes)." },
  "memory.lettaCoreBlock": { available: true, label: "Pinned core memory", note: "A small block (about you, active projects, open loops, recent decisions) sent with every message; you and the bots can edit it. Shares the 500-token cap." },
  "ui.nebula": { available: true, label: "Approvals, Memory and Usage screens", note: "Adds Approvals (everything waiting for your OK), Memory (what your bots remember) and Usage (AI use and limits) to More. Automations is always in More." },
  "ui.pant": { available: true, label: "Swipe and pull gestures", note: "On those screens: swipe right to approve or left to reject, pull down to refresh, drag panels down to close. Buttons always work too." },
  "agent.adkHybrid": { available: false, label: "Hybrid cloud/local agents", note: "Phase 5." },
  "agent.koog": { available: false, label: "Agent state restore", note: "Phase 5." },
  "agent.workList": { available: true, label: "Work list", note: "Give one of your bots a task from the Jobs screen and follow it: waiting, running, needs you, finished. Each task runs on its own, keeps the bot's permissions and approvals, can be stopped without stopping the others, and is never re-run by itself after a restart." },
  "decisions.compare": { available: true, label: "Compare options", note: "Bots can compare a few options for you (a phone, a plan, a holiday) against your budget and what matters to you, and show the working: plain arithmetic in whole cents, no AI scoring. It never buys or pays for anything." },
  "decisions.paydayBudget": { available: true, label: "Compare options: use Payday", note: "When you ask a bot to compare options \"within what I can afford\", it can use the money Payday shows as spare each pay as the budget. Only four totals are shared with the AI (pay, bills, one-offs and savings set aside, and what's left), never bill names or dates. Needs Compare options on." },
  "decisions.checkinMail": { available: true, label: "Decisions: sort check-in mail", note: "With Decision Intelligence on and a Decision model chosen, check-ins ask the on-phone Decision model whether each new email should interrupt you now, wait for the summary, or just be kept quietly. Advisory mode only labels them; Assisted and Proactive put urgent ones first and leave the quiet ones out (counted). Only the sender and subject are used, on the phone. If the model isn't ready, is unsure or takes over 30 seconds, the check-in is unchanged." },
  "decisions.replyDesk": { available: true, label: "Decisions: second opinion on replies", note: "With Decision Intelligence on and a Decision model chosen, Reply Desk asks the on-phone Decision model whether a message needs a reply when its own word rules are only guessing (a question, a mention, or nothing clear). Advisory mode only shows the opinion on the card; Assisted and Proactive can move the message between \"needs a reply\" and \"other\". Firm rules (automated senders, group chats, urgent or serious messages) are never changed. If the model isn't ready, is unsure or takes over 30 seconds, nothing changes." },
  "decisions.prep": { available: true, label: "Decisions: events that need preparation", note: "With Decision Intelligence on and a Decision model chosen, the Morning Brief asks the on-phone Decision model which of today's events need preparation (materials, notes, planning) and marks them. Only the event title, time and calendar name are used. A label only: nothing is created or changed. If the model isn't ready, is unsure or takes over 30 seconds, the brief is unchanged." },
  "decisions.unusualSpending": { available: true, label: "Decisions: spending worth a look", note: "With Decision Intelligence on and a Decision model chosen, new purchases from your imported transactions are checked: plain code flags likely duplicates (same amount, same place, within 3 days) and works out your usual amount at each place; the on-phone Decision model judges whether a purchase looks unusual. You get one low-priority notification listing them. Only the place, category, amount, date and those plain-code facts are used, never account numbers. Nothing is changed or reported." },
  "decisions.travel": { available: true, label: "Decisions: traffic that matters", note: "With Decision Intelligence on and a Decision model chosen, a new traffic incident on your route after the leave alert that adds less than 10 minutes (or has no delay estimate, like a closure) is checked by the on-phone Decision model, which decides whether it matters for this trip. Incidents adding 10+ minutes still alert as before, and there is still at most one extra alert per trip. Advisory sends it quietly; Assisted and Proactive at normal priority." },
  "decisions.conversations": { available: true, label: "Decisions: loose ends and things to remember", note: "With Decision Intelligence on and a Decision model chosen, each message you type in a chat is checked by the on-phone Decision model: does it sound like something you plan to do, or something worth remembering? If so, a small suggestion appears under your message. Nothing is saved unless you tap Save. Messages that look like passwords, codes, card or account numbers, links or keys are never checked." },
  "prowlarr.builtin": { available: true, label: "Prowlarr inside DanDroid (experiment)", note: "Downloads the official Prowlarr (GPL-3.0, about 100 MB) and its Linux system libraries when you tap Install, and runs it in the background, only reachable from this phone. Manage its indexers in More → Indexers and save them to your list. Prowlarr isn't made for Android, so it may not start on every phone." },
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
