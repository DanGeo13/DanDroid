# Shrink old tool output (`features.compress.contextGuru`)

**What it does:** in **earlier turns** only (before your latest message), it makes two changes to what's sent:
- a tool result is replaced by a short pointer when the same tool was later called again with the same input
- a result over 2,000 characters is cut to its first 1,200, with a note saying how much was left out

This turn's tool work is never changed, and neither is the chat saved on the phone. Only the copy sent to the AI is smaller. Images and error results are left as they are.

**Order:** it runs after `request-size.ts` (minimal tools and history) and before the response cache and prompt-cache markers.

**Code:** `engine/src/savings/tool-compact.ts`, applied by `shrink()` in `engine/src/agent.ts`. The tokens saved are written to the usage ledger.

**Plan name:** "context-guru". That project is a Go proxy service, so the idea (dropping redundant and superseded tool output) is built natively.

**Rollback:** turn the flag off.
