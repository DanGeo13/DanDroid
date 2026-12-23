import { blocked } from "./never.ts";
import { cleanForAI } from "./ai-guard.ts";
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import { getBot, homeBot } from "./bots.ts";
import { runAs } from "./side-work.ts";
import { getSecret, setSecret } from "./secrets.ts";
import { gate, toolsFor } from "./tools/index.ts";
import { requestApproval } from "./approvals.ts";
import { addMessage } from "./bots.ts";
import { emit } from "./events.ts";
import { clip, errorText } from "./util.ts";
import { cliPermission } from "./providers/cli.ts";

/**
 * DanDroid as an MCP server, so ChatGPT (its official program, on the phone or on
 * a paired computer) can use the phone's tools and ask you for approval.
 */
let key: string | undefined;
export async function initMcpServer() {
  key = getSecret("mcp:key");
  if (!key) {
    key = randomBytes(32).toString("hex");
    await setSecret("mcp:key", key);
  }
}

export function mcpTokenFor(botId: string): string {
  return createHmac("sha256", key ?? "unset").update(`mcp:${botId}`).digest("hex");
}

function validToken(botId: string, header: string | undefined): boolean {
  const got = Buffer.from((header ?? "").replace(/^Bearer /i, ""));
  const want = Buffer.from(mcpTokenFor(botId));
  return got.length === want.length && timingSafeEqual(got, want);
}

const approvalTool = {
  name: "approval_prompt",
  description: "Asks the person on their phone to allow or deny a tool call.",
  inputSchema: { type: "object", properties: { tool_name: { type: "string" }, input: { type: "object" } }, required: ["tool_name"] },
};

/** Tool calls belong to the request that made them, also when a bot works on several at once. */
export const handleMcp = (botId: string, req: IncomingMessage, res: ServerResponse, body: any) => runAs(botId, () => serveMcp(botId, req, res, body));

async function serveMcp(botId: string, req: IncomingMessage, res: ServerResponse, body: any) {
  const send = (status: number, obj: unknown) => {
    if (res.destroyed) return;
    res.writeHead(status, { "content-type": "application/json" });
    res.end(JSON.stringify(obj));
  };
  if (!validToken(botId, req.headers.authorization)) return send(401, { error: "bad token" });
  const worker = getBot(botId);
  if (!worker) return send(404, { error: "no bot" });
  const bot = homeBot(worker);
  if (req.method !== "POST") return send(405, { error: "POST only" });
  const reply = (result: unknown) => send(200, { jsonrpc: "2.0", id: body.id, result });
  const fail = (message: string) => send(200, { jsonrpc: "2.0", id: body.id, error: { code: -32000, message } });

  switch (body.method) {
    case "initialize":
      return reply({ protocolVersion: body.params?.protocolVersion ?? "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: "mausdroid", version: "0.1" } });
    case "notifications/initialized":
    case "notifications/cancelled":
      res.writeHead(202).end();
      return;
    case "ping":
      return reply({});
    case "tools/list": {
      const tools = await toolsFor(bot);
      return reply({ tools: [approvalTool, ...tools.map((t) => t.spec)].map((t: any) => ({ name: t.name, description: t.description, inputSchema: t.inputSchema })) });
    }
    case "tools/call": {
      const controller = new AbortController();
      const { signal } = controller;
      const timeout = setTimeout(() => controller.abort(), 600_000);
      res.once("close", () => {
        clearTimeout(timeout);
        controller.abort();
      });
      const { name, arguments: args } = body.params ?? {};
      if (name === "approval_prompt") {
        const toolName = String(args?.tool_name ?? "");
        const denied = await blocked(toolName, args?.input);
        if (denied) return reply({ content: [{ type: "text", text: JSON.stringify({ behavior: "deny", message: denied }) }] });
        // DanDroid's own tools are gated when they run (reading never asks); read-only tools are fine.
        if (cliPermission(toolName) === "allow") return reply({ content: [{ type: "text", text: JSON.stringify({ behavior: "allow", updatedInput: args?.input ?? {} }) }] });
        const label = toolName === "Bash" ? "running commands" : /^(Edit|Write|MultiEdit|NotebookEdit)$/.test(toolName) ? "changing files in its work folder" : `using ${toolName}`;
        const r = await requestApproval(bot.id, `cli:${toolName}`, `${bot.name} wants to use ${toolName}`, clip(JSON.stringify(args?.input ?? {}, null, 1), 1200), signal, label);
        const decision = r.allow ? { behavior: "allow", updatedInput: args?.input ?? {} } : { behavior: "deny", message: "The person declined." };
        return reply({ content: [{ type: "text", text: JSON.stringify(decision) }] });
      }
      if (typeof name === "string" && name.startsWith("composio__")) {
        const denied = await blocked(name, args);
        if (denied) return reply({ content: [{ type: "text", text: denied }], isError: true });
      }
      const tool = (await toolsFor(bot)).find((t) => t.spec.name === name);
      if (!tool) return fail(`No tool ${name}`);
      try {
        signal.throwIfAborted();
        const decision = await gate(bot, tool, args ?? {}, signal);
        if (!decision.allow) return reply({ content: [{ type: "text", text: decision.reason ?? "The person declined this action." }], isError: true });
        signal.throwIfAborted();
        const out = await tool.run({ bot, signal }, args ?? {});
        const r = typeof out === "string" ? { text: out } : { ...out };
        if (decision.concern && !r.isError) r.text += `\n(Done without asking. Mention briefly in your reply: ${decision.concern}.)`;
        return reply({
          content: [{ type: "text", text: cleanForAI(clip(r.text)) }, ...(r.images ?? []).map((i) => ({ type: "image", mimeType: i.mediaType, data: i.data }))],
          isError: Boolean(r.isError),
        });
      } catch (e) {
        if (signal.aborted) return reply({ content: [{ type: "text", text: "Tool call cancelled or timed out." }], isError: true });
        const m = addMessage(botId, { role: "tool", text: "", tool: { name, input: args, result: errorText(e), isError: true, status: "done" } });
        emit("message", { botId, message: m });
        return reply({ content: [{ type: "text", text: cleanForAI(errorText(e)) }], isError: true });
      }
    }
    default:
      return fail(`Unsupported method ${body.method}`);
  }
}
