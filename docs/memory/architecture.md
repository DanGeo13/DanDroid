# Memory architecture (Phase 3)

DanDroid's memory is built natively on its own files, under the app's data folder (`MAUSDROID_DATA_DIR`).

The plan named Eidetic (SQLite), Cognee (Python), GBrain (Postgres + pgvector) and MCP Memory Service. None of these can run inside the phone's embedded Node 18 runtime: it has no SQLite, no WASM and no Python. So each idea is rebuilt here with plain JSON and Markdown files, local search and no AI calls.

Every switch is off after install. With them all off, memory works exactly as before: your notes are sent with every message, up to about 2,500 tokens.

## The five layers

| # | Layer | What it is | Stored in | Built by |
|---|---|---|---|---|
| 1 | **Raw** | Chat messages; the "about me" notes and each bot's own notes, as written | `chats/messages-<bot>.json`, `memory/<scope>.md` (unchanged) | You and the bots, as before |
| 2 | **Structured** | One item per saved note line, fact (`wf-facts`) and workflow summary (`wf-summaries`). Each has a kind: fact, preference, project, open-loop, decision, solution, instruction, note | The same files, plus `mem-kinds.json` (kind per item id) | `memory_save` (with `kind`), Settings, workflows |
| 3 | **Scenes** | One line per bot per day: what the chats were about (the first lines of what you asked) | `mem-scenes.json` | Automatically, hourly, and before a deep search. No AI |
| 4 | **Persona / core** | The pinned block: about you, active projects, open loops, recent decisions (max 600 characters each) | `mem-core.json` | You (Settings → Memory) and the bots (`core_memory_update`) |
| 5 | **Graph** | People, places and things, and how they connect (e.g. `Leo — goes to — St Mary's`) | `mem-graph.json` (links you or bots add); the rest is read from notes when needed | `memory_link`, Settings, plus simple patterns in notes ("X is my Y", "X goes to Y", …). No AI |

The kinds (fact, solution, instruction, …) follow Agent Zero's persistent-memory categories. Agent Zero is a reference only; its runtime isn't used.

## Recall: three tiers

1. **Core block — every message, hard cap 500 tokens.**
   - It holds the pinned sections first, then saved notes: open loops, decisions and projects ahead of other notes, newest first.
   - It ends with "(N more saved: …)".
   - `coreBlock()` in `engine/src/memory-layers/core.ts` enforces the cap in code. The final loop trims until the estimate is ≤ the cap, whatever went before.
   - This is Letta's "core memory" idea: always in context, editable by the agent, durable.
2. **`memory_recall`: quick search on demand.** BM25 keyword ranking over the core block and the structured layer.
3. **`memory_deep`: deep search on demand.**
   - Searches the structured layer, day scenes and the bot's own past chats.
   - Merges the three result lists by reciprocal-rank fusion.
   - Adds graph links that touch the query or the names in the top results.

Deep search is **never on the hot path**. DanDroid only runs it when a bot calls the tool, or when you press Deep in Settings (tested: a normal message runs no search).

## Privacy between bots

- **Shared by every bot:** about-me notes, facts, workflow summaries, the core block, the graph.
- **Private to each bot:** its own notes and its own chats, including scenes built from them. Bot A's search never returns bot B's notes or chats (tested).

## Prompt cache (Phase 1 `compress.layerCache`)

The clock ("It is Thu 3 Dec, 9:41 am") used to sit near the top of the instructions. It changed every minute, so Claude's prompt cache could rarely reuse the instructions.

With layered memory on:
- The clock moves to a final `# Right now` section.
- The cache marker goes just before it.
- Everything before it (persona, rules, skills, core block) stays the same between messages and is read from cache at 10% of the price.

The core block only changes when memory changes, so it caches too. With layered memory off, the instructions are byte-identical to before (golden test).

## MCP surface (`memory.mcpService`)

`POST /api/mcp/memory`, JSON-RPC 2.0 (MCP `initialize`, `tools/list`, `tools/call`). It needs DanDroid sign-in (owner or paired device), and answers 404 while switched off.

| Tool | Does |
|---|---|
| `memory_recall {query}` | Tier 2 over **shared** memory |
| `memory_deep {query}` | Tier 3 over shared memory + graph (no bot chats) |
| `memory_save {note, kind?}` | Adds to the shared about-me notes |
| `memory_link {from, relation, to}` | Adds a connection |
| `core_memory_view {}` | Reads the pinned block |

DanDroid's own bots don't need this endpoint: they reach the same memory through their built-in tools. It's for MCP clients on your paired devices. Bots driven by Claude Code or Codex already reach the tools through DanDroid's existing per-bot MCP server.

## Durability

- Memory is plain files in the app's private data folder. That folder is kept across app restarts, phone reboots and app updates (Android keeps app data on update). It's removed only if the app is uninstalled or its data is cleared.
- Writes are atomic (temporary file, then rename).
- Memory-layer writes go to disk at once, not after the store's usual 150 ms delay.
- Tested: normal restart, and a hard kill (SIGKILL) straight after saving, with nothing lost.

## Markdown copy with history (`memory.gbrain`)

- `memory-mirror/MEMORY.md` is the export described in [MEMORY.md.schema.md](MEMORY.md.schema.md), plus "Core memory" and "Connections" sections.
- `memory-mirror/history/<time>.md` gets a new copy only when something changed. It's checked every 10 minutes, or on "Save a version now". The last 100 are kept.
- Settings shows what changed (+/−).
- There's no Git on the phone. The copies are plain Markdown you can put in a Git repo on a computer.
- The mirror is never read back.

## Not built

- **Cognee** (`memory.cognee` stays unavailable): a Python service that needs an AI to build its graph. The graph layer and `memory_deep` cover relational questions on the phone.
- **SQLite / Postgres / pgvector / embeddings:** not available on the phone runtime. Search is local BM25, with no paid embeddings.

## Code

- `engine/src/memory-layers/`: `layers.ts` (layers 1, 2, 3, 5), `core.ts` (layer 4 + cap), `recall.ts` (tiers 2–3), `mirror.ts` (history + timer), `mcp.ts`.
- Wiring:
  - `memoryContext()` and the memory tools: `engine/src/tools/index.ts`
  - the clock: `systemPrompt()` in `engine/src/agent.ts`
  - the cache split: `engine/src/savings/prompt-cache.ts`
  - routes: `engine/src/server.ts` (`/api/memory/layers|core|search|links|history|mirror`, `/api/mcp/memory`)
