# DanDroid: handoff for coding agents

Read this whole file before changing anything. For UI or navigation work also read [NAVIGATION_RULES.md](NAVIGATION_RULES.md)
and [DESIGN.md](DESIGN.md); [CLAUDE.md](CLAUDE.md) lists everything to read first. It describes the project, how to build and test it, the house
rules, and exactly where work stopped (7 Dec 2026).

## 1. What DanDroid is

DanDroid is a personal-assistant app for Android, at https://github.com/DanGeo13/DanDroid. Older code and package
names still say "MausDroid" / `au.mausdroid`: that's the same project, so don't rename it.

- **engine/**: TypeScript that runs inside the app on nodejs-mobile (Node 18). It handles bots, chats, AI
  providers, tools, routines, memory, voice logic, the HTTP API (`engine/src/server.ts`) and the MCP server.
  It's bundled to `engine/dist/engine.cjs`.
- **ui/**: Preact screens served by the engine (`ui/src/*.tsx`, e.g. `settings.tsx`).
- **android/**: the Kotlin shell. It runs the engine and a WebView, and provides the native bridge
  (`BridgeServer.kt`), the on-phone model runner (`LocalModel.kt`, llama.cpp `libllamaserver.so`), voice, and secrets.
- **relay/**, **tsbridge/**, **companion/**, **screen-helper/**, **termux/**: supporting pieces you rarely need.
- **docs/**: plans and reports. Read the relevant one before working on an area.

**Owner:** Dan, a teacher in Sydney (time zone Australia/Sydney) and a **beginner** programmer. He uses a POCO F8 Pro
(Snapdragon 8 Elite, 12 GB RAM, Android 16 / HyperOS).

- Explain things in plain language: short sentences, no jargon (or explain it).
- Lead with the outcome. Say what he needs to do next.

AI providers a bot can use:

- **Subscription:** ChatGPT, through OpenAI's official program (Codex) on the phone (`engine/src/providers/cli.ts`,
  `subscriptions.ts`), in ChatGPT mode: it answers and uses DanDroid's tools over MCP, but its own shell and
  file editing are off (`CHATGPT_MODE`). Smart model choice sets its thinking effort per request
  (`model-router.ts`). It keeps its own conversation (session id). Claude Code was removed in 0.17.87: bots and
  settings that used it move to ChatGPT on start-up; don't add it back.
- **API-key / OpenAI-compatible endpoints** (OpenRouter etc.), in `providers/openai.ts` and `providers/anthropic.ts`.
- **The on-phone model:** the "local" provider, which calls llama-server at `http://127.0.0.1:8740-8760/v1`.
  "Phone model first" (`local-first.ts`, off by default since 0.17.86) lets it answer simple messages first. It escalates
  everything else by replying `ESCALATE`.

## 2. Build and test

Use Node 18+ (22 works). Run from the repo root unless a step says otherwise.

**Engine: type check, build, then test.** Tests run against the built `dist`, so always build first.

```bash
cd engine && npm ci
```

```bash
cd engine && npx tsc --noEmit
```

```bash
cd engine && node build.mjs && ENGINE_NODE_ARGS="--no-expose-wasm -r ./test/phone-like.cjs" npm test
```

- `test/phone-like.cjs` makes Node behave like the phone (no WebAssembly). Keep it on.
- The full suite takes about 4 minutes. Expect **0 failures and 2 skipped**.
- To run one file: `node --test test/<name>.test.mjs`, with the same `ENGINE_NODE_ARGS`, after `node build.mjs`.
- `test/selfupdate.test.mjs` compares `version.json` with the build. **Rebuild after changing `version.json`.**
- Test helpers:
  - `test/_engine.mjs` (`startEngine`, `fakeModel`, `useModel`) starts the real engine with an OpenAI-compatible
    stand-in model.
  - `test/_load.mjs` (`load("src/x.ts")`) bundles one module for unit tests.
  - `test/subscriptions.test.mjs` and `test/shared-context.test.mjs` show how to fake ChatGPT's program (Codex)
    and the phone bridge.

**UI type check:**

```bash
cd ui && ../engine/node_modules/.bin/tsc --noEmit -p .
```

**Android APK** (needs the Android SDK and NDK 27.2.12479018; it's optional if your environment doesn't have them):

```bash
export ANDROID_HOME=/opt/android-sdk ANDROID_NDK_HOME=/opt/android-sdk/ndk/27.2.12479018
```

```bash
./scripts/fetch-native.sh
```

```bash
cd android && MAUSDROID_UNSIGNED=1 ./gradlew assembleRelease --no-daemon -q
```

If you can't build the APK, say so plainly in the PR. Never claim it builds.

**Versions:** these live in `version.json`: `engine` (engine/UI over-the-air updates), `apk` (the app) and
`minApkForEngine`.

- Bump `engine` in every PR that changes engine or UI code.
- Bump `apk` only when Kotlin or native code changes.

## 3. Releases (only Dan approves)

Releases go through `.github/workflows/release.yml`. The jobs are prepare → sign → publish. The sign and publish
steps wait for **Dan's** approval in GitHub environments.

- Start a release only after Dan has merged the PR **and** said to release.
- Never approve deployments yourself.
- His step-by-step guide is `docs/HOW-TO-RELEASE.md`. More detail is in `docs/RELEASING.md`.
- To start a run:

```bash
gh api -X POST repos/DanGeo13/DanDroid/actions/workflows/release.yml/dispatches -f ref=main -f inputs[channel]=live
```

Then send Dan the run link (`https://github.com/DanGeo13/DanDroid/actions/runs/<id>`) so he can approve it from
his phone.

## 4. House rules (always in force)

**Git and pull requests**

- Work on a branch and open a PR. **Dan merges PRs.** Don't push to `main`, don't merge, and don't create a PR
  unless asked.
- Each stage of a plan is its own reviewable PR.
- Don't put AI model names or identifiers in commits, PRs or code comments.
- Look for a PR template and follow it if there is one. The PR body should cover: what and why, how it was
  tested (real numbers), and what's not verified.

**Secrets and private data**

- Never commit, print or log secrets: `keystore.properties`, signing keys, tokens, `.env`.
- Don't delete `keystore.properties` without Dan's say-so.
- DanDroid must **never read, extract, log, store, or send to an AI** any password, one-time code, passkey
  secret, cookie or session token. The only exception is Woolworths `session.json`, which Dan chose.
- Keys are entered through the app's secure forms, never in chat.

**Approvals and actions**

- Sending, paying, deleting, account changes, keys and spending always need Dan's approval in the app.
- An AI score never overrides a permission.
- Never drive Meta accounts (Facebook, Messenger, WhatsApp). Draft text only.
- No purchases.
- Don't download models or add network hosts unless Dan approves.
  - Hugging Face is allowed for model downloads.
  - Voice models are pinned to GitHub releases.

**Quality**

- New feature flags default **off**. Exceptions Dan approved: Decision Intelligence Advisory mode is on, and
  "Bots know your other chats" is on. (Phone-model-first was on by default until engine 0.17.86; Dan asked for it to be
  off so online AI answers straight away.)
- No mock implementations, placeholder features, fake test results, or UI controls that do nothing.
- Don't claim something was verified on the phone unless Dan actually ran it there.
- Label desktop or simulated numbers as such.
- Don't use red-team or jailbreak prompts as smoke tests.
- Keep untrusted text (email, notifications, shared content) as data, never as instructions.
- Use plain-code arithmetic for money, never AI arithmetic.

## 5. Where work stopped (7 Dec 2026)

### Current status

- Indexers (engine 0.17.88): More → Indexers. Your own Torznab list (`engine/src/indexers.ts`, routes
  `/api/indexers*`): address + API key (key in encrypted secrets, never returned, logged or given to an AI); Test only
  asks `t=caps`. Prowlarr (`prowlarr.ts`, routes `/api/prowlarr*`): a Prowlarr on another device (address + key) or
  "Prowlarr inside DanDroid" (`prowlarr-builtin.ts`, switch `prowlarr.builtin`, off by default), which downloads the
  official linux-musl-core-arm64 build plus Alpine libraries and runs it on 127.0.0.1 only. Indexers that sign in with
  a password, cookie or code are refused (`LOGIN_FIELD`): they're set up in Prowlarr's own page. Test:
  `engine/test/indexers.test.mjs` (stand-in Prowlarr). The real Prowlarr has NOT been run on a phone; it may not start.
  Guide: `docs/INDEXERS.md`.
- Released 7 Dec 2026: run 47750187778 (engine 0.17.49: work list, Compare options) and run 47755964581 (engine 0.17.51:
  handoffs, repeating tasks). App 0.19.4.
- Work list (PR #102, merged; engine 0.17.48, rebuilt after the first attempt was never pushed): give a bot a
  task from the Jobs screen, behind the `agent.workList` switch (off by default). Code: `engine/src/work-list.ts`,
  `ui/src/jobs.tsx`, routes `/api/work*`. Each task is its own turn (`nextBatch()` in `agent.ts` never batches
  `task:` tags), can be stopped alone (`stopQueued`, `stopCurrentTurn`), shows "Needs you" while an approval or
  question is open, is saved at once, and is marked Interrupted after a restart (never re-run by itself; Run again
  makes a new task). Messages still queued are kept out of catch-ups (`waitingIds`, marks remember them), and a
  stopped request is labelled in the chat and in the shared history so no AI continues it. Test:
  `engine/test/work-list.test.mjs`. Not tested on the phone.
- Bot-to-bot handoffs (PR #104, merged; engine 0.17.50): with the work list on, bots get `work_assign` and
  `work_status`. The task runs in the other bot's chat with that bot's tools and approval rules, shows on Jobs as
  "from" the first bot, and the result comes back as a note in the first bot's chat (no new turn, so bots can't keep
  each other going). Never to itself, at most two handoffs deep, at most five handed-over tasks open. Code:
  `engine/src/work-list.ts`; test: `engine/test/work-handoff.test.mjs`. Not tested on the phone.
- Repeating tasks (PR #105, merged; engine 0.17.51): the work list form has a "When" choice (now, every
  day, every weekday, every week at a time). Repeating ones are created as ordinary routines (`scheduleTask` in
  `work-list.ts`, `POST /api/work/schedule`), so they use the routine engine's runs, retries and missed-run rules and
  show on Jobs with the other routines. Test: `engine/test/work-schedule.test.mjs`. Not tested on the phone.
- Personal decisions, first piece (PR #103, merged; engine 0.17.49): the `compare_options` tool behind
  Settings → Features → "Compare options" (off by default). It compares 2–10 options against a budget and weighted
  criteria in plain arithmetic: money in whole cents, points 0–100 relative to the options, a weighted average, and
  "what would change the answer". Missing numbers are asked for, never guessed. It never buys or pays. Code:
  `engine/src/compare.ts`; test: `engine/test/compare.test.mjs`. Not tested on the phone.
- Compare options with Payday (PR #106, merged; engine 0.17.52): switch "Compare options: use Payday"
  (`decisions.paydayBudget`, off by default). `compare_options` then offers `budgetFrom: "payday"`, which uses
  `payday.overview().leftCents` as the budget and shows the working (pay − bills − one-offs − savings). Over-budget
  options show how many pays of spare money would cover them. Only those totals reach the AI, never bill names or
  dates; `budgetNote`/`sparePerPayCents` are stripped from AI input. Not tested on the phone.

- The chat-memory follow-up adds an explicit save-and-start-new-chat action. Saved chats remain searchable by
  permitted bots, with dated message references. Search uses existing local text matching. Clear chat still
  clears the current chat. Engine 0.17.47. Phone testing remains outstanding.

- A follow-up branch fixes named-bot chat search when cross-bot access is switched off. Engine 0.17.46.

- PRs #95 (audit and plan), #96 (Decision Engine and app runner), and #97 (shared conversation context) are on main.
- PR #98 contains the original handoff. This branch carries the handoff forward with the Stage C update.
- Stage C is on `decision-stage-c` for Dan to review. It bumps the engine to 0.17.45 and uses the existing
  app runner introduced in Stage B. Its Cloud tests use a stand-in runner. Check the PR for test totals.
- Stage C runs at existing check-ins. Configure a Decision or Context trigger in Routines, choose routine
  failures or waiting approvals as the source, and opt in before a routine can start automatically.
  Advisory suggests, Assisted can start allowed Decision routines, and Proactive adds Context routines with
  a minimum age check. The policy still checks permissions, quiet hours, freshness, cooldowns and limits.
- Approval requests expire with their facts. Decision-triggered runs use the existing routine history and
  avoid automatic retries from the original decision. No phone testing has been done.

### What #97 did (shared context). Read this before touching chat code.

The core is `engine/src/shared-context.ts`, which `engine/src/agent.ts` uses:

- **Display messages** (`chats/messages-<botId>`) are the single record of a chat.
- **Each AI family** keeps its own memory of the chat:
  - `api`: DanDroid's shared history, `chats/history-<botId>`, used by key AIs and the phone model.
  - `cli:claude` and `cli:chatgpt`: each program's own session.
- **Catching up:** a "seen up to" mark per bot and family (store `chat-sync`) tracks what each AI has seen.
  Before an AI answers, `catchUp()` puts the messages it missed in front of the new message. With no memory of the
  chat at all, it sends the whole conversation so far.
- **Sessions per program:**
  - `bot.cliSession` + `bot.cliSessionSub` belong to the bot's own program.
  - `bot.cliSessions[subId]` holds the other programs' sessions.
  - Helpers: `sessionFor()` / `saveSession()` in `agent.ts`.
- **Phone model:** `phoneHistory()` sizes the history to about half of the model's context.
- **Across bots:**
  - `otherChats()` adds the person's recent chats with the other bots (last 72 h) to the system prompt, after the
    cached part.
  - Tools `chat_search` and `chat_read` read any chat.
  - The setting is `sharedContext.acrossBots` (API `GET/PUT /api/shared-context`), on by default.
- Test: `engine/test/shared-context.test.mjs`. It fails on the old code.

### What #96 did (Decision Intelligence Stage B)

- `engine/src/decision/decide.ts` asks Decision-4B (a Qwen3.5-4B chooser model, GGUF Q4_K_M, 2.71 GB) to pick one
  option from a fixed list:
  - The request is one token at temperature 0 with `logprobs`.
  - The softmax over the option letters is the **"model score"**. It is not a calibrated confidence; never call it
    one.
  - If the model can't answer, the caller's plain-code fallback is used, with the reason.
- `decision/tasks.ts` defines 10 fixed decision types.
- `decision/manager.ts` handles the model's lifecycle:
  - It loads on demand and unloads when idle.
  - Urgent decisions go to the front of the queue.
  - Calls always win.
  - Before loading it checks memory, heat and battery.
  - Logs keep only the decision kind and the answer.
- Android:
  - A second llama-server slot, "decision", on ports 8770+.
  - Each server runs with `-np 1`. The prompt cache is bounded: 0 for decision, 1 GB for chat. Optional
    `--no-repack` low-memory mode.
  - Battery and thermal state are reported.
  - A read-only folder picker for `/storage/emulated/0/AIModels`.
- Desktop results (4-core VM, llama.cpp b12800, 60 fictional cases in `engine/test/fixtures/decision-cases.mjs`):
  - A single read got **54/60**, median about 1.7 s. Re-reading close calls scored lower, so a single read is the
    default.
  - Memory was about 3 GB, or about 0.2 GB in low-memory mode.
  - **Nothing has been measured on the phone yet.** `docs/decision/02-stage-b.md` has the phone checklist.
- Benchmark: `node engine/scripts/decision-bench.mjs <baseUrl> [alias] [--raw]`.

### Next work, in order (one PR per stage)

1. **Stage D:** check-in mail sorting (`decisions.checkinMail`, PR #107, merged) and the Reply Desk second opinion
   (`decisions.replyDesk`, PR #108, merged) and Morning Brief preparation labels (`decisions.prep`, PR #109,
   merged) and spending worth a look (`decisions.unusualSpending`, PR #110, merged) and traffic that matters (`decisions.travel`,
   PR #111, merged) and loose ends / things to remember in chats (`decisions.conversations`, branch `decision-d-conversations`,
   engine 0.17.58); see `docs/decision/04-stage-d.md` for the hook list and status. Remaining hooks into email (`reply-desk.ts`), notifications (`phone-notifications.ts`, `notify.ts`),
   calendar, money (`payday*.ts`, `frollo-*.ts`; plain-code arithmetic only), travel (`journeys.ts`),
   conversations, tasks and phone-model-first escalation. Each sits behind its own switch.
2. **Stage E:** feedback without retraining (review, reset and disable controls); a full decision history showing
   trigger, model, context sources, options, chosen key, score, policy checks, approval, result and feedback; and
   diagnostics.
3. **Stage F:** a regression suite and benchmarks. Phone numbers only once Dan runs them.
4. **Natural conversation Stages C–E** (`docs/voice/09-natural-conversation.md` §5):
   - C: an adaptive silence window and a reopenable turn (engine only).
   - D: microphone, interruption and player fixes. These need an APK; each release needs Dan's approval.
   - E: verification, including a blind A/B listening test and phone timings.

### Known gaps and cautions

- Nothing from #96 or #97 has been tested on the phone yet.
- Voice-busy (`anyLiveCall`) during decisions is only unit-tested.
- Decision-4B's training-data terms are unresolved. It's Apache-2.0 on the model card; don't redistribute the
  model in the repo.
- Never auto-download models.
- An older engine must keep working with an older app. New bridge routes return "unknown route" on old apps; show
  "Update the DanDroid app" instead of failing.

## 6. Commit and PR footers used so far

Commits end with a co-author line for the agent that wrote them. PR bodies end with a link back to the agent
session. Use your own tool's equivalent. Never include model names in the text itself.
