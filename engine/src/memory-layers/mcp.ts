import { remember } from "../remembered.ts";
import { addLink, setKind, KINDS, type Kind } from "./layers.ts";
import { coreSections } from "./core.ts";
import { deep, recall } from "./recall.ts";

/**
 * Shared memory over MCP (features.memory.mcpService): POST /api/mcp/memory, JSON-RPC 2.0, for MCP clients on a paired
 * computer or other agents. It needs the same sign-in as the rest of DanDroid (owner or paired device).
 * It only reaches SHARED memory (about-me, facts, workflow summaries, the core block, the graph). Each bot's own notes
 * and chats stay private to that bot. Saving here adds to the shared "about me" notes.
 */
const obj = (properties: Record<string, unknown>, required: string[] = []) => ({ type: "object", properties, required });
const TOOLS = [
  { name: "memory_recall", description: "Quick search of DanDroid's shared memory (saved notes about the person, facts, workflow results, core block).", inputSchema: obj({ query: { type: "string" } }, ["query"]) },
  { name: "memory_deep", description: "Deeper search of shared memory, including connections between people, places and things.", inputSchema: obj({ query: { type: "string" } }, ["query"]) },
  { name: "memory_save", description: "Save a lasting note about the person to shared memory.", inputSchema: obj({ note: { type: "string" }, kind: { type: "string", enum: KINDS } }, ["note"]) },
  { name: "memory_link", description: "Record how two people, places or things are connected.", inputSchema: obj({ from: { type: "string" }, relation: { type: "string" }, to: { type: "string" } }, ["from", "relation", "to"]) },
  { name: "core_memory_view", description: "Read the pinned core memory block.", inputSchema: obj({}) },
];

export async function handleMemoryMcp(body: any): Promise<{ status: number; body: unknown }> {
  const id = body?.id ?? null;
  const ok = (result: unknown) => ({ status: 200, body: { jsonrpc: "2.0", id, result } });
  const err = (message: string, code = -32000) => ({ status: 200, body: { jsonrpc: "2.0", id, error: { code, message } } });
  const text = (t: string) => ok({ content: [{ type: "text", text: t }] });
  switch (body?.method) {
    case "initialize":
      return ok({ protocolVersion: body.params?.protocolVersion ?? "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: "dandroid-memory", version: "1" } });
    case "notifications/initialized":
      return { status: 202, body: {} };
    case "ping":
      return ok({});
    case "tools/list":
      return ok({ tools: TOOLS });
    case "tools/call": {
      const a = body.params?.arguments ?? {};
      try {
        switch (body.params?.name) {
          case "memory_recall":
            return text(JSON.stringify(recall(null, String(a.query ?? "")), null, 1));
          case "memory_deep":
            return text(JSON.stringify(deep(null, String(a.query ?? "")), null, 1));
          case "memory_save": {
            const note = String(a.note ?? "").trim();
            if (!note) return err("A note is needed.");
            const r = remember({ text: note, where: "me", via: "an app on a paired device" });
            if (r.status === "refused") return err(r.reason);
            if (a.kind) setKind("me", note, a.kind as Kind);
            return text("Saved.");
          }
          case "memory_link": {
            const e = addLink(String(a.from ?? ""), String(a.relation ?? ""), String(a.to ?? ""), "mcp");
            return text(`Linked: ${e.from} — ${e.rel} — ${e.to}`);
          }
          case "core_memory_view":
            return text(JSON.stringify(coreSections(), null, 1));
          default:
            return err("Unknown tool.", -32601);
        }
      } catch (e) {
        return err((e as Error).message);
      }
    }
    default:
      return err("Unknown method.", -32601);
  }
}
