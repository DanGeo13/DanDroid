// When the coding agent stops with an error, says why in plain words: the agent's own final message (clipped), and
// a hint for the usual causes (usage limit, rate limit, overloaded, sign-in, step limit). Prints nothing else from
// the conversation. Reads claude-code-action's execution log.
import fs from "node:fs";
import path from "node:path";

export function stopReason(text) {
  let list = [];
  try {
    const data = JSON.parse(text);
    list = Array.isArray(data) ? data : [data];
  } catch {
    return { message: "", kind: "unknown" };
  }
  const result = [...list].reverse().find((m) => m && m.type === "result");
  let message = typeof result?.result === "string" ? result.result : "";
  if (!message) {
    const last = [...list].reverse().find((m) => m?.type === "assistant");
    const blocks = last?.message?.content ?? [];
    message = blocks.filter((b) => b?.type === "text").map((b) => b.text).join(" ");
  }
  if (!message && result?.subtype && result.subtype !== "success") message = result.subtype;
  message = String(message).replace(/\s+/g, " ").trim().slice(0, 1500);
  const m = message.toLowerCase();
  const kind = /usage limit|limit reached|out of (usage|credits)|weekly limit|5-hour limit/.test(m) ? "usage-limit"
    : /rate.?limit|\b429\b|too many requests/.test(m) ? "rate-limit"
    : /overloaded|\b529\b|\b5\d\d\b|timeout|timed out|connection/.test(m) ? "service"
    : /auth|unauthori[sz]ed|invalid.*token|expired|\b401\b|\b403\b|log ?in/.test(m) ? "sign-in"
    : /max.?turns|error_max_turns/.test(m + " " + (result?.subtype ?? "")) ? "max-turns"
    : "unknown";
  return { message, kind };
}

const HINT = {
  "usage-limit": "The Claude subscription's usage limit was reached. Try again after it resets, and run one Improver job at a time.",
  "rate-limit": "Claude was asked too much at once (often two Improver jobs running together). Try again in a few minutes, one job at a time.",
  service: "Claude's service was busy or unreachable. Try again in a few minutes.",
  "sign-in": "The CLAUDE_CODE_OAUTH_TOKEN secret may have expired. Make a new one with `claude setup-token` and update the repository secret.",
  "max-turns": "The job needed more steps than allowed. Split the request into smaller parts.",
  unknown: "See the agent's last message above. If it's unclear, try again once; if it fails the same way, split the request.",
};

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname)) {
  const file = path.join(process.env.RUNNER_TEMP ?? "/tmp", "claude-execution-output.json");
  let text = "";
  try {
    text = fs.readFileSync(file, "utf8");
  } catch {
    /* no log */
  }
  const r = stopReason(text);
  const line = `Claude Code stopped (${r.kind}): ${r.message || "no message was recorded"}. ${HINT[r.kind]}`;
  console.log(`::error::${line.replace(/[\r\n]+/g, " ")}`);
  if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, `### Why Claude Code stopped\n\n**${r.kind}**: ${r.message || "no message was recorded"}\n\n${HINT[r.kind]}\n`);
}
