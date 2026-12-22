import { collection } from "./store.ts";

/**
 * Feature flags for the update plan. The single source of truth: every flag is OFF unless the person turns it on.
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
  "compress.contextGuru": { available: true, label: "Shrink old tool output", note: "In earlier turns, a tool result repeated by a later identical call is replaced by a pointer, and very long results are shortened. The saved chat is unchanged; only what's sent is smaller." },
  "compress.layerCache": { available: true, label: "Prompt caching (Claude API)", note: "Marks the instructions, tool list and chat so Claude's API bills repeated parts at about a tenth of the price. Applies to the Claude API key only; ChatGPT/OpenAI cache automatically." },
  "proactive.codo": { available: true, label: "Automation guard rails + new triggers", note: "Everything DanDroid starts by itself follows your consent settings, a daily action limit, quiet hours and a daily AI budget, and every decision is logged. Also switches on webhook and new-file triggers for workflows." },
  "proactive.heartbeats": { available: true, label: "Check-ins", note: "Every 15 minutes (changeable), without using AI: new unread mail, events in the next hour, automations that failed, and things waiting on you for over a day. One summary, only when something is new; failed routines get a \"Run it again?\" card." },
  "memory.eidetic": { available: true, label: "Layered memory", note: "Sends only a small capped memory block with each message (max 500 tokens) instead of all your notes; bots search the rest when they need it." },
  "memory.gbrain": { available: true, label: "Markdown memory with history", note: "Keeps MEMORY.md and a dated copy each time memory changes, so you can see what changed. Git isn't on the phone; the copies are plain files you can put in Git on a computer." },
  "memory.mcpService": { available: true, label: "Shared memory for your other devices", note: "Lets AI apps on your paired devices (through MCP) search and add to shared memory (not each bot's private notes)." },
  "memory.lettaCoreBlock": { available: true, label: "Pinned core memory", note: "A small block (about you, active projects, open loops, recent decisions) sent with every message; you and the bots can edit it. Shares the 500-token cap." },
  "ui.nebula": { available: true, label: "Approvals and Usage screens", note: "Adds Approvals to For you, and Usage to Yours → Settings. Memory is always in Yours → Saved and memory, and Automations in Yours → Goals and routines." },
  "ui.pant": { available: true, label: "Swipe and pull gestures", note: "On those screens: swipe right to approve or left to reject, pull down to refresh, drag panels down to close. Buttons always work too." },
  "offers.email": { available: true, label: "Step-by-step offers from email", note: "When a new email asks something of you, your main bot prepares a card with what it found and the steps to deal with it. Nothing is sent or added until you tap each step. At most 5 emails a day: the sender, subject and text, and your event titles and times for the next four weeks, go to your main bot's AI." },
  "agent.workList": { available: true, label: "Work list", note: "Give one of your bots a task from the Jobs screen and follow it: waiting, running, needs you, finished. Each task runs on its own, keeps the bot's permissions and approvals, and can be stopped without stopping the others. A job that has to wait for something can check again by itself, using AI each time, within your limits for automatic work. A one-off task cut off by a restart is never re-run by itself." },
  "decisions.compare": { available: true, label: "Compare options", note: "Bots can compare a few options for you (a phone, a plan, a holiday) against your budget and what matters to you, and show the working: plain arithmetic in whole cents, no AI scoring. It never buys or pays for anything." },
  "decisions.paydayBudget": { available: true, label: "Compare options: use Payday", note: "When you ask a bot to compare options \"within what I can afford\", it can use the money Payday shows as spare each pay as the budget. Only four totals are shared with the AI (pay, bills, one-offs and savings set aside, and what's left), never bill names or dates. Needs Compare options on." },
  "decisions.checkinMail": { available: true, label: "Decisions: sort check-in mail", note: "With Decision Intelligence on, plain rules decide first. Only when they can’t decide does ChatGPT (quick) receive the sender and subject. Check-ins label urgent, ordinary and quiet mail. Assisted and Proactive put urgent mail first and count quiet messages without showing them. If ChatGPT isn't ready, gives an invalid answer or takes over 30 seconds, nothing changes." },
  "decisions.replyDesk": { available: true, label: "Decisions: second opinion on replies", note: "With Decision Intelligence on, plain rules decide first. Only when they can’t decide does ChatGPT (quick) receive the service, sender, subject if present and up to 600 characters of the message. Reply Desk shows a second opinion in Advisory mode. Assisted and Proactive can move messages between groups. Firm rules for automated senders, group chats and urgent or serious messages never change. If ChatGPT isn't ready, gives an invalid answer or takes over 30 seconds, nothing changes." },
  "decisions.prep": { available: true, label: "Decisions: events that need preparation", note: "With Decision Intelligence on, plain rules decide first. Only when they can’t decide does ChatGPT (quick) receive the event title, time and calendar name. The Morning Brief marks events that need preparation. Nothing is created or changed. If ChatGPT isn't ready, gives an invalid answer or takes over 30 seconds, nothing changes." },
  "decisions.unusualSpending": { available: true, label: "Decisions: spending worth a look", note: "With Decision Intelligence on, plain rules decide first. Only when they can’t decide does ChatGPT (quick) receive the place, category, amount, date, weekday, number of previous purchases there, usual amount and how this purchase compares, never account numbers. Plain rules flag likely duplicates within three days. One quiet alert lists purchases worth checking. Nothing is changed or reported. If ChatGPT isn't ready, gives an invalid answer or takes over 30 seconds, nothing changes." },
  "decisions.travel": { available: true, label: "Decisions: traffic that matters", note: "With Decision Intelligence on, plain rules decide first. Only when they can’t decide does ChatGPT (quick) receive the incident type, road, description, delay, drive time, minutes until the trip starts and minutes late. Delays of 10 minutes or more still trigger an alert. Smaller or unknown delays may also matter. You get at most one extra alert per trip, quietly in Advisory mode. If ChatGPT isn't ready, gives an invalid answer or takes over 30 seconds, nothing changes." },
  "decisions.conversations": { available: true, label: "Decisions: loose ends and things to remember", note: "With Decision Intelligence on, plain rules decide first. Only when they can’t decide does ChatGPT (quick) receive the message you typed. Chat can suggest saving a plan or something to remember. Nothing is saved unless you tap Save. Messages that look like passwords, codes, card or account numbers, links or keys are never checked. If ChatGPT isn't ready, gives an invalid answer or takes over 30 seconds, nothing changes." },
  "prowlarr.builtin": { available: true, label: "Prowlarr inside DanDroid (experiment)", note: "Downloads the official Prowlarr (GPL-3.0, about 100 MB) and its Linux system libraries when you tap Install, and runs it in the background, only reachable from this phone. Manage its indexers in Yours → Settings → Advanced → Indexers and save them to your list. Prowlarr isn't made for Android, so it may not start on every phone." },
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
  return FEATURES[name]?.available === true && store.get().flags[name] === true;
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
