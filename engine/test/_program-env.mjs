import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const fakeEnv = {
  MAUSDROID_TOKEN: "t",
  MAUSDROID_BRIDGE_TOKEN: "fake-bridge",
  MaUsDrOiD_extra: "fake-extra",
  MAUSDROID_MCP_TOKEN: "stale",
  NODE_OPTIONS: "--no-warnings",
};

export const recorder = fileURLToPath(new URL("./_record-env.cjs", import.meta.url));

export function checkEnv(dir, port, chat = false) {
  const { names, fresh, settings } = JSON.parse(fs.readFileSync(path.join(dir, "program.json")));
  assert.deepEqual(names, chat ? ["MAUSDROID_MCP_TOKEN"] : []);
  assert.equal(fresh, chat);
  const proxy = `http://127.0.0.1:${port + 3}`;
  assert.deepEqual(settings, {
    HOME: path.join(dir, "subs", "home", "chatgpt"), PATH: process.env.PATH, TERM: "xterm-256color",
    HTTP_PROXY: proxy, HTTPS_PROXY: proxy, http_proxy: proxy, https_proxy: proxy,
    NO_PROXY: "127.0.0.1,localhost", no_proxy: "127.0.0.1,localhost",
  });
}
