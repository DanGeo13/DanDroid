import fs from "node:fs";

/**
 * data/session.json holds ONLY the values copied from the Everyday Rewards site you are already
 * signed in to in Chrome:
 *   { "client_id": "...", "authorization": "Bearer ...", "cookie_header": "..." }
 * It is never logged, never sent anywhere except the two Everyday Rewards hosts, and never holds a password.
 * When the site stops accepting it, the run stops with SESSION_EXPIRED: sign in again in Chrome and copy fresh values.
 */
export const ALLOWED_KEYS = ["client_id", "authorization", "cookie_header"];
export const REWARDS_HOSTS = ["apigee-prod.api-wr.com", "api.woolworthsrewards.com.au"];

export class SessionExpired extends Error {
  constructor(message) {
    super(message);
    this.name = "SessionExpired";
    this.code = "SESSION_EXPIRED";
  }
}

export function readSession(file) {
  if (!fs.existsSync(file)) throw new SessionExpired("data/session.json is missing. Run: npm run login-once");
  let s;
  try {
    s = JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    throw new SessionExpired("data/session.json isn't valid JSON.");
  }
  const extra = Object.keys(s ?? {}).filter((k) => !ALLOWED_KEYS.includes(k));
  if (extra.length) throw new Error(`data/session.json may only contain ${ALLOWED_KEYS.join(", ")}. Remove: ${extra.join(", ")}. Never store a password.`);
  if (!s.client_id || !s.authorization) throw new SessionExpired("data/session.json has no client_id or authorization yet. Run: npm run login-once");
  try {
    fs.chmodSync(file, 0o600);
  } catch {
    /* not fatal */
  }
  return { client_id: String(s.client_id).trim(), authorization: String(s.authorization).trim(), cookie_header: String(s.cookie_header ?? "").trim() };
}

export function rewardsHeaders(s, url) {
  const host = new URL(url).hostname;
  if (!REWARDS_HOSTS.includes(host)) throw new Error(`Refusing to send the session to ${host}.`);
  const auth = /^bearer\s/i.test(s.authorization) ? s.authorization : `Bearer ${s.authorization}`;
  const h = {
    accept: "application/json",
    "content-type": "application/json",
    client_id: s.client_id,
    authorization: auth,
    origin: "https://www.woolworthsrewards.com.au",
    referer: "https://www.woolworthsrewards.com.au/",
    "user-agent": "Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Mobile Safari/537.36",
  };
  if (s.cookie_header) h.cookie = s.cookie_header;
  return h;
}

/** True when the answer means "you're signed out" (HTTP 401/403, or a GraphQL UNAUTHENTICATED error). */
export function looksExpired(status, json) {
  if (status === 401 || status === 403) return true;
  const errs = Array.isArray(json?.errors) ? json.errors : [];
  return errs.some((e) => /UNAUTHENTICATED|UNAUTHORI[SZ]ED/i.test(String(e?.extensions?.code ?? "")) || /unauthori[sz]ed|token.*(expired|invalid)|not authenticated/i.test(String(e?.message ?? "")));
}

/** For logs: never print anything that looks like a token. */
export const redact = (text) => String(text ?? "").replace(/(bearer\s+)\S+/gi, "$1•••").replace(/[A-Za-z0-9_\-.=]{32,}/g, "•••").slice(0, 300);

/**
 * From a request copied in Chrome DevTools ("Copy as cURL"), keep ONLY client_id, authorization and the
 * cookie header (plus the GraphQL body, so data/endpoints.json can match the real query). Everything else is dropped.
 */
export function parseCurl(text) {
  const t = String(text ?? "").replace(/\\\r?\n/g, " ").replace(/\^"/g, '"').replace(/\^\\\^"/g, '\\"');
  const url = t.match(/curl\s+(?:-X\s+\w+\s+)?['"]?(https:\/\/[^'"\s]+)/)?.[1] ?? null;
  const headers = {};
  for (const m of t.matchAll(/(?:-H|--header)\s+(['"])(.*?)\1/g)) {
    const i = m[2].indexOf(":");
    if (i > 0) headers[m[2].slice(0, i).trim().toLowerCase()] = m[2].slice(i + 1).trim();
  }
  const cookie = t.match(/(?:-b|--cookie)\s+(['"])(.*?)\1/)?.[2] ?? headers.cookie ?? "";
  const data = t.match(/--data(?:-raw|-binary)?\s+(['"])([\s\S]*?)\1(?=\s+-|\s*$)/)?.[2] ?? null;
  let body = null;
  try {
    body = data ? JSON.parse(data.replace(/'\\''/g, "'")) : null;
  } catch {
    body = null;
  }
  const session = { client_id: headers.client_id ?? "", authorization: headers.authorization ?? "", cookie_header: cookie };
  return { url, session, body };
}
