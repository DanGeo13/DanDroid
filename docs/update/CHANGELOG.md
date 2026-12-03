# Update plan changelog

## Phase 1 — Token savings

**Added (all flags off by default):**
- `engine/src/features.ts`: every flag named in the plan (25). Flags for later phases are listed but can't be turned on. Settings → AI → Token savings, `GET/PUT /api/features`, `POST /api/features/disable-all`.
- `compress.layerCache`: Claude API prompt-cache markers ([docs](../integrations/prompt-cache.md)).
- `compress.contextGuru`: shrinks old tool output in what's sent ([docs](../integrations/tool-output-compaction.md)).
- `mastra.responseCache` + `mastra.cacheTTLSeconds`: reuses identical answers ([docs](../integrations/response-cache.md)).
- Usage ledger, always on and passive ([docs](../integrations/usage-ledger.md)). Cache-read tokens are now read from Claude and OpenAI responses.
- `scripts/disable-all-features.ts` for support / rollback.

**Not built (reasons in [01-inventory.md](01-inventory.md)):**
- Mastra ToolSearchProcessor, Paritok, T-Zero, context-router-cli: Mastra not used; Python/Go services; or not found.
- llm-router: already exists as Smart model choice.
- snip/rtk: there's no shell tool ([docs](../integrations/shell-filters.md)).
- bocconcini, BeeLlama.cpp: no local model yet (Phase 6).

**Results:** [phase-1-results.md](phase-1-results.md).

**Rollback:** all flags off restores the old requests byte for byte (golden test). Use "Turn all off" in Settings, the API, or `scripts/disable-all-features.ts`. To remove the code, revert this phase's PR. The ledger file can stay or be deleted.

## Phase 2 — Proactive automations

Built on DanDroid's existing routines, workflows, approvals and quiet hours. There's no second scheduler.

**Added (all flags off by default):**
- `proactive.codo`, automation guard rails ([docs](../integrations/automation-guard-rails.md)):
  - consent per kind of action (auto / ask / never; risky kinds always ask; buying is never)
  - daily action limit (20)
  - daily AI budget for automations (200k tokens)
  - quiet hours hold automatic actions until they end
  - a decision log of every automatic decision (why, what was proposed, the outcome, your answer)
- **Edit before approving** for workflow approvals: email to/subject/body, calendar title/start/location, notification text.
- `proactive.codo` also enables **webhook** and **new-file** workflow triggers ([docs](../integrations/webhook-file-triggers.md)).
- `proactive.heartbeats`, check-ins ([docs](../integrations/check-ins.md)):
  - every 15 minutes, no AI: new unread mail, events in the next hour, failed automations, things waiting on you
  - one summary only when something is new
  - failed routines are offered again, with approval
- **Automations screen** (Goals → Automations):
  - waiting approvals (Approve / Reject / Edit)
  - guard rails and consent
  - check-ins
  - every routine and workflow, with its next run, last result and pause/resume
  - suggested end-of-day review and weekly summary (added only on tap)
  - the decision log
- **MEMORY.md export** (`GET /api/memory-export.md`), read-only ([schema](../memory/MEMORY.md.schema.md)). Secret-looking lines are left out.
- Usage ledger rows now carry `source: "you" | "automation"`.
- Existing morning brief: unchanged (it's already a routine). With guard rails on, it follows them like any routine.

**Not built:**
- IMAP watcher: it would need a stored mail password. Gmail is already covered via Composio.
- OpenDuet: CopilotKit's hosted service. Approvals are native instead.
- GAIA / wake word: a large server platform, and an APK change. Optional in the plan; left for later.

**Results:** [phase-2-results.md](phase-2-results.md).

**Rollback:** turn both switches off ("Turn all off" or `scripts/disable-all-features.ts`). Routines, workflows and the authoring prompt then behave exactly as before (tested). To remove the code, revert this phase's PR. These files can stay or be deleted: `proactive-policy.json`, `proactive-decisions.json`, `heartbeat.json`, `wf-hooks.json`.

## Phase 3 — Memory

Built natively on DanDroid's own files: SQLite, Postgres and Python services can't run in the phone's runtime. Architecture: [docs/memory/architecture.md](../memory/architecture.md).

**Added (all flags off by default):**
- `memory.eidetic`, layered memory ([docs](../integrations/layered-memory.md)):
  - five layers: raw, structured (with kinds), day scenes, core, graph
  - three recall tiers: a core block on every message capped at **500 tokens**; `memory_recall` on demand; `memory_deep` on demand, fusing notes, scenes, the bot's own chats and the graph
  - `memory_link` for connections
  - the clock moves to the end of the instructions so the rest is prompt-cached
- `memory.lettaCoreBlock`: pinned core memory with four parts, editable in Settings and by bots (`core_memory_update`), inside the same cap ([docs](../integrations/core-memory.md)).
- `memory.gbrain`: Markdown memory with dated history and a diff view ([docs](../integrations/memory-history.md)).
- `memory.mcpService`: shared memory over MCP for paired devices; shared memory only ([docs](../integrations/memory-mcp.md)).
- Settings → Memory → Layered memory: switches, what's sent each message and its size, pinned memory, search, connections, history.
- The MEMORY.md export gains "Core memory" and "Connections" sections, only when they have content.
- Bots keep their own notes and chats private from each other. Shared memory is shared.

**Not built:**
- Cognee: a Python service that needs an AI for its graph. `memory.cognee` stays unavailable; the native graph covers relational questions.
- SQLite / pgvector / embeddings: not on the phone runtime. Search is local BM25.

**Results:** [phase-3-results.md](phase-3-results.md).

**Rollback:** turn the four switches off ("Turn all off" or `scripts/disable-all-features.ts`). Your notes then go with every message as before, and the instructions are byte-identical (golden test). Revert the PR to remove the code. These can be deleted: `mem-kinds.json`, `mem-scenes.json`, `mem-core.json`, `mem-graph.json`, `memory-mirror/`. Your notes files are never changed by Phase 3, except that `memory_save` / MCP save append to them as before.

## Phase 4 — UI

Built with DanDroid's own components. No new dependencies.

**Added (all flags off by default):**
- `ui.nebula`, new screens ([docs](../integrations/new-screens.md)): a bar on the home screen with
  - **Approvals**: bot requests, questions and automation steps in one list; Approve / Reject / Edit
  - **Automations**: New / Edit / Delete routines, Delete workflows, a 7-day schedule
  - **Memory**: layered memory, notes, facts, MEMORY.md preview and download
  - **Usage**: the ledger, savings per setting, by who / AI service / model / day
- `ui.pant`, swipe and pull gestures on those screens ([docs](../integrations/mobile-gestures.md)).
- Engine: `GET /api/automations/schedule`; the ledger adds `byProvider`, `byModel`, `bySource`; waiting automation items add `cardId`.
- Build: code splitting. Each new screen downloads on first open.

**Not added:** the preact-nebula-ui and pant libraries (reasons in [phase-4-results.md](phase-4-results.md)).

**Fixed:** removing a memory connection (Phase 3) didn't work over HTTP; the route was shadowed.

**Results:** [phase-4-results.md](phase-4-results.md).

**Rollback:** turn both switches off ("Turn all off" or `scripts/disable-all-features.ts`). The home screen and existing screens are then as before. Revert the PR to remove the code. Nothing new is stored.

## Phase 8 — Voice (re-based)

**Pre-work:** [docs/voice/00-current-state.md](../voice/00-current-state.md). The plan's baseline didn't match: calls already have partial words, speech detection, silence endpointing, rule-based turn detection and interruptions, and there's no Mastra. Re-based plan: [docs/voice/08-plan.md](../voice/08-plan.md) (model downloads from GitHub releases only).

### Step A — voice timing (8.7)
- Every spoken call reply and interruption is written to the usage ledger: AI response time, time to first sound, whole turn, interrupt speed, listening/speaking path, tokens. Numbers only ([docs](../integrations/voice-timing.md)).
- `GET /api/usage-ledger/voice`; Usage screen → Voice calls, against the Phase 8 targets.
- No switch (passive, like the ledger) and no new calls to the phone.
- **Results:** [docs/voice/08-results.md](../voice/08-results.md).
- **Rollback:** revert the PR. Voice rows don't affect token totals.

