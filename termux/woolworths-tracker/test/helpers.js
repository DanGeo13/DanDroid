import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const FIX = path.join(path.dirname(fileURLToPath(import.meta.url)), "fixtures");
export const fixture = (name) => fs.readFileSync(path.join(FIX, name), "utf8");

/** A fresh tracker folder with a session.json (fake values). */
export function tempRoot() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "ww-tracker-"));
  fs.mkdirSync(path.join(root, "data"));
  fs.writeFileSync(path.join(root, "data", "session.json"), JSON.stringify({ client_id: "test-client", authorization: "Bearer test-token", cookie_header: "a=b" }));
  return root;
}

/** fetch stand-in: routes(url, init) returns { status, body, headers? } */
export function fakeFetch(routes) {
  const calls = [];
  const f = async (url, init = {}) => {
    calls.push({ url: String(url), init });
    const r = routes(String(url), init) ?? { status: 404, body: "not found" };
    const headers = new Headers(r.headers ?? {});
    return { status: r.status ?? 200, ok: (r.status ?? 200) < 400, headers, text: async () => (typeof r.body === "string" ? r.body : JSON.stringify(r.body)) };
  };
  f.calls = calls;
  return f;
}
