# Phase 3 results — memory

## Acceptance checks

| Plan requirement | Result | Where it's tested |
|---|---|---|
| Memory survives app restart, device reboot and OS update | Memory is plain files in the app's private data folder. Android keeps that folder across reboots and app updates. Writes are atomic, and memory-layer writes go to disk at once. Tested: normal restart, and a **hard kill (SIGKILL) straight after saving** — the pinned block, connections, history and search all came back. A real phone reboot or OS update can't be run in CI; to the app they're the same as a restart. | `memory-layers-e2e.test.mjs` |
| Per-turn injected memory ≤ 500 tokens (hard cap, enforced) | `coreBlock()` stops adding lines at the cap and ends with a final trim loop. Tested with 400 long notes plus every pinned section full (590 characters each), with a 120-token cap, and on the real engine by measuring what the stand-in AI received. | `memory-layers.test.mjs`, `memory-layers-e2e.test.mjs` |
| Deep retrieval on demand only, never in the hot path | Only the `memory_deep` tool and the Deep button run it. A normal message runs no search (checked on the real engine). | `memory-layers-e2e.test.mjs` |
| `docs/memory/architecture.md` documents all five layers + MCP surface | Done. | — |
| 3.1 Eidetic: five layers, three-tier recall, prefix-cache | Rebuilt natively on DanDroid's files (no SQLite on the phone). The clock moved after a cache break, so the instructions and core block are prompt-cached. | `memory-layers.test.mjs` |
| 3.2 Cognee | Not built (Python + AI graph building). The native graph layer and `memory_deep` answer relational questions. | — |
| 3.3 GBrain | Markdown mirror with dated versions and a diff (no Git on the phone). | `memory-layers.test.mjs`, e2e |
| 3.4 MCP Memory Service | `POST /api/mcp/memory` serves shared memory only; each bot's notes and chats stay private. | `memory-layers.test.mjs`, e2e |
| 3.5 Letta core memory / Agent Zero patterns | Pinned core block (four parts, editable by you and bots, inside the cap). Agent Zero's categories (facts, solutions, instructions) became memory kinds. | `memory-layers.test.mjs` |
| Flags off = unchanged | Same notes sent, same tools, same instructions. The Phase 1 golden test (byte-identical requests) still passes. | `memory-layers.test.mjs`, `token-savings.test.mjs` |

## Size of memory sent with each message

| | Before (flags off) | Layered memory on |
|---|---|---|
| Memory sent with every message | All notes, up to ~10,000 characters ≈ **2,500 tokens** | At most **500 tokens** |
| The rest | Not reachable once the notes outgrow the limit (the oldest are cut off) | Found on demand by `memory_recall` / `memory_deep` |
| Prompt cache (Claude API key, `compress.layerCache`) | The clock near the top changed every minute, so the instructions were rarely reused | The clock is last, so the instructions and memory block are read from cache |

## Full suite

- Engine and UI type-check clean.
- `npm test` on the phone-like runtime: **320 tests: 317 pass, 1 fail, 2 skipped.**
- The one failure is `call-session.test.mjs` "live call … the rest of the answer was dropped". It's an **existing timing flake**: it also failed 2 of 6 runs on the Phase 2 code without any Phase 3 changes, and passes when re-run.
- New tests: `memory-layers.test.mjs` (7) and `memory-layers-e2e.test.mjs` (1).
- The Settings → Memory screen was opened in a real browser at phone width: no errors.

## Known limits

- Search matches words, not meaning (no embeddings on the phone).
- Connections found in notes use simple English patterns. Bots and you can add any connection directly.
- Day scenes are the first lines of what you asked each day, not an AI summary.
- With only Pinned core memory on (layered memory off), the pinned block is added to the usual notes. The 500-token cap then covers the pinned block, not your notes.
