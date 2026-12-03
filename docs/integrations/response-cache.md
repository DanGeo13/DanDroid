# Reuse identical answers (`features.mastra.responseCache`, `mastra.cacheTTLSeconds`)

**What it does:** if the exact same request (same AI, model, instructions, chat history and tools) is sent again within the time limit (default 300 s, settable 10 s – 24 h), the earlier answer is reused and no AI call is made.

**Limits:**
- Only finished text answers that asked for no actions are kept.
- At most 50 answers, in memory only, so they're gone on restart. Nothing is written to disk.
- In a normal chat a repeat rarely matches, because the history has grown. Repeats mostly happen with drafts and retries.

**Code:** `engine/src/savings/response-cache.ts`, used in `modelTurn()` in `engine/src/agent.ts`.

**Plan name:** "Mastra ResponseCache". DanDroid doesn't use Mastra (see `docs/update/01-inventory.md`), so this is a native equivalent. The flag keeps the plan's name.

**Rollback:** turn the flag off. The cache is then never read or written.
