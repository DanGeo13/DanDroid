# Usage ledger (always on)

**Records:** one row per AI call made with an API key:
- time, turn id, bot, provider, model, model tier
- tokens in / out, prompt-cache reads / writes
- whether the answer was reused
- estimated tokens saved by each step
- which flags were on

**Never records:** message text, tool input or output, keys.

**Storage:** `<data>/usage-ledger.json`, the last 3,000 rows. The phone's Node 18 engine has no SQLite, so it uses the engine's atomic JSON store, which survives restarts.

**Read it:**
- `GET /api/usage-ledger?days=30`, a read-only summary: totals, billed-equivalent input, savings per step, by day, recent rows
- Settings → AI → Optional features → Saving AI use

**Not counted:** subscription programs (Claude / ChatGPT sign-in) report only "% of limit used", which `usage-limits.ts` already tracks.

**Code:** `engine/src/usage-ledger.ts`, written from `modelTurn()` in `engine/src/agent.ts`. A ledger error never stops a reply.

**Rollback:** not needed. It's passive and changes no request.
