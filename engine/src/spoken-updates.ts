/**
 * Spoken updates: when your earbuds are connected and you're not on a call, DanDroid says what needs you, whether or
 * not it's on the screen. On the screen it just says it; otherwise it says who's speaking first.
 *
 * Only the alerts that already count as "needs you" are spoken (notify.ts, tier "act"): approvals, questions, a
 * request that's ready, reminders and urgent alerts. Copies of other apps' notifications never are. Nothing is said
 * in quiet hours, through a speaker or a car (unless you switch that device on), or without earbuds. During a call, a
 * recording, or while DanDroid is already talking it waits its turn. You approve things in the app, never by voice.
 * The words come from plain code and the phone's own voice: no AI is used.
 */
import { bridge } from "./bridge.ts";
import { subscribe } from "./events.ts";
import { inQuietHours, listAlerts, type Alert } from "./notify.ts";
import { pendingCards } from "./approvals.ts";
import { anyLiveCall, userName } from "./call-session.ts";
import { cleanForAI } from "./ai-guard.ts";
import { phoneState, type PhoneState } from "./phone-state.ts";
import { settings, updateSettings } from "./settings.ts";
import { gist } from "./request-updates.ts";
import { speak } from "./voice.ts";

/** Waiting updates older than this are only in the app. */
const KEEP_MS = 30 * 60_000;
const RETRY_MS = Number(process.env.MAUSDROID_SPOKEN_RETRY_MS ?? 10_000);
/** Said one after the other; any more are counted. */
const AT_ONCE = 3;

/** Names that sound like a speaker, a car or a TV: other people may hear, so those start switched off. */
const SHARED = /\b(speakers?|sound ?bar|soundlink|boom|flip|charge|xtreme|partybox|megaboom|sonos|echo|nest|home ?pod|google home|tv|bravia|receiver|stereo|car|carplay|auto|sync|uconnect|mylink|toyota|mazda|hyundai|kia|ford|honda|nissan|subaru|mitsubishi|volkswagen|vw|bmw|audi|mercedes(?:-benz)?|lexus|holden|tesla|mg|byd|gwm|haval|isuzu|suzuki|skoda|volvo|jeep|renault|peugeot)\b/i;
export const soundsShared = (name: string) => SHARED.test(name.replace(/_/g, " "));

const prefs = () => settings().voice.updates ?? {};
export const spokenOn = () => prefs().on !== false;
export const deviceOn = (name: string) => prefs().devices?.[name] ?? !soundsShared(name);

export type Verdict = "speak" | "wait" | "skip";
/** What to do with an update right now. Pure, so every case is tested. */
export function decide(phone: PhoneState | null, o: { on: boolean; quiet: boolean; dandroidCall: boolean; allowed: (name: string) => boolean }): { verdict: Verdict; why: string } {
  if (!o.on) return { verdict: "skip", why: "Spoken updates are off." };
  if (!phone) return { verdict: "skip", why: "This needs the newest DanDroid app on the phone." };
  if (o.quiet) return { verdict: "skip", why: "It's quiet hours." };
  if (!phone.devices.length) return { verdict: "skip", why: "No earbuds or headphones are connected." };
  if (!phone.devices.some((d) => o.allowed(d.name))) return { verdict: "skip", why: `Speaking is off for ${phone.devices[0].name}.` };
  if (phone.inCall || o.dandroidCall) return { verdict: "wait", why: "You're on a call." };
  if (phone.recording) return { verdict: "wait", why: "The microphone is being used." };
  if (phone.speaking) return { verdict: "wait", why: "DanDroid is already speaking." };
  return { verdict: "speak", why: "" };
}

// Emoji by code range: the phone's Node.js can't use \p{…} in patterns.
const tidy = (t: string) => t.replace(/[\u200D\u2300-\u23FF\u2600-\u27BF\u2B00-\u2BFF\uFE0F\u{1F000}-\u{1FAFF}]/gu, "").replace(/\s+/g, " ").trim();
const stop = (t: string) => (/[.!?…]$/.test(t) ? t : `${t}.`);

/** One alert as words: what it's about, and what to say about it. */
export function wordsFor(a: Pick<Alert, "type" | "title" | "body" | "cardId">, question = false): { about: string; open: string; rest: string } {
  const title = tidy(a.title);
  const body = tidy(gist(a.body));
  if (a.type === "request-done") {
    const failed = title.startsWith("Couldn't finish: ");
    const asked = title.replace(/^(Done|Couldn't finish): /, "").replace(/[.?!…]+$/, "");
    return failed ? { about: `your request: ${asked}`, open: `I couldn't finish your request: ${asked}`, rest: "I couldn't finish it. The reason is in the chat." }
      : { about: `your request: ${asked}`, open: `Your request is ready: ${asked}`, rest: body };
  }
  if (a.cardId) {
    // The card's first line is what it wants; its details can be long or private, so they stay on the screen.
    const what = tidy(a.body.split("\n")[0]);
    return question ? { about: "a question I have for you", open: "I have a question for you", rest: what } : { about: "something that needs your OK", open: "I need your OK", rest: what };
  }
  return { about: title, open: title, rest: body };
}

export function sentence(w: ReturnType<typeof wordsFor>, visible: boolean, name: string, first = true): string {
  const rest = w.rest ? ` ${stop(w.rest)}` : "";
  if (visible) return `${stop(w.open)}${rest}`;
  return first ? `Hi${name ? ` ${name}` : ""}, DanDroid here, just letting you know about ${stop(w.about)}${rest}` : `Also, ${stop(w.about)}${rest}`;
}

const waiting: { alert: Alert; since: number; held: boolean }[] = [];
let timer: ReturnType<typeof setTimeout> | null = null;
let working = false;

/** Dealt with while it waited: a card answered, or an alert already read. */
function settled(w: (typeof waiting)[number]): boolean {
  if (w.alert.cardId) return !pendingCards().some((c) => c.id === w.alert.cardId);
  return w.held && Boolean(listAlerts().find((a) => a.id === w.alert.id)?.read);
}

async function sayAloud(text: string): Promise<boolean> {
  // Music dips and podcasts pause while it speaks; Android refuses when something (a call) mustn't be interrupted.
  const got = await bridge<{ granted?: boolean }>("/audio/focus", { on: true }, 3000).catch(() => ({ granted: false }));
  if (!got.granted) return false;
  try {
    return await speak(cleanForAI(text), true);
  } finally {
    await bridge("/audio/focus", { on: false }, 3000).catch(() => {});
  }
}

const now = async () => {
  const phone = await phoneState();
  return { phone, ...decide(phone, { on: spokenOn(), quiet: inQuietHours(), dandroidCall: anyLiveCall(), allowed: deviceOn }) };
};

async function turn() {
  if (working) return;
  working = true;
  try {
    for (let i = waiting.length - 1; i >= 0; i--) if (Date.now() - waiting[i].since > KEEP_MS || settled(waiting[i])) waiting.splice(i, 1);
    if (!waiting.length) return;
    const { phone, verdict } = await now();
    if (phone) remember(phone);
    if (verdict === "skip") return void waiting.splice(0);
    if (verdict === "wait") return waiting.forEach((w) => (w.held = true));
    const batch = waiting.splice(0);
    const name = userName();
    const cards = pendingCards();
    const said = batch.slice(0, AT_ONCE).map((w, i) => sentence(wordsFor(w.alert, cards.find((c) => c.id === w.alert.cardId)?.kind === "question"), phone!.visible, name, i === 0));
    if (batch.length > AT_ONCE) said.push(`And ${batch.length - AT_ONCE} more in the app.`);
    // Not allowed to speak just now (a call started): they wait.
    if (!(await sayAloud(said.join(" ")))) waiting.unshift(...batch.map((w) => ({ ...w, held: true })));
  } finally {
    working = false;
    if (waiting.length && !timer) {
      timer = setTimeout(() => {
        timer = null;
        void turn().catch(() => {});
      }, RETRY_MS);
      timer.unref?.();
    }
  }
}

/** Devices seen so far are listed in Settings, so each can be switched on or off. */
function remember(phone: PhoneState) {
  const known = prefs().devices ?? {};
  const fresh = phone.devices.filter((d) => !(d.name in known));
  if (fresh.length) updateSettings((s) => void (s.voice.updates = { ...s.voice.updates, devices: { ...known, ...Object.fromEntries(fresh.map((d) => [d.name, !soundsShared(d.name)])) } }));
}

export async function spokenView() {
  const phone = await phoneState();
  if (phone) remember(phone);
  const connected = new Set(phone?.devices.map((d) => d.name));
  return { on: spokenOn(), supported: Boolean(phone), devices: Object.entries(prefs().devices ?? {}).map(([name, on]) => ({ name, on, connected: connected.has(name) })) };
}

export function saveSpoken(b: { on?: unknown; device?: unknown; deviceOn?: unknown }) {
  updateSettings((s) => {
    const u = { ...s.voice.updates };
    if (typeof b.on === "boolean") u.on = b.on;
    if (typeof b.device === "string" && typeof b.deviceOn === "boolean" && u.devices && b.device in u.devices) u.devices = { ...u.devices, [b.device]: b.deviceOn };
    s.voice.updates = u;
  });
}

/** "Try it" in Settings: says one now, or why it can't. */
export async function trySpoken(): Promise<{ spoke: boolean; why: string }> {
  const { verdict, why } = await now();
  if (verdict !== "speak") return { spoke: false, why };
  const name = userName();
  const spoke = await sayAloud(`Hi${name ? ` ${name}` : ""}, DanDroid here. This is how I'll let you know when something needs you.`);
  return { spoke, why: spoke ? "" : "The phone wouldn't let DanDroid speak just now." };
}

let started = false;
export function startSpokenUpdates() {
  if (started) return;
  started = true;
  subscribe((e) => {
    if (e.type !== "alert") return;
    const alert = e.alert as Alert & { heard?: boolean };
    // A missed call from a bot has already rung; a reply that's being read out isn't announced as well.
    if (alert.tier !== "act" || alert.type === "call" || alert.heard || !spokenOn()) return;
    waiting.push({ alert, since: Date.now(), held: false });
    void turn().catch(() => {});
  });
}
