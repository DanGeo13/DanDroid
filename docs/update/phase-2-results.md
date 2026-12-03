# Phase 2 results — proactive automations

## Acceptance checks

| Plan requirement | Result | Where it's tested |
|---|---|---|
| No autonomous action without consent configured in the UI | Each kind of action has a consent setting (Automations screen). Safe kinds default to "Just do it". Send, calendar, sign-in and rerun always ask; buying is never. "Auto" for a risky kind is refused in code and over the API. Both switches are off after install. | `proactive.test.mjs`: policy, check(); `proactive-e2e.test.mjs` |
| Daily limits enforced in code and tested | The limit is checked before every automatic action; blocked actions don't count. The AI budget is read from the usage ledger, and your own chats don't count toward it. | `proactive.test.mjs`: "daily limit and AI budget" |
| Quiet hours enforced in code and tested | Same-day and overnight windows. Workflows are held at the step and resume afterwards. Routine starts get `retryAt` = the end of quiet hours. Check-ins are held and sent after. | `proactive.test.mjs`: quiet hours, webhook, routines, check-ins |
| Full audit log of every proactive decision | The decision log records when, the source, why, what was proposed, the outcome and reason, and your answer (approved / rejected / edited) with the time. Shown on the Automations screen. Workflow steps are still in the Activity audit as before. | `proactive.test.mjs`: check(), webhook (edited, rejected), routines, check-ins |
| Approve / reject / edit gate | Workflow approvals: Approve / Reject / Edit. Only listed fields can change. | `proactive.test.mjs`: webhook (edit then approve) |
| Automations panel: list, next run, last result, edit/disable | Goals → Automations. Pause/Resume is on the panel; "change" links to the existing editors. | `proactive-e2e.test.mjs` (API); UI type-checked |
| CRON: morning brief, EOD review, weekly summary | The morning brief already exists. End-of-day review and weekly summary are one-tap suggestions, never added by themselves. | `proactive.test.mjs`: overview |
| Event triggers: webhook, new file, IMAP | Webhook and new file: done (secret, 30/hour, cleaned body). IMAP: not built (it would need a stored password); Gmail is covered via Composio. | `proactive.test.mjs`, `proactive-e2e.test.mjs` |
| Heartbeats every 15 min | Check-ins: mail, the next hour of calendar, failed automations, stale approvals. No AI. Only new items. Reruns ask first. | `proactive.test.mjs`: check-ins |
| MEMORY.md schema | `docs/memory/MEMORY.md.schema.md`, plus a read-only export. Secret-looking lines are left out. | `proactive.test.mjs`: overview / MEMORY.md |
| Flags off = unchanged | With guard rails off, workflows run exactly as before: no quiet-hour hold and no decisions logged. Webhooks 404, files don't trigger, and the authoring prompt is unchanged. The Phase 1 golden test still passes. | `proactive.test.mjs`: "guard rails off"; `token-savings.test.mjs` |
| GAIA / wake word (optional) | Not built. | — |

## Full suite

Engine type-check clean; UI type-check clean. `npm test` on the phone-like runtime (`--no-expose-wasm`, no Intl/TextDecoder): **312 tests, 310 passed, 0 failed, 2 skipped** (the same 2 skipped as before). New: `proactive.test.mjs` (11 tests), `proactive-e2e.test.mjs` (1). The Automations screen was opened in a real browser at phone width: no errors.

## Known limits

- Edit is for workflow approvals. Routine tool approvals stay Approve/Deny.
- A routine waiting on an "Ask me first" card doesn't survive a restart; the next scheduled time asks again.
- The AI budget counts API-key runs only. Subscription runs don't report tokens.
- Check-in mail uses Gmail through Composio only.
