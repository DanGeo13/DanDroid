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
