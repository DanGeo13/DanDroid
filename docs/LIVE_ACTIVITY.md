# Live activity and who did the work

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

No timers, no guessed progress, no prompts, model reasoning, keys or raw tool output in a step. Tasks are kept (the
last 60) so a finished request can be opened from its reply ("How this was done"), and a task left running when
DanDroid stopped is marked stopped at the next start. Ideas (not code) from AG-UI's run/step/tool-call events.

API: `GET /api/live-activity?botId=`, `GET /api/live-activity/task/:id`; live changes arrive as `activity` events.

## Who did the work (requirement 45)

Each step records who did the work. DanDroid distinguishes built-in functions, code running on the phone,
information services, the browser, AI on your own network and online AI. It also tracks ChatGPT development work.
