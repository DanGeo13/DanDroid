import crypto from "node:crypto";
import { collection } from "./store.ts";
import { getSecret, setSecret } from "./secrets.ts";
import { emit } from "./events.ts";
import { clip } from "./util.ts";

/**
 * Your Torznab indexers, kept by DanDroid itself (no Prowlarr or computer needed).
 * Each one is an address (a Torznab feed, e.g. one of Prowlarr's indexers or any
 * service that gives you a Torznab link) plus its API key. The key is kept in
 * DanDroid's encrypted secrets, is never shown again, never logged and never
 * given to an AI. "Test" asks the feed what it offers (t=caps): nothing is
 * searched or downloaded.
 */
export interface Indexer {
  id: string;
  name: string;
  /** The feed's address without its API path, e.g. http://127.0.0.1:9696/3 */
  url: string;
  /** The API path added to the address (usually /api). */
  apiPath: string;
  enabled: boolean;
  addedAt: string;
  /** Where it came from: typed in, or saved from Prowlarr. */
  source: "manual" | "prowlarr";
  prowlarrId?: number;
  lastTest?: { at: string; ok: boolean; detail: string };
}

const file = collection<Indexer[]>("indexers", []);
const keyName = (id: string) => `indexer:${id}`;
const changed = () => emit("indexers.changed", {});

/** What the screen sees: everything but the key (only whether there is one). */
export const listIndexers = () => file.get().map((x) => ({ ...x, hasKey: Boolean(getSecret(keyName(x.id))) }));
export const getIndexer = (id: string) => file.get().find((x) => x.id === id);

function cleanUrl(raw: unknown): string {
  let u = String(raw ?? "").trim().replace(/\/+$/, "");
  if (!u) throw new Error("Type the indexer's Torznab address.");
  if (!/^https?:\/\//i.test(u)) throw new Error("The address must start with http:// or https://");
  let parsed: URL;
  try {
    parsed = new URL(u);
  } catch {
    throw new Error("That address isn't valid.");
  }
  if (parsed.username || parsed.password) throw new Error("Put the API key in its own box, not in the address.");
  if (parsed.search) throw new Error("Leave the ?… part off the address (the API key goes in its own box).");
  // Pasted the whole feed link: keep the address only.
  u = u.replace(/\/api$/i, "");
  return u;
}
const cleanPath = (raw: unknown) => {
  const p = String(raw ?? "/api").trim() || "/api";
  if (!/^\/[A-Za-z0-9._~\/-]{0,80}$/.test(p)) throw new Error("The API path should look like /api.");
  return p;
};
const cleanName = (raw: unknown, url: string) => clip(String(raw ?? "").trim() || new URL(url).host, 80);

export async function addIndexer(input: { name?: unknown; url?: unknown; apiPath?: unknown; apiKey?: unknown; source?: Indexer["source"]; prowlarrId?: number }) {
  const url = cleanUrl(input.url);
  const apiPath = cleanPath(input.apiPath);
  if (file.get().some((x) => x.url === url && x.apiPath === apiPath)) throw new Error("That indexer is already in your list.");
  const ix: Indexer = { id: `ix_${crypto.randomBytes(5).toString("hex")}`, name: cleanName(input.name, url), url, apiPath, enabled: true, addedAt: new Date().toISOString(), source: input.source ?? "manual", ...(input.prowlarrId !== undefined ? { prowlarrId: input.prowlarrId } : {}) };
  const key = String(input.apiKey ?? "").trim();
  if (key) await setSecret(keyName(ix.id), key);
  file.update((l) => void l.push(ix));
  changed();
  return ix;
}

export async function updateIndexer(id: string, input: { name?: unknown; url?: unknown; apiPath?: unknown; apiKey?: unknown; enabled?: unknown }) {
  const ix = getIndexer(id);
  if (!ix) throw new Error("No such indexer.");
  const patch: Partial<Indexer> = {};
  if (input.url !== undefined) patch.url = cleanUrl(input.url);
  if (input.apiPath !== undefined) patch.apiPath = cleanPath(input.apiPath);
  if (input.name !== undefined) patch.name = cleanName(input.name, patch.url ?? ix.url);
  if (input.enabled !== undefined) patch.enabled = input.enabled === true;
  // An empty key box keeps the saved key; a new one replaces it.
  const key = typeof input.apiKey === "string" ? input.apiKey.trim() : "";
  if (key) await setSecret(keyName(id), key);
  if (patch.url || patch.apiPath || key) patch.lastTest = undefined;
  file.update((l) => void Object.assign(l.find((x) => x.id === id)!, patch));
  changed();
  return getIndexer(id)!;
}

export async function removeIndexer(id: string) {
  if (!getIndexer(id)) throw new Error("No such indexer.");
  file.update((l) => void l.splice(l.findIndex((x) => x.id === id), 1));
  await setSecret(keyName(id), null);
  changed();
}

/** Never let a key appear in a message, even if a server echoes the link back. */
export const hideKey = (text: string, key?: string) => {
  let t = text.replace(/([?&](?:apikey|api_key|key)=)[^&\s"']+/gi, "$1…");
  if (key && key.length >= 4) t = t.split(key).join("…");
  return t;
};

/** Reads a Torznab caps answer: the service's name and its categories, or the error it gave. */
export function readCaps(xml: string): { ok: true; title?: string; categories: number; search: boolean } | { ok: false; error: string } {
  const err = xml.match(/<error\b[^>]*description="([^"]*)"/i);
  if (err) return { ok: false, error: err[1] || "The indexer returned an error." };
  if (!/<caps\b/i.test(xml)) return { ok: false, error: "That address didn't answer like a Torznab feed." };
  const title = xml.match(/<server\b[^>]*\btitle="([^"]*)"/i)?.[1];
  const categories = (xml.match(/<category\b/gi) ?? []).length;
  const search = /<search\b[^>]*available="yes"/i.test(xml);
  return { ok: true, ...(title ? { title } : {}), categories, search };
}

/** Asks the feed what it offers (t=caps). Records the result; never searches or downloads anything. */
export async function testIndexer(id: string) {
  const ix = getIndexer(id);
  if (!ix) throw new Error("No such indexer.");
  const key = getSecret(keyName(id));
  const u = new URL(`${ix.url}${ix.apiPath}`);
  u.searchParams.set("t", "caps");
  if (key) u.searchParams.set("apikey", key);
  let result: { ok: boolean; detail: string };
  try {
    const r = await fetch(u, { headers: { "user-agent": "DanDroid", accept: "application/xml, text/xml, */*" }, signal: AbortSignal.timeout(15_000) });
    const body = (await r.text()).slice(0, 200_000);
    const caps = readCaps(body);
    if (!r.ok && !("error" in caps && caps.error)) result = { ok: false, detail: `The indexer answered HTTP ${r.status}.` };
    else if (!caps.ok) result = { ok: false, detail: caps.error };
    else result = { ok: true, detail: `Working${caps.title ? `: ${caps.title}` : ""} (${caps.categories} categories${caps.search ? ", search available" : ""}).` };
  } catch (e) {
    const msg = (e as Error)?.name === "TimeoutError" ? "No answer within 15 seconds." : String((e as Error)?.cause ?? (e as Error)?.message ?? e);
    result = { ok: false, detail: `Couldn't reach it (${clip(msg, 160)}).` };
  }
  result.detail = hideKey(result.detail, key);
  const lastTest = { at: new Date().toISOString(), ...result };
  file.update((l) => {
    const x = l.find((y) => y.id === id);
    if (x) x.lastTest = lastTest;
  });
  changed();
  return lastTest;
}
