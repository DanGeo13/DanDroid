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
