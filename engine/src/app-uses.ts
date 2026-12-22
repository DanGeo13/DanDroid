import { collection } from "./store.ts";

/**
 * What each connected app was used for: counts per day, by the name of the action, how it went and who asked.
 * Never what was read or sent. Kept for 8 days on the phone. (Its own file, so composio.ts can record without
 * pulling in the rest of connected-apps.ts.)
 */
export interface Use { ok: number; failed: number; by: string[]; last: string }
const store = collection<Record<string, Record<string, Use>>>("app-uses", {});
const KEEP_DAYS = 8;
const dayOf = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

/** `by` is a bot's id, or empty for DanDroid's own checks and screens. */
export function recordUse(action: string, ok: boolean, by = "", at = new Date()) {
  const slug = String(action).toUpperCase().replace(/[^A-Z0-9_]/g, "").slice(0, 80);
  if (!slug) return;
  store.update((s) => {
    const day = (s[dayOf(at)] ??= {});
    const use = (day[slug] ??= { ok: 0, failed: 0, by: [], last: "" });
    use[ok ? "ok" : "failed"]++;
    use.last = at.toISOString();
    if (!use.by.includes(by)) use.by.push(by);
    for (const old of Object.keys(s).sort().slice(0, -KEEP_DAYS)) delete s[old];
  });
}

/** The last seven days, today included, added up per action. */
export function usesThisWeek(at = new Date()): Record<string, Use> {
  const from = dayOf(new Date(at.getFullYear(), at.getMonth(), at.getDate() - 6));
  const out: Record<string, Use> = {};
  for (const [day, uses] of Object.entries(store.get())) {
    if (day < from) continue;
    for (const [slug, u] of Object.entries(uses)) {
      const t = (out[slug] ??= { ok: 0, failed: 0, by: [], last: "" });
      t.ok += u.ok;
      t.failed += u.failed;
      t.by = [...new Set([...t.by, ...u.by])];
      if (u.last > t.last) t.last = u.last;
    }
  }
  return out;
}

/** The actions inside one call to Composio's tools, each with whether it worked (as far as the answer says). */
export function recordRouterCall(name: string, args: any, result: { text: string; isError?: boolean } | null, by = "") {
  const n = name.replace(/^composio__/, "").toUpperCase();
  if (/SEARCH_TOOLS|GET_TOOL_SCHEMAS|MANAGE_CONNECTIONS|WAIT_FOR/.test(n)) return; // nothing in an app was used
  const inner: string[] = Array.isArray(args?.tools) ? args.tools.map((t: any) => String(t?.tool_slug ?? "")).filter(Boolean) : [];
  if (!inner.length) return recordUse(n, Boolean(result && !result.isError), by);
  let each: any[] = [];
  try {
    const j = JSON.parse(result?.text ?? "");
    each = j?.data?.results ?? j?.results ?? [];
  } catch { /* the answer isn't data: go by the call as a whole */ }
  inner.forEach((slug, i) => {
    const r = Array.isArray(each) && each.length === inner.length ? each[i] : undefined;
    const bad = !result || result.isError || r?.error || r?.successful === false || r?.response?.successful === false || r?.response?.error;
    recordUse(slug, !bad, by);
  });
}
