# Phase 1 results — token savings

## What the numbers are

The ledger only starts filling once this version is on the phone, so there are no real before/after numbers yet. Below is a **simulated** representative workload, computed by the test suite (`engine/test/token-savings.test.mjs`, "representative workload"):

- a 6-turn chat with 12 tools; each turn makes a tool call and gets an answer, and one tool result is long
- 12 AI calls in total
- tokens estimated at 4 characters ≈ 1 token
- Claude's caching rules applied to the markers DanDroid sends: what the previous call sent is read from cache at 10%, the new part is written at 125%

**"Billed-equivalent input"** = input tokens weighted by those prices. It's for comparison, not a bill.

| Setting | Billed-equivalent input tokens (12 calls) | Change |
|---|---|---|
| All flags off (today's behaviour) | 46,104 | — |
| `compress.layerCache` on | 10,590 | −77% |
| `compress.layerCache` + `compress.contextGuru` on | 7,922 | **−83%** |

The response cache isn't in this table. In a normal chat the history grows, so a repeat rarely matches exactly; it helps with drafts and retries.

## Where it applies

- **Claude API key:** prompt caching applies in full.
- **OpenAI / ChatGPT API key, OpenRouter and others:** only the tool-output shrinking applies. OpenAI already caches long prompts automatically, and the ledger now records those cached tokens.
- **Subscription sign-in (Claude Code / Codex programs):** these programs manage their own requests and already cache, so these flags don't change them.

## Checks

| Acceptance check | Result |
|---|---|
| All features default off, except the ledger | ✅ test "every flag is off by default" and e2e "all off after install" |
| No change with all flags off | ✅ Golden set: Claude, OpenAI and OpenRouter request bodies are **byte-for-byte identical** to those captured from `main` before this change (`engine/test/fixtures/golden-requests.json`) |
| Token reduction ≥ 40% with all Phase 1 flags on | ✅ 83% on the simulated workload above |
| Ledger always on, survives restart | ✅ e2e: calls recorded with flags off and on; ledger and flags kept after an engine restart |
| Full existing test suite | see the PR description |

## Real numbers

After a week of use with the flags on, read Settings → AI → Token savings, or `GET /api/usage-ledger?days=7`. Those numbers come from Claude's own reported cache reads, not estimates. They'll be added here.
