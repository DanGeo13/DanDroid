# Decision Intelligence — Stage B: the Decision Engine and model runner

> Since engine 0.17.90 Decision Intelligence no longer uses an on-phone model: plain rules decide first, then ChatGPT (quick). This file is kept as history.

Stage B adds the parts everything else will build on. Nothing in DanDroid acts on a decision yet: the only caller
is the "Test a decision" box in Settings. Stages C–F connect it to routines, notifications, email, travel and
finance, always behind the existing policy checks.

## What's in it

| Part | File | What it does |
|---|---|---|
| Decision Engine | `engine/src/decision/decide.ts` | Builds the model-card request (fixed system line, JSON `{state, question, options}`, one token, temperature 0, `logprobs`), turns the letter scores into a per-option **model score**, and returns the caller's plain-code fallback with a reason when it can't answer. |
| Decision types | `engine/src/decision/tasks.ts` | 10 fixed question/option sets (notification, email kind, needs reply, commitment, memory, preparation, travel alert, unusual transaction, escalate, priority). Callers pass facts only; they can't add options. |
| Lifecycle manager | `engine/src/decision/manager.ts` | Loads on demand, unloads after idle minutes, one decision at a time with urgent ones first, cancellable. Checks before loading: mode, model chosen, call in progress, free memory, heat, battery. Logs kind + answer only, never the facts. |
| Second runner slot | `android/.../LocalModel.kt` | The app can now run the chat model and the Decision model side by side (ports 8740+ and 8770+). Decision runner: one slot, no prompt cache; low-memory mode reads the model straight from the file. Reports battery, charging, thermal status and power saver. The chat runner's prompt cache is now capped at 1 GB. |
| AIModels folder | `MainActivity.kt`, `LocalModel.kt` | Read-only access to one folder the user picks (opens at `/storage/emulated/0/AIModels`). Lists `.gguf` files; copying one into DanDroid uses the existing import. No All-files access, no downloads. |
| Settings → AI → Decision Intelligence | `ui/src/settings.tsx` | Mode (Disabled / Advisory), model, folder, status, memory/battery/heat, test a decision, performance and battery options, recent decisions, unload. |
| API | `engine/src/server.ts` | `GET/PUT /api/decision`, `POST /api/decision/test`, `POST /api/decision/unload`, `GET/PUT /api/local-model/folder`. |

Assisted and Proactive modes aren't offered yet: they need the policy wiring in Stage C, and the spec rules out
controls that do nothing.

## Measured on desktop (not the phone)

All numbers below come from a 4-core cloud VM running the same llama.cpp version as the app (b12800), the
published `decision-4b-Q4_K_M.gguf` (2.71 GB, SHA-256 `d67a3c72…6d0c7`), and the 60 fictional DanDroid cases in
`engine/test/fixtures/decision-cases.mjs`. **Phone speed and memory are not measured yet.**

| Setting | Right answers | Notes |
|---|---|---|
| One reading (default) | **54/60 (90%)** | median about 1.7 s per decision |
| Re-read close calls (margin < 0.35) in rotated orders | 51/60 | rotations turned right answers into "unsure" |
| Re-read close calls (margin < 0.1) | 53/60 | |

So the default is one reading, with close calls flagged `lowMargin` for the caller to treat with care. "Double-check
close calls" stays available as an option, off by default.

Scores are softmax over the option letters. They're labelled **model score** everywhere and are not a measured
chance of being right.

### Memory

| llama-server flags | Process memory |
|---|---|
| defaults (4 slots, 8 GB prompt cache) | grew to 13.4 GB RSS over the 60 cases |
| `-np 1 --cache-ram 0` | about 3 GB anonymous memory, stable |
| `-np 1 --cache-ram 0 --no-repack` (low-memory mode, default) | about 0.2 GB anonymous memory, about 5% slower on x86 |

The same unbounded cache also affected the chat runner, which now runs with one slot and a 1 GB cache.

## Tests

- `engine/test/decision-engine.test.mjs` — 13 tests: request format, task validation, score reading, fallback on
  invalid output, timeout, double-check disagreement, injection text staying inside `state`, and end-to-end runs
  through the engine with a fake phone bridge and a fake decision server (loading, readiness checks, unload, old app).
- `engine/scripts/decision-bench.mjs <baseUrl> [alias] [--raw] [--close=N]` — the accuracy/speed run above, against
  a real runner. Say where it ran when reporting numbers.

Not covered by an automatic test yet: the "call in progress" check end to end (it's unit-tested through
`setVoiceBusyForTests`).

## To check on the POCO F8 Pro after release

1. Settings → AI → Decision Intelligence → Choose the AIModels folder → Copy `decision-4b-Q4_K_M.gguf` into DanDroid.
2. Choose it as the Decision model, open "Test a decision", press Decide. Note the first (loading) time and the
   next few times.
3. Try low-memory mode on and off with the chat model running; note free memory and any slowdowns.
4. Try "As a background decision" while on a call: it should answer with plain code ("waited for a call").
