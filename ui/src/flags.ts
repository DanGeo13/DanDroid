import { useEffect, useState } from "preact/hooks";
import { api } from "./api.ts";

/** Which update-plan switches are on (Settings → AI → Token savings / Memory). Read once, refreshed when asked. */
let cache: Record<string, boolean> | null = null;
const listeners = new Set<() => void>();

export async function refreshFlags() {
  try {
    const r = await api<{ features: { name: string; on: boolean }[] }>("features");
    cache = Object.fromEntries(r.features.map((f) => [f.name, f.on]));
  } catch {
    cache ??= {};
  }
  listeners.forEach((f) => f());
}

export function useFlag(name: string): boolean {
  const [, tick] = useState(0);
  useEffect(() => {
    const f = () => tick((n) => n + 1);
    listeners.add(f);
    if (!cache) void refreshFlags();
    return () => void listeners.delete(f);
  }, []);
  return Boolean(cache?.[name]);
}
