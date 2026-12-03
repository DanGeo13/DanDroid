# New screens (`features.ui.nebula`)

**What it does:** adds a bar above the bottom navigation on the home screen with four screens. Each one is downloaded only the first time you open it.

- **Approvals:** everything waiting on you in one list: bots asking to do something, bots asking a question, and automation steps. Approve, Reject, or (for automation steps that send something) **Edit** the email, event or message first, then approve. The number on the tab is how many are waiting.
- **Automations:** the Phase 2 Automations screen plus:
  - **+ New routine**, **Edit** and **Delete** for routines (the same editor as Settings → Routines & alerts, in a panel)
  - **Delete** for workflows (workflows are still changed on the Goals screen)
  - **Schedule: next 7 days**: every run due in the next week, grouped by day (`GET /api/automations/schedule?days=7`)
- **Memory:** layered memory (Phase 3), the notes MEMORY.md is built from (about you, and each bot's own notes), remembered facts with Forget, and a MEMORY.md preview and download.
- **Usage:** the usage ledger: calls, tokens, cache use, what each token-saving setting saved (and whether it's on), who used it (you or automations), by AI service, by model, per day, and the latest calls. API-key calls only: subscriptions don't report tokens.

**Nothing new can act by itself.** Every button is your answer; deleting asks first. Swipe gestures are a separate switch ([mobile-gestures.md](mobile-gestures.md)).

**Plan name:** preact-nebula-ui. Built with DanDroid's own components instead: the library would add roughly 56 KB and expects Tailwind styling that DanDroid doesn't use. No new dependencies.

**Size:** the four screens together add about 9 KB gzipped, loaded on demand. Startup grows by about 4 KB gzipped. Details in [phase-4-results.md](../update/phase-4-results.md).

**Engine changes (all read-only or existing actions):**
- `GET /api/automations/schedule?days=N` (new, read-only)
- `GET /api/usage-ledger` adds `byProvider`, `byModel`, `bySource`
- `GET /api/automations` waiting items add `cardId`, so the same request isn't listed twice

**Rollback:** switch off. The bar disappears and the old screens are unchanged (Automations' back button returns to Goals again). Revert the PR to remove the code.
