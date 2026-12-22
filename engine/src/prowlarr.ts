import { recordUse } from "./app-uses.ts";
import { collection } from "./store.ts";
import { getSecret, setSecret } from "./secrets.ts";
import { emit } from "./events.ts";
import { clip } from "./util.ts";
import { addIndexer, hideKey, listIndexers } from "./indexers.ts";

/**
 * Prowlarr: manage its indexers from DanDroid. Prowlarr keeps the catalogue of
 * indexers (500+) and gives each one a Torznab feed; DanDroid lists them, adds
 * new ones from the catalogue, tests, switches on/off and removes them, and can
 * save any of them to your own indexer list (indexers.ts) through its Torznab feed.
 *
 * The Prowlarr can be the one built into DanDroid (prowlarr-builtin.ts, an
 * experiment that's off by default) or one on another device (its address and
 * API key). The API key is kept in DanDroid's encrypted secrets and never shown,
 * logged or given to an AI. Adding or removing indexers only happens when you tap.
 */
export interface ProwlarrConn {
  /** "builtin": the Prowlarr DanDroid runs; "remote": one at an address you typed. */
  mode: "builtin" | "remote" | null;
  url?: string;
}
const conn = collection<ProwlarrConn>("prowlarr", { mode: null });
const KEY = "prowlarr";
export const connection = () => ({ ...conn.get(), hasKey: Boolean(getSecret(KEY)) });
const changed = () => emit("prowlarr.changed", {});

export function cleanBase(raw: unknown): string {
  const u = String(raw ?? "").trim().replace(/\/+$/, "");
  if (!/^https?:\/\/[^\s/?#]+(\/[^\s?#]*)?$/i.test(u)) throw new Error("Type Prowlarr's address, e.g. http://192.168.1.20:9696");
  if (/@/.test(u.split("/")[2] ?? "")) throw new Error("Put the API key in its own box, not in the address.");
  return u;
}

/** Connects to a Prowlarr at an address (checks it answers with this key before saving). */
export async function connectRemote(url: unknown, apiKey: unknown) {
  const base = cleanBase(url);
  const key = String(apiKey ?? "").trim() || getSecret(KEY) || "";
  if (!key) throw new Error("Type Prowlarr's API key (Prowlarr → Settings → General → API Key).");
  await call("/api/v1/system/status", {}, { base, key });
  await setSecret(KEY, key);
  conn.update((c) => Object.assign(c, { mode: "remote", url: base }));
  changed();
  return connection();
}

/** Used by the built-in Prowlarr once it is running. */
export async function useBuiltin(url: string, key: string) {
  await setSecret(KEY, key);
  conn.update((c) => Object.assign(c, { mode: "builtin", url }));
  changed();
}

export async function disconnect() {
  conn.update((c) => Object.assign(c, { mode: null, url: undefined }));
  await setSecret(KEY, null);
  changed();
}

async function call(path: string, init: { method?: string; body?: unknown } = {}, o: { base?: string; key?: string } = {}) {
  const what = (init.method ?? "GET") === "GET" || path.endsWith("/test") ? "PROWLARR_LOOK" : init.method === "DELETE" ? "PROWLARR_DELETE" : init.method === "POST" ? "PROWLARR_ADD" : "PROWLARR_UPDATE";
  try {
    const data = await send(path, init, o);
    recordUse(what, true);
    return data;
  } catch (e) {
    recordUse(what, false);
    throw e;
  }
}
async function send(path: string, init: { method?: string; body?: unknown }, o: { base?: string; key?: string }) {
  const base = o.base ?? conn.get().url;
  const key = o.key ?? getSecret(KEY);
  if (!base || !key) throw new Error("Connect to Prowlarr first.");
  let r: Response;
  try {
    r = await fetch(`${base}${path}`, {
      method: init.method ?? "GET",
      headers: { "x-api-key": key, accept: "application/json", "user-agent": "DanDroid", ...(init.body !== undefined ? { "content-type": "application/json" } : {}) },
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
      signal: AbortSignal.timeout(path.endsWith("/test") ? 60_000 : 20_000),
    });
  } catch (e) {
    const msg = (e as Error)?.name === "TimeoutError" ? "no answer in time" : String((e as Error)?.cause ?? (e as Error)?.message ?? e);
    throw new Error(hideKey(`Couldn't reach Prowlarr (${clip(msg, 160)}).`, key));
  }
  const text = await r.text();
  let data: any = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    /* not JSON */
  }
  if (r.status === 401) throw new Error("Prowlarr refused the API key.");
  if (!r.ok) {
    // Prowlarr's validation errors: [{ propertyName, errorMessage }]; otherwise { message }.
    const why = Array.isArray(data) ? data.map((x: any) => x?.errorMessage).filter(Boolean).join(" ") : data?.message ?? data?.error ?? "";
    throw new Error(hideKey(`Prowlarr said: ${clip(String(why || `HTTP ${r.status}`), 300)}`, key));
  }
  return data;
}

/** Field types Prowlarr marks as secret: never sent back to the screen. */
const SECRET_FIELD = (f: any) => f?.privacy === "apiKey" || f?.privacy === "password" || f?.type === "password";
/**
 * Sign-in fields (passwords, cookies, 2FA codes, session tokens). DanDroid never reads, stores or passes these on:
 * indexers that need them are set up in Prowlarr's own page instead. API keys are fine (they're what Torznab uses).
 */
export const LOGIN_FIELD = (f: any): boolean => {
  if (f?.privacy === "password" || f?.type === "password") return true;
  if (f?.privacy === "apiKey" || /api.?key/i.test(String(f?.name ?? ""))) return false;
  return /cookie|passw|pass_?key|2fa|otp|session|token|captcha/i.test(`${f?.name ?? ""} ${f?.label ?? ""}`);
};

/** A small, safe view of an indexer's fields (secret values are hidden). */
const viewFields = (fields: any[] = []) =>
  fields
    .filter((f) => f && typeof f.name === "string" && f.type !== "info" && !f.hidden)
    .map((f) => ({
      name: String(f.name),
      label: clip(String(f.label ?? f.name), 80),
      type: String(f.type ?? "textbox"),
      advanced: Boolean(f.advanced),
      secret: SECRET_FIELD(f),
      login: LOGIN_FIELD(f),
      help: f.helpText ? clip(String(f.helpText), 200) : undefined,
      value: SECRET_FIELD(f) ? undefined : typeof f.value === "object" ? undefined : f.value,
      options: Array.isArray(f.selectOptions) ? f.selectOptions.slice(0, 50).map((o: any) => ({ value: o.value, name: clip(String(o.name ?? o.value), 60) })) : undefined,
    }));

/** Prowlarr's indexers, each with its Torznab feed address and whether it is in your own list. */
export async function listProwlarrIndexers() {
  const list = (await call("/api/v1/indexer")) as any[];
  const base = conn.get().url!;
  const mine = listIndexers();
  return (Array.isArray(list) ? list : []).map((x) => ({
    id: Number(x.id),
    name: clip(String(x.name ?? ""), 80),
    definition: String(x.definitionName ?? x.implementation ?? ""),
    protocol: String(x.protocol ?? ""),
    privacy: String(x.privacy ?? ""),
    enabled: Boolean(x.enable),
    torznab: `${base}/${Number(x.id)}`,
    inMyList: mine.some((m) => m.prowlarrId === Number(x.id) && m.url === `${base}/${Number(x.id)}`),
  }));
}

let schemaCache: { at: number; base: string; list: any[] } | null = null;
async function schemas() {
  const base = conn.get().url!;
  if (schemaCache && schemaCache.base === base && Date.now() - schemaCache.at < 10 * 60_000) return schemaCache.list;
  const list = (await call("/api/v1/indexer/schema")) as any[];
  schemaCache = { at: Date.now(), base, list: Array.isArray(list) ? list : [] };
  return schemaCache.list;
}
const defId = (s: any) => String(s.definitionName ?? s.implementation ?? s.name);

/** The catalogue of indexers Prowlarr can add, searchable by name (at most 60 a time). */
export async function catalogue(query = "") {
  const q = query.trim().toLowerCase();
  const all = await schemas();
  const hits = all.filter((s) => !q || String(s.name ?? "").toLowerCase().includes(q) || String(s.description ?? "").toLowerCase().includes(q));
  return {
    total: all.length,
    items: hits.slice(0, 60).map((s) => ({ definition: defId(s), name: clip(String(s.name ?? defId(s)), 80), description: s.description ? clip(String(s.description), 200) : undefined, protocol: String(s.protocol ?? ""), privacy: String(s.privacy ?? ""), language: s.language ? String(s.language) : undefined })),
  };
}

/** One catalogue entry's settings, to fill in before adding it. */
export async function catalogueEntry(definition: string) {
  const s = (await schemas()).find((x) => defId(x) === definition);
  if (!s) throw new Error("That indexer isn't in Prowlarr's catalogue.");
  const fields = viewFields(s.fields);
  return { definition, name: String(s.name ?? definition), description: s.description ? clip(String(s.description), 400) : undefined, privacy: String(s.privacy ?? ""), needsLogin: fields.some((f) => f.login), fields: fields.filter((f) => !f.login) };
}

/** Builds the full indexer Prowlarr expects from a catalogue entry and the values you filled in. */
async function build(definition: string, values: Record<string, unknown>, name?: string) {
  const s = (await schemas()).find((x) => defId(x) === definition);
  if (!s) throw new Error("That indexer isn't in Prowlarr's catalogue.");
  const out = JSON.parse(JSON.stringify(s));
  out.name = clip(String(name ?? "").trim() || String(s.name ?? definition), 80);
  out.enable = true;
  for (const f of out.fields ?? []) {
    if (!Object.hasOwn(values, f.name)) continue;
    if (LOGIN_FIELD(f)) throw new Error("DanDroid doesn't handle passwords, cookies or sign-in codes. Set this indexer up in Prowlarr's own page.");
    f.value = values[f.name];
  }
  if ((out.fields ?? []).some((f: any) => LOGIN_FIELD(f) && !f.advanced))
    throw new Error("This indexer needs a password or cookie to sign in. DanDroid never handles those: set it up in Prowlarr's own page, then manage it here.");
  if (out.appProfileId === undefined || out.appProfileId === 0) {
    const profiles = (await call("/api/v1/appprofile").catch(() => [])) as any[];
    out.appProfileId = Array.isArray(profiles) && profiles[0]?.id ? profiles[0].id : 1;
  }
  return out;
}

/** Checks a new indexer with Prowlarr without saving it. */
export async function testNew(definition: string, values: Record<string, unknown> = {}, name?: string) {
  await call("/api/v1/indexer/test", { method: "POST", body: await build(definition, values, name) });
  return { ok: true };
}

/** Adds an indexer from the catalogue to Prowlarr (Prowlarr tests it first and says why if it can't). */
export async function addProwlarrIndexer(definition: string, values: Record<string, unknown> = {}, name?: string) {
  const added = await call("/api/v1/indexer", { method: "POST", body: await build(definition, values, name) });
  changed();
  return { id: Number(added?.id), name: String(added?.name ?? name ?? definition) };
}

export async function testProwlarrIndexer(id: number) {
  const ix = await call(`/api/v1/indexer/${id}`);
  await call("/api/v1/indexer/test", { method: "POST", body: ix });
  return { ok: true };
}

export async function setProwlarrEnabled(id: number, enabled: boolean) {
  const ix = await call(`/api/v1/indexer/${id}`);
  ix.enable = enabled;
  await call(`/api/v1/indexer/${id}`, { method: "PUT", body: ix });
  changed();
  return { id, enabled };
}

export async function removeProwlarrIndexer(id: number) {
  await call(`/api/v1/indexer/${id}`, { method: "DELETE" });
  changed();
}

/** Saves one of Prowlarr's indexers to your own list through its Torznab feed (Prowlarr's address + its key). */
export async function saveToMyList(id: number) {
  const ix = (await listProwlarrIndexers()).find((x) => x.id === id);
  if (!ix) throw new Error("Prowlarr has no such indexer.");
  if (ix.inMyList) throw new Error("It's already in your list.");
  return addIndexer({ name: `${ix.name} (Prowlarr)`, url: ix.torznab, apiPath: "/api", apiKey: getSecret(KEY), source: "prowlarr", prowlarrId: id });
}
