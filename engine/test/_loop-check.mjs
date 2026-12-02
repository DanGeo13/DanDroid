// Run on its own (not inside the test runner): proves the sandbox's time limit stops runaway scripts.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { load } from "./_load.mjs";

process.env.MAUSDROID_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "md-loop-"));
const m = await load("test/_scripts-entry.ts");
const results = {};
const attempt = async (name, code, helpers, ms) => {
  const t = Date.now();
  try {
    results[name] = { ok: await m.runSandboxed(code, helpers, ms), ms: Date.now() - t };
  } catch (e) {
    results[name] = { error: e.message, ms: Date.now() - t };
  }
};
await attempt("sync", "while (true) {}", {}, 1000);
await attempt("afterWait", "await wait(); while (true) {}", { wait: async () => 1 }, 1000);
await attempt("slowHelper", "await slow(); return 'late';", { slow: () => new Promise((r) => setTimeout(r, 5000)) }, 500);
await attempt("neverSettles", "await new Promise(() => {}); return 1;", {}, 2000);
await attempt("fine", "await wait(); return 'ok';", { wait: async () => 1 }, 1000);
console.log(JSON.stringify(results));
process.exit(0);
