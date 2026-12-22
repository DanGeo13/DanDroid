import { createHash } from "node:crypto";
import { collection } from "../store.ts";
import { requestTemplate } from "./match.ts";

export const month = 30 * 86400000;
type Entry = { hash: string; at: number; deleted?: boolean };
const records = collection<Entry[]>("recipe-attempts", []);
const hash = (text: string) =>
  createHash("sha256")
    .update(requestTemplate(text) || text)
    .digest("hex");
function live(now: number) {
  return records.get().filter((e) => now - e.at < month * (e.deleted ? 3 : 1));
}
export function blocked(text: string) {
  const key = hash(text);
  return live(Date.now()).some((e) => (e.hash === "*" || e.hash === key) && e.deleted);
}
export function reserve(text: string) {
  const at = Date.now(),
    entries = live(at),
    key = hash(text);
  if (entries.length >= 300 || entries.filter((e) => e.hash === key).length >= 2 || blocked(text)) return false;
  records.set([...entries, { hash: key, at }]);
  return true;
}
/** Gives a try back: the AI or a website was unavailable, which says nothing about the request. */
export function release(text: string) {
  const key = hash(text);
  records.update((all) => {
    const i = all.map((e) => e.hash === key && !e.deleted).lastIndexOf(true);
    if (i >= 0) all.splice(i, 1);
  });
}
export function deleted(examples: string[]) {
  const at = Date.now(),
    keys = new Set(examples.map(hash));
  const entries = live(at).filter((e) => !keys.has(e.hash));
  // If full, block all learning until even displaced records would have expired.
  const next = [...entries, ...Array.from(keys, (hash) => ({ hash, at, deleted: true }))];
  if (next.length > 300) records.set([{ hash: "*", at, deleted: true }]);
  else records.set(next);
}
