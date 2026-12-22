import { collection } from "../store.ts";
import { tiers, type Tier as SlotTier } from "./types.ts";
type Slot = { model?: string; effort?: string };
export type Slots = Partial<Record<SlotTier, Slot>>;
export type Tier = "light" | "standard" | "heavy";
export interface Ladder { light?: string; standard?: string; heavy?: string; preferFree?: boolean }

export const store = collection<{ slots?: Slots; chatgpt?: Ladder; ladders: Record<string, Ladder>; refused?: { model: string; effort: string }[]; log: { escalatedFrom?: Tier | SlotTier; why?: string; at: string; botId: string; provider: string; tier: Tier | SlotTier; score?: number; model: string; effort?: string; reason: string }[]; effortUnsupported?: boolean; chatgptEffortOff?: boolean }>("smart-models", { ladders: {}, log: [] });
store.update((s) => {
  // The old flag was about Claude Code (removed in 0.17.87); ChatGPT's effort setting is tracked on its own.
  delete s.effortUnsupported;
  s.ladders ??= {};
  if (s.chatgpt && !s.ladders.chatgpt) s.ladders.chatgpt = s.chatgpt;
  delete s.chatgpt;
  delete s.ladders.claude;
  s.slots ??= fromLadder(s.ladders.chatgpt);
  s.log ??= [];
});

export const clean = (v: unknown) => {
  const t = String(v ?? "").trim();
  if (!t) return undefined;
  if (!/^[A-Za-z0-9._:/@-]{1,100}$/.test(t)) throw new Error(`"${t}" doesn't look like a model name.`);
  return t;
};

export function fromLadder(l: Ladder = {}, previous: Slots = {}): Slots {
  return {
    quick: { ...previous.quick, model: l.light },
    everyday: { ...previous.everyday, model: l.standard },
    hard: { ...previous.hard, model: l.heavy },
    deep: previous.deep,
  };
}

export const slotsStatus = () => store.get().slots!;

export function saveSlots(input: Slots) {
  const slots: Slots = {};
  for (const tier of tiers) {
    const slot = input[tier];
    if (!slot) continue;
    if (slot.effort && !/^[a-z]+$/.test(slot.effort)) throw new Error("Invalid thinking effort.");
    slots[tier] = { model: clean(slot.model), effort: slot.effort || undefined };
  }
  store.update(s => {
    s.slots = slots;
    s.ladders.chatgpt = { light: slots.quick?.model, standard: slots.everyday?.model, heavy: slots.hard?.model };
  });
  return slots;
}
