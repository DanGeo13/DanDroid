import { spawn } from "node:child_process";
import readline from "node:readline";
import { StringDecoder } from "node:string_decoder";
import { cleanForAI } from "../ai-guard.ts";
import { getSecret } from "../secrets.ts";
import type { ProviderConfig } from "../settings.ts";
import fs from "node:fs";
import path from "node:path";
import { bytesForAI, describe, exportTo, type Attachment } from "../files.ts";
import { isSignedIn, programCommand, programEnv, workDir, SUBS, type SubId } from "../subscriptions.ts";

/**
 * The ChatGPT subscription: OpenAI's official program (Codex), signed in with
 * your own ChatGPT account — the only way to use a ChatGPT plan on a phone.
 * DanDroid runs it in ChatGPT mode: it answers and uses DanDroid's tools
 * (browser, connected apps, alerts…, over MCP, each checked by DanDroid's
 * approvals). Its own command-running (shell) and file-editing are switched
 * off: it is not used as a coding agent. (Claude Code was removed in 0.17.87.)
 *
 * Where: on this phone first; if that isn't possible, on your computer
 * through the DanDroid companion (when one is set up).
 */
export interface CliRun {
  engine: "codex";
  prompt: string;
  model?: string;
  /** How hard ChatGPT thinks (smart model choice; only sent when set). */
  effort?: string;
  resume?: string;
  mcpUrl: string;
  mcpToken: string;
  systemPrompt: string;
  /** Supervision uses a fresh session with DanDroid's tools also switched off. */
  advisoryOnly?: boolean;
  /** Relative paths (in the work folder) of pictures, given to ChatGPT as images. */
  images?: string[];
  /** For a computer: the attached files themselves (the companion saves them). */
  files?: { path: string; b64: string }[];
}

export interface CliEvent {
  kind: "text" | "delta" | "tool" | "tool_result" | "session" | "usage" | "done" | "error";
  text?: string;
  /** Links a tool call to its result. */
  toolId?: string;
  isError?: boolean;
  name?: string;
  input?: unknown;
  sessionId?: string;
  /** "usage": what the program says about your usage limit. */
  usage?: { used?: number; resetsAt?: number; window?: string; limited?: boolean; warning?: boolean };
}

/** Tools a program may use without asking: DanDroid's own (it gates them itself). */
export const CLI_ALLOWED_TOOLS = ["mcp__mausdroid"];

/**
 * When a program asks permission for a tool through DanDroid's approval
 * tool: DanDroid's tools are allowed (DanDroid's own gate still checks them);
 * anything else (running commands, editing files) asks the person once.
 */
export function cliPermission(toolName: string): "allow" | "ask" {
  return String(toolName).startsWith("mcp__mausdroid__") ? "allow" : "ask";
}

/** ChatGPT mode: no command-running, no file changes, no connected apps outside DanDroid's approvals. */
export const CHATGPT_MODE = ["--disable", "apps", "--disable", "shell_tool", "-c", 'sandbox_mode="read-only"'];

export function cliArgs(run: CliRun): string[] {
  const effort = run.effort && /^[a-z]+$/.test(run.effort) ? ["-c", `model_reasoning_effort="${run.effort}"`] : [];
  if (run.advisoryOnly) {
    const args = ["exec", "--json", "--skip-git-repo-check", "--ephemeral", "--sandbox", "read-only",
      "--disable", "apps", "--disable", "shell_tool", "-c", "mcp_servers={}", "-c", 'web_search="disabled"', ...effort];
    if (run.model && run.model !== "default") args.push("-m", run.model);
    args.push(`${run.systemPrompt}\n\n${run.prompt}`);
    return args;
  }
  const args = ["exec", ...(run.resume ? ["resume", run.resume] : []), "--json", "--skip-git-repo-check",
    // Answers and DanDroid's tools only: connected apps go through the phone's approval layer,
    // and ChatGPT's own shell and file editing are off.
    ...CHATGPT_MODE,
    "-c", `mcp_servers.mausdroid.url=${JSON.stringify(run.mcpUrl)}`,
    "-c", 'mcp_servers.mausdroid.bearer_token_env_var="MAUSDROID_MCP_TOKEN"',
    // DanDroid checks the bot's current permissions on each call. The program can't show approval prompts.
    "-c", 'mcp_servers.mausdroid.default_tools_approval_mode="approve"',
    "-c", "mcp_servers.mausdroid.tool_timeout_sec=600", ...effort];
  if (run.model && run.model !== "default") args.push("-m", run.model);
  for (const img of run.images ?? []) args.push("-i", img);
  args.push(run.resume ? run.prompt : `${run.systemPrompt}\n\n${run.prompt}`);
  return args;
}

/** Turns one line of the program's JSON output into DanDroid events. */
export function parseCliLine(_engine: CliRun["engine"], line: string, acc: { text: string }): CliEvent[] {
  let ev: any;
  try {
    ev = JSON.parse(line);
  } catch {
    return [];
  }
  const out: CliEvent[] = [];
  {
    if (ev.type === "thread.started") out.push({ kind: "session", sessionId: ev.thread_id });
    const it = ev.item ?? {};
    if (it.type === "mcp_tool_call" && (ev.type === "item.started" || ev.type === "item.completed")) {
      if (ev.type === "item.started") out.push({ kind: "tool", name: it.tool, input: it.arguments, toolId: it.id });
      else {
        const result = it.result?.content?.filter((b: any) => b.type === "text").map((b: any) => b.text).join("\n");
        out.push({ kind: "tool_result", toolId: it.id, isError: it.status === "failed" || Boolean(it.error || it.result?.isError || it.result?.is_error), text: (it.error?.message || result || "").slice(0, 2000) });
      }
    }
    if (ev.type === "item.completed") {
      if (it.type === "agent_message") out.push({ kind: "text", text: it.text });
      // ChatGPT mode switches commands off; if an older program still ran one, show it plainly.
      else if (it.type === "command_execution") out.push({ kind: "tool", name: "shell", input: { command: it.command } }, { kind: "tool_result", text: String(it.aggregated_output ?? "").slice(0, 2000) });
    }
    if (ev.type === "turn.completed") out.push({ kind: "done" });
    if (ev.type === "turn.failed" || ev.type === "error") out.push({ kind: "error", text: ev.error?.message ?? ev.message ?? "ChatGPT reported an error" });
  }
  return out;
}

async function* lines(stream: AsyncIterable<string>) {
  for await (const l of stream) yield l;
}

/** On a paired computer through its companion (streams NDJSON lines). */
async function* runOnComputer(p: ProviderConfig, run: CliRun, signal: AbortSignal): AsyncGenerator<string> {
  const res = await fetch(`${p.computerUrl!.replace(/\/$/, "")}/run`, {
    method: "POST",
    signal,
    headers: { "content-type": "application/json", authorization: `Bearer ${getSecret(`computer:${p.id}`) ?? ""}` },
    body: JSON.stringify(run),
  });
  if (!res.ok || !res.body) throw new Error(`Your computer said: HTTP ${res.status} ${await res.text()}`);
  const reader = (res.body as any).getReader();
  const dec = new StringDecoder("utf8");
  let buf = "";
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buf += dec.write(Buffer.from(value));
    let i: number;
    while ((i = buf.indexOf("\n")) >= 0) {
      yield buf.slice(0, i);
      buf = buf.slice(i + 1);
    }
  }
  if (buf.trim()) yield buf;
}

async function* runOnPhone(sub: SubId, run: CliRun, signal: AbortSignal): AsyncGenerator<string> {
  const [cmd, args] = programCommand(sub, cliArgs(run));
  const child = spawn(cmd, args, { cwd: workDir(), env: { ...programEnv(sub), MAUSDROID_MCP_TOKEN: run.mcpToken }, stdio: ["ignore", "pipe", "pipe"] });
  signal.addEventListener("abort", () => child.kill("SIGTERM"), { once: true });
  let stderr = "";
  child.stderr.on("data", (d) => (stderr = (stderr + d).slice(-4000)));
  const started = new Promise<void>((ok, fail) => {
    child.once("spawn", ok);
    child.once("error", fail);
  });
  await started;
  yield* lines(readline.createInterface({ input: child.stdout }));
  const code: number = await new Promise((r) => (child.exitCode !== null ? r(child.exitCode) : child.on("close", r)));
  if (code !== 0 && !signal.aborted) throw new Error(`${SUBS[sub].program} stopped (code ${code}): ${stderr.slice(-600)}`);
}

/** Adds attached files to the prompt and hides passwords, codes and keys in all of it; on a computer the files travel with the request. */
function withFiles(run: CliRun, list: Attachment[], forComputer: boolean): CliRun {
  const full = addFiles(run, list, forComputer);
  return { ...full, prompt: cleanForAI(full.prompt), systemPrompt: cleanForAI(full.systemPrompt) };
}

function addFiles(run: CliRun, list: Attachment[], forComputer: boolean): CliRun {
  if (!list.length) return run;
  let rels: string[];
  let files: CliRun["files"];
  if (forComputer) {
    let total = 0;
    files = [];
    rels = [];
    for (const a of list) {
      if ((total += a.size) > 40_000_000) break;
      const rel = path.join("attachments", `${a.id.slice(5, 11)}-${a.name}`);
      files.push({ path: rel, b64: bytesForAI(a).toString("base64") });
      rels.push(rel);
    }
  } else rels = exportTo(workDir(), list);
  const lines = list.map((a, i) => (rels[i] ? `- ${rels[i]} — ${describe(a)}` : null)).filter(Boolean);
  const images = list.map((a, i) => (a.kind === "image" && rels[i] ? rels[i] : null)).filter(Boolean) as string[];
  return {
    ...run,
    images,
    files,
    prompt: `${run.prompt}\n\nAttached files (open them with your tools; paths are relative to the current folder):\n${lines.join("\n")}`,
  };
}

export async function* runCli(p: ProviderConfig, run: Omit<CliRun, "engine"> & { attachments?: Attachment[] }, signal: AbortSignal): AsyncGenerator<CliEvent> {
  const sub = p.subId!;
  const { attachments = [], ...rest } = run;
  const base: CliRun = { ...rest, engine: "codex" };
  const acc = { text: "" };
  const canComputer = Boolean(p.computerUrl);
  const phoneReady = p.runOn !== "computer" && isSignedIn(sub);
  if (!phoneReady && !canComputer) {
    throw new Error(`Sign in to ${SUBS[sub].label} first: Settings → AI → ${SUBS[sub].label} → Sign in.`);
  }
  let source: AsyncGenerator<string>;
  let full = withFiles(base, attachments, !phoneReady);
  if (phoneReady) {
    try {
      source = runOnPhone(sub, full, signal);
      const first = await source.next();
      if (!first.done) for (const e of parseCliLine(full.engine, first.value, acc)) yield e;
    } catch (e) {
      if (!canComputer) throw e;
      yield { kind: "tool", name: "switching to your computer", input: { reason: String((e as Error).message).slice(0, 200) } };
      full = withFiles(base, attachments, true);
      source = runOnComputer(p, full, signal);
    }
  } else source = runOnComputer(p, full, signal);
  for await (const line of source) for (const e of parseCliLine(full.engine, line, acc)) yield e;
  if (acc.text.trim()) yield { kind: "text", text: acc.text.trim() };
}
