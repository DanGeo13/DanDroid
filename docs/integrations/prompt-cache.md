# Prompt caching (`features.compress.layerCache`)

**What it does:** marks the request so Claude's API can reuse what it already read. Three cache markers are used: the end of the tool list, the instructions, and the newest message. On the next call, everything up to the previous call's last marker is read from cache.

**Cost:** Claude bills cached reads at about 10% of normal input and cache writes at about 125%. A conversation of several turns saves a lot. A one-off short question can cost slightly more, and parts under the model's minimum (about 1,024 tokens) aren't cached at all.

**Applies to:** the Claude API key provider only. OpenAI and ChatGPT cache long prompts automatically; their cached-token count is now recorded in the usage ledger, but their requests are unchanged. The subscription programs (Claude Code / Codex sign-in) already cache.

**Code:** `engine/src/savings/prompt-cache.ts` (`withAnthropicCache`), used by `engine/src/providers/anthropic.ts` (`anthropicBody`). It's the last change to the request before it's sent.

**Plan name:** "LayerCache". The LayerCache project is a Python proxy and can't run inside the phone engine, so only the provider-marker part is built, natively.

**Tests:** `engine/test/token-savings.test.mjs`: the markers, plus "nothing else changes".

**Rollback:** turn the flag off. Requests go back to exactly the old bytes (golden test).
