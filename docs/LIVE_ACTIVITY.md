# Live activity, who did the work, and Local AI only

Part 1 of the agentic upgrade (requirements 27–33 and 45, priority 1). Later parts build on these pieces.

## Chat scrolling (`ui/src/follow.ts`)

**Root cause of the hidden "working" dots:** the chat scrolled to the end only when the number of messages or the
last message's text changed. The dots appear a moment after your own message, in a separate update, so they landed
below the visible area. The keyboard opening shrinks the list without changing any message, so that was missed too.
And it always forced you to the end, even while you were reading back.

**Fix:** follow by geometry, not by timers. A `ResizeObserver` watches the list's content and its visible height. If
you were at the end (within 48px), any change (a message, a streamed word, a new activity step, the keyboard) puts
you back at the end. Scrolling up stops following and shows **Back to live activity** (or **Back to latest**).
Sending a message follows again. Reduced motion: the button jumps instead of gliding. The list sits above the
composer, so nothing new is ever behind it; the page already resizes for the keyboard
(`interactive-widget=resizes-content`).

## Activity events (`engine/src/activity.ts`)

One **task** per request, holding **steps**. Each step has: task id, step id, optional parent, time, stage
(understand, context, calendar, finance, verify, approval…), source by name, capability (picks the pictogram), the
provider that did it, status (queued, running, completed, waiting, verifying, retrying, repairing, approval,
input, failed, cancelled, blocked), a short summary, progress only with real counts, evidence and considerations
(fact or inferred), error, retries and end time.

Steps are created only by the code doing the work:

| Where | Step |
|---|---|
| `modelTurn`, `runCliTurn` (agent.ts) | "Understanding your request · Claude", then "Working out the reply · …" for later calls |
| `runTool` and ChatGPT tool events | the tool in plain words with its real source (`describeTool`): "Reading transportnsw.info", "Checking upcoming calendar events" |
| approval cards (approvals.ts) | "Waiting for your OK: …" until you answer |
| a switch to a backup AI | "ChatGPT didn't answer, so trying OpenRouter" (retrying) |
| on-phone specialists (intelligence/assistant.ts) | each progress line becomes a step |
| Local AI only refusing | "Needs you: …" (input), task blocked |

No timers, no guessed progress, no prompts, model reasoning, keys or raw tool output in a step. Tasks are kept (the
last 60) so a finished request can be opened from its reply ("How this was done"), and a task left running when
DanDroid stopped is marked stopped at the next start. Ideas (not code) from AG-UI's run/step/tool-call events.

API: `GET /api/live-activity?botId=`, `GET /api/live-activity/task/:id`; live changes arrive as `activity` events.

## Who did the work (requirement 45)

Every step records its provider: built-in function, local TypeScript, local AI, information service, browser,
ChatGPT building, ChatGPT reviewing, or online AI (Claude Code building/reviewing only appears in history from before 0.17.87). Usage is counted per provider per
day (`GET /api/policy` → `usage`), plus calls refused by Local AI only. Settings → AI shows the last 7 days.

## Local AI only (`engine/src/policy.ts`)

Two domains. **Operational** (chat, routines, drafts, calls, summaries): with Local AI only on, only an AI on your own
devices (this phone, or your computer over Tailscale or your home network) or plain code may do it. **Development**
(applying a DanDroid improvement, reviewing a workflow run, drafting a repair): ChatGPT stays allowed.
Information services (web search, transport, weather) aren't AI and aren't limited.

The check (`checkInference`) runs at every point an AI is called: `modelTurn`, `runCliTurn`, `writeDraft` and
`isolatedSubscription`. With the switch on, a bot's turn uses only local AIs and never walks the online backup list;
with none available it stops with a plain message and a "needs you" step. `engine/test/live-activity.test.mjs` fails
if any file other than agent.ts (guarded), models.ts (the Settings connection check) or the phone's own model runner
calls an AI directly, or if a guarded function loses its check.

**Default: off.** The requirement makes this mandatory, but the on-phone AI hasn't been tested on Dan's phone yet
(PR #120), and switching it on with no working local AI would stop every bot (the NO BREAK rule). Switch it on in
Settings → AI → Local AI only once the on-phone AI answers there.
