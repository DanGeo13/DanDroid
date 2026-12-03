# 01 — Inventory (repo scan for the "DanDroid Update" plan)

Scanned `main` at bdad152 on 2026-12-03. This page records what is actually in the repo, so each phase can be planned against real code.

## The plan's assumptions vs the repo

| Plan assumes | Repo actually has | Effect |
|---|---|---|
| Bot engine "built on Mastra" | **No Mastra.** The agent loop is hand-written: `engine/src/agent.ts`, with providers in `engine/src/providers/{anthropic,openai,cli}.ts`. The engine has 2 runtime dependencies (`blakejs`, `tweetnacl`) | "Extend Mastra, don't replace it" has nothing to extend. Mastra `ResponseCache` / `ToolSearchProcessor` would mean *adding* Mastra |
| Modern Node on the phone | **nodejs-mobile 18.20.4** (`scripts/fetch-native.sh`), run with `--no-expose-wasm`. No `TextDecoder`, no full `Intl`, no `node:sqlite` | Mastra (needs Node 20+), WASM SQLite and native SQLite modules can't run in the engine. Moving to newer Node is an **APK change** |
| Android shell in Compose | Kotlin with **Views** (`MainActivity.kt` uses `setContentView`) | Phase 5 Compose work starts from Views |
| Go "networking/aux" helpers | One Go binary: `tsbridge/` (Tailscale tsnet) | — |
| Don't add Composio / Tailscale | Both are **already in**: `engine/src/composio.ts`, `TailscaleManager.kt`, `tsbridge/` | Nothing to add. Removing them was not asked |
| llama.cpp built locally | **Not present** | BeeLlama.cpp "switch the build" has no build to switch. It would be a new local-model feature (Phase 6) |
| `MEMORY.md` memory | `engine/src/memory.ts` (notes: shared "about-me" + per bot) and `engine/src/workflow/facts.ts` (facts, run summaries, Forget) | MEMORY.md would be a new export/format |

## Entry points

| Thing | Where |
|---|---|
| Engine start | `engine/src/main.ts` (starts server, scheduler, workflow triggers) |
| Agent loop | `engine/src/agent.ts` → `sendToBot()` → provider `turn()`; usage events → `usage-limits.ts` `noteUsage` |
| System prompt | `agent.ts` `systemPrompt()` |
| Config loader | `engine/src/config.ts` (values from the Android shell); user settings in `engine/src/settings.ts`; storage in `engine/src/store.ts` (atomic JSON files) |
| HTTP API | `engine/src/server.ts` |
| Tools | `engine/src/tools/index.ts` (+ `web.ts`); workflow allow-list `engine/src/workflow/tools.ts` |
| Preact entry | `ui/src/main.tsx` (screens in `ui/src/*.tsx`) |
| Kotlin boundaries | `EngineService.kt` (foreground service running Node), `NodeRuntime.kt`, `BridgeServer.kt` (engine ↔ phone features), `LoginActivity.kt`, `BackgroundBrowser.kt`, `Updater.kt` (OTA bundles) |
| Tests | `cd engine && node build.mjs && ENGINE_NODE_ARGS="--no-expose-wasm -r ./test/phone-like.cjs" npm test` |

## What already covers parts of the plan

| Plan item | Existing DanDroid code |
|---|---|
| llm-router (pick the cheapest capable model) | `model-router.ts`: light / standard / heavy, rule-based, no extra AI call |
| Paritok-style trimming (tool schemas, old history) | `request-size.ts`: only needed tools, shorter descriptions, older history summarised |
| Output limits | `output-cap.ts` |
| Fallback between AIs | `fallback.ts` |
| Usage tracking | `usage-limits.ts` (subscription limits); provider turns report input/output tokens |
| Proactive runs with consent (Codo-like) | `routines.ts`, `scheduler.ts`, `workflow/triggerManager.ts` (schedule, Gmail, calendar), `approvals.ts` + `workflow/approvalQueue.ts`, `workflow/auditLog.ts`, quiet hours in `settings.ts` / `notify.ts` |
| Approvals UI | Cards on every screen + `ui/src/goals.tsx` (Goals, Activity) |
| MCP | `mcp-server.ts` (DanDroid as MCP server), `mcp.ts` (client) |
| Skills marketplace | `skills.ts` (SKILL.md GitHub search, install) |

## Biggest token win not yet used

`providers/anthropic.ts` sends **no prompt-cache markers** (`cache_control`). The system prompt and tool definitions are resent in full on every turn. Anthropic prompt caching bills cached input at about a tenth of the normal price. This is native to the API: no new dependency, works on Node 18. It's the realistic route to the plan's "40–80%" on Claude API turns. Subscription (CLI) turns are already cached by the CLI.

## Named projects: what they are

From public listings, not tested:

| Name | What it is | Fits the phone engine? |
|---|---|---|
| Paritok | Python proxy + a 4B compression model; Apache-2.0 | No (Python + 4B model). Its ideas (tool filtering, history summary) are partly in `request-size.ts` |
| context-guru | Go proxy, Apache-2.0; reports ~13% billed-cost cut | Not in-process (Go service). Ideas can be ported |
| LayerCache | Python semantic-cache proxy, MIT | No (Python) |
| T-Zero | No project found | — |
| Mastra ResponseCache | Real Mastra input processor (TTL 300 s) | Only with Mastra (Node 20+) |
| Mastra ToolSearchProcessor | No documentation found | — |
| OpenDuet | CopilotKit project (not Mastra); needs CopilotKit Intelligence for memory | Conflicts with "self-hosted" |
| BeeLlama.cpp | Real llama.cpp fork (KV-cache quantisation) | Only once there's a local model build (Phase 6) |
| "Eidetic" 5-layer SQLite memory | No exact match; closest is Mnemosyne (SQLite + sqlite-vec) | Needs SQLite: not available in Node 18 without an APK change |

Not yet checked: llm-router, context-router-cli, snip/rtk, bocconcini, Codo, n8n-claw, GAIA, Cognee, GBrain, MCP Memory Service, Letta, Agent Zero, preact-nebula-ui, pant, ADK for Android, Koog, AgentsKit, termux-llamacpp, slim-framework.
