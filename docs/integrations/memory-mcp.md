# Shared memory over MCP (`features.memory.mcpService`)

**What it does:** `POST /api/mcp/memory` is an MCP server (JSON-RPC) with these tools:
- `memory_recall`
- `memory_deep`
- `memory_save`
- `memory_link`
- `core_memory_view`

It needs DanDroid sign-in (owner or a paired device) and answers 404 while switched off.

**Shared memory only:** about-me notes, facts, workflow results, the pinned block and connections. Each bot's own notes and chats are never returned. Saving adds to the shared about-me notes.

**Who uses it:** MCP clients on your paired devices. DanDroid's own bots already share memory through their built-in tools, so they don't need it.

**Plan name:** MCP Memory Service. Rebuilt natively; it's a Python service otherwise.

**Rollback:** switch off. The endpoint answers 404.
