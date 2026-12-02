// Writes an Improver pull request description from what really happened in the run:
// the request, files changed, the phone-style test results (with skips), the run link and Claude Code's own summary.
// Reads only local files and environment variables; prints Markdown to stdout.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const env = process.env;
const read = (f) => {
  try {
    return fs.readFileSync(f, "utf8");
  } catch {
    return "";
  }
};

export function tapSummary(tap) {
  const n = (k) => Number(tap.match(new RegExp(`^# ${k} (\\d+)\\s*$`, "m"))?.[1] ?? NaN);
  const failed = [...tap.matchAll(/^not ok \d+ - (.*)$/gm)].map((m) => m[1]);
  const skipped = [...tap.matchAll(/^\s*ok \d+ - (.*?)\s+# SKIP\b(.*)$/gm)].map((m) => `${m[1]}${m[2].trim() ? ` (${m[2].trim()})` : ""}`);
  return { tests: n("tests"), pass: n("pass"), fail: n("fail"), skipped: n("skipped"), failed, skippedNames: skipped };
}

/** Claude Code's final summary from claude-code-action's execution log, if it's there. */
export function agentSummary(text) {
  try {
    const data = JSON.parse(text);
    const list = Array.isArray(data) ? data : [data];
    const result = [...list].reverse().find((m) => m && m.type === "result" && typeof m.result === "string");
    return result ? result.result.trim() : "";
  } catch {
    return "";
  }
}

export function body({ id, request, runUrl, version, files, tap, summary }) {
  const t = tapSummary(tap);
  const lines = [];
  lines.push(`Built by **Improver** (Claude Code in GitHub Actions) from DanDroid's Improver request \`${id}\`.${runUrl ? ` [See the run](${runUrl}).` : ""}`);
  lines.push("");
  lines.push("| | |", "|---|---|");
  lines.push(`| Engine version | ${version || "?"} |`);
  lines.push(`| Tests (phone-like, Node 18) | ${Number.isFinite(t.tests) ? `${t.tests} total: ${t.pass} passed, ${t.fail} failed, ${t.skipped} skipped` : "no test summary found"} |`);
  lines.push(`| Files changed | ${files.length ? files.map((f) => `\`${f}\``).join(", ") : "none"} |`);
  lines.push("");
  if (t.failed.length) lines.push("**Failed tests:**", ...t.failed.map((f) => `- ${f}`), "");
  if (t.skippedNames.length) lines.push("Skipped tests:", ...t.skippedNames.map((f) => `- ${f}`), "");
  if (summary) lines.push("### What Claude Code says it did", "", summary.slice(0, 6000), "");
  lines.push("Merged into `main` only: nothing reaches the phone until Dan approves a release.", "");
  lines.push("<details><summary>Request</summary>", "", request, "", "</details>");
  return lines.join("\n");
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname)) {
  let files = [];
  try {
    files = execFileSync("git", ["diff", "--name-only", "HEAD~1", "HEAD"], { encoding: "utf8" }).split("\n").filter(Boolean);
  } catch {
    /* no previous commit */
  }
  let version = "";
  try {
    version = JSON.parse(read("version.json")).engine;
  } catch {
    /* none */
  }
  const execLog = read(path.join(env.RUNNER_TEMP ?? "/tmp", "claude-execution-output.json"));
  process.stdout.write(body({ id: env.ID ?? "", request: env.REQUEST ?? "", runUrl: env.RUN_URL ?? "", version, files, tap: read("/tmp/tests.tap"), summary: agentSummary(execLog) }) + "\n");
}
