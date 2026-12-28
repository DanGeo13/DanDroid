import { subscribe } from "../events.ts";
import { localParts } from "../time.ts";
import { changes, type Recipe, type Slots } from "./types.ts";

const entries = new Map<string, { id: string; at: number; event?: string; text: string }>();
const revisions = new Map<string, number>();
subscribe(({ type }) => {
  if (!changes.some((name) => name === type)) return;
  revisions.set(type, (revisions.get(type) ?? 0) + 1);
  for (const [key, item] of entries) if (item.event === type) entries.delete(key);
});

export function forget(id: string) {
  for (const [key, item] of entries) if (item.id === id) entries.delete(key);
}

export function fresh(r: Recipe, slots: Slots, at = Date.now()) {
  const event = r.freshness?.untilEvent;
  const minutes = Math.min(360, r.freshness?.minutes ?? (event ? 360 : 0));
  if (!(minutes > 0) || r.tools.some((t) => t.startsWith("calendar_") || t === "task_list" || t === "upcoming_bills") || (event && !changes.includes(event))) return;
  const revision = event && revisions.get(event);
  const key = JSON.stringify([r.id, Object.entries(slots).sort(), localParts(new Date(at)).ymd]);
  const item = entries.get(key);
  if (item && at >= item.at && at - item.at < minutes * 60000) {
    const { hm } = localParts(new Date(item.at));
    const h = Number(hm.slice(0, 2));
    return { text: `${item.text}\n\nChecked at ${h % 12 || 12}:${hm.slice(3)} ${h < 12 ? "am" : "pm"}.` };
  }
  return {
    save(text: string) {
      if (event && revisions.get(event) !== revision) return;
      if (entries.size >= 500) entries.delete(entries.keys().next().value!);
      entries.set(key, { id: r.id, at, event, text });
    },
  };
}
