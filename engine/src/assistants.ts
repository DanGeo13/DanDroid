import { bridge, bridgeAvailable } from "./bridge.ts";
import { emit } from "./events.ts";
import { collection } from "./store.ts";

/**
 * The other assistants on Dan's phone that DanDroid learns from (read-only, notifications only): Meta's Muse and
 * Claude Duet, which are their own apps, and OpenAI's Dots, which live inside the ChatGPT app. DanDroid never opens
 * or acts in any of them.
 */
export type AssistantId = "muse" | "duet" | "dots";
interface Info { name: string; is: (app: string, pkg: string) => boolean }
export const ASSISTANTS: Record<AssistantId, Info> = {
  muse: { name: "Muse", is: (app, pkg) => /\bmuse\b/i.test(`${app} ${pkg}`) },
  // Other apps are called Duet too (Duet Display), so the name alone isn't enough.
  duet: { name: "Duet", is: (app, pkg) => /\bclaude duet\b/i.test(app) || (/^com\.anthropic\./i.test(pkg) && /duet/i.test(`${app} ${pkg}`)) },
  dots: { name: "Dots", is: (_app, pkg) => /^com\.openai\./i.test(pkg) },
};
export const ASSISTANT_IDS = Object.keys(ASSISTANTS) as AssistantId[];

/** ChatGPT also notifies about chats, coding and the account. Those aren't a Dot helping, so nothing is learned from them. */
const CHATGPT_OTHER = /\b(codex|pull request|repositor(y|ies)|sign(ed)?[- ]?in|log(ged)?[- ]?in|password|subscription|upgrade|your plan (renews|expires|ends)|new (feature|model)|(response|answer|image|video|chat) is (ready|complete)|finished (responding|generating|thinking))\b/i;

const state = collection<{ off: AssistantId[]; offered: string[] }>("assistants", { off: [], offered: [] });
export const learnsFrom = (id: AssistantId) => !state.get().off.includes(id);

export function assistantOf(n: { app: string; pkg: string }): AssistantId | undefined {
  return ASSISTANT_IDS.find((id) => ASSISTANTS[id].is(n.app, n.pkg));
}
/** Which assistant's help this notification shows, if DanDroid may learn from it. */
export function helpFrom(n: { app: string; pkg: string; title: string; text: string }): AssistantId | undefined {
  const id = assistantOf(n);
  return id && learnsFrom(id) && !(id === "dots" && CHATGPT_OTHER.test(`${n.title} ${n.text}`)) ? id : undefined;
}
/** "Muse", "Muse and Duet", "Muse, Duet and Dots". */
export function names(ids: AssistantId[]): string {
  const l = ASSISTANT_IDS.filter((id) => ids.includes(id)).map((id) => ASSISTANTS[id].name);
  return l.length < 2 ? l[0] ?? "" : `${l.slice(0, -1).join(", ")} and ${l.at(-1)}`;
}

interface Native { access?: boolean; packages?: string[]; seen?: Record<string, string> }
const phone = () => bridge<Native>("/notifications/status", {});
const assistantPkgs = (seen: Record<string, string>) => Object.entries(seen).filter(([pkg, app]) => assistantOf({ app, pkg })).map(([pkg]) => pkg);
/** An empty list means "read Muse" to the phone, so reading nothing needs a name no app has. */
const NOTHING = "none";
/** The apps being read now. With none chosen the phone reads Muse, so choosing another must not lose it. */
const reading = (s: Native) => (s.packages?.length ? s.packages.filter((p) => p !== NOTHING) : Object.entries(s.seen ?? {}).filter(([pkg, app]) => assistantOf({ app, pkg }) === "muse").map(([pkg]) => pkg));

let syncing = false;
/**
 * Adds these assistants' apps to the ones the phone reads, so Dan doesn't have to find and tick them. An app can be
 * added once it has sent any notification (Android shows its name then). Each is added once: if he takes it off
 * the list afterwards, it stays off.
 */
export async function watchAssistants(): Promise<string[]> {
  if (syncing || !bridgeAvailable()) return [];
  syncing = true;
  try {
    const s = await phone();
    if (!s?.access) return [];
    const now = reading(s);
    const found = assistantPkgs(s.seen ?? {}).filter((pkg) => learnsFrom(assistantOf({ app: s.seen![pkg], pkg })!));
    const add = found.filter((pkg) => !now.includes(pkg) && !state.get().offered.includes(pkg));
    if (add.length) await bridge("/notifications/watch", { packages: [...now, ...add] });
    if (found.some((pkg) => !state.get().offered.includes(pkg))) state.update((x) => void (x.offered = [...new Set([...x.offered, ...found])]));
    if (add.length) {
      await bridge("/notifications/rescan", {}); // what is still in the shade
      emit("phone-notifications", {});
    }
    return add;
  } catch {
    return []; // the phone part isn't ready: tried again soon
  } finally {
    syncing = false;
  }
}

/** Learn from one of them, or stop. Stopping also stops reading that app; a later "on" reads it again. */
export async function setLearnsFrom(id: AssistantId, on: boolean) {
  if (!ASSISTANTS[id]) throw new Error("DanDroid can learn from Muse, Duet or Dots.");
  state.update((x) => {
    x.off = on ? x.off.filter((o) => o !== id) : [...new Set([...x.off, id])];
  });
  emit("muse-watch.changed", {});
  if (!bridgeAvailable()) return;
  const s = await phone().catch(() => null);
  if (!s) return;
  const its = assistantPkgs(s.seen ?? {}).filter((pkg) => assistantOf({ app: s.seen![pkg], pkg }) === id);
  const now = reading(s);
  const next = on ? [...new Set([...now, ...its])] : now.filter((p) => !its.includes(p));
  if (on) state.update((x) => void (x.offered = [...new Set([...x.offered, ...its])]));
  // Turning Muse off also ends the phone's own "read Muse" default.
  if (next.length !== now.length || (!on && id === "muse" && !s.packages?.length)) await bridge("/notifications/watch", { packages: next.length ? next : [NOTHING] });
}

export const assistantsView = () => ASSISTANT_IDS.map((id) => ({ id, name: ASSISTANTS[id].name, on: learnsFrom(id) }));
