# On-phone specialists

DanDroid's typed chat tries a team of on-phone specialists first, with version-specific workflow supervision. The existing single-model setting, decision runner, provider choices and saved chats are retained. Automatic routing and explicit-only external inference are the defaults.

## How the team works

The five models work as a mixture of agents run by plain code: a dispatcher (plain code) sorts each request, expert roles do the work, and plain code checks it and keeps the record. It is not one merged model. Everything runs on this phone (the POCO), one model in memory at a time. Code: `orchestrator.ts` (dispatcher and levels), `roles.ts` (roles and measured results), `tasks.ts` (saved task graphs) and `assistant.ts` (runs the patterns).

**Expert roles** (`roles.ts`). Each role has its own instructions, a narrow duty, what it may use, the shape of its answer, a done-when check, a context budget and a retry limit.

| Role | Default model | Duty | Answer, checked by plain code |
|---|---|---|---|
| Dispatcher | Plain code | Sorts the request: kind, difficulty, experts, facts to fetch | Not a model: instant and repeatable |
| Planner | Phi-4 Mini Reasoning | Breaks the goal into up to 5 steps with done-when checks | JSON plan; unusable plans are retried once, then skipped |
| Builder | Qwen3.5-4B | Does the work with permitted read-only lookups | Text; never accepted without the inspector |
| Inspector | Granite 4.1 3B | Decides what a correct answer needs, then checks the draft | JSON verdict; unreadable counts as a fail, never a pass |
| Communicator | Gemma 4 E2B | Writes the checked answer clearly | Text; if it adds any figure, the checked wording is used instead |

These are starting points. Each piece of role work is recorded (accepted or not, first try or not, time). A role moves to another model only when that model has at least 8 runs and at least 15 points more accepted work than the default, or when you choose one in Settings. Model weights are never changed.

**Levels and patterns.**

| Level | Pattern | What happens |
|---|---|---|
| 0 | Plain code | TypeScript answers from DanDroid's data: clock, weather warnings, upcoming bills, duplicate events. No model. |
| 1–2 | Direct | The best tested specialist answers, using lookups if needed. Simple requests never get the full team. |
| 3 | Plan, do, check, write up | Planning requests: planner → builder → inspector → communicator. |
| 3 | Two independent analyses | Money and logic: two builders from different families answer separately from the same evidence. The inspector compares them and treats disagreements as problems (agreement alone isn't proof). On one phone the second runs after the first. |
| 4 | Proposal and critic | "Double-check" requests: the builder proposes, and an inspector from another family works out what the evidence supports and looks for flaws. |
| 5 | ChatGPT | Your ChatGPT subscription, only when asked by name ("ask ChatGPT …"). Claude Code was removed in 0.17.87. |

**Fix and recheck.** When the inspector fails the work, or plain code finds figures that aren't in the evidence, the builder gets the specific problems and corrects its work, and the inspector checks again. A second failure changes approach: a builder from another family tries. After 2 corrections the answer is given with "Not fully verified" and the open problems, never as checked.

**Saved tasks** (`tasks.ts`). Team work is a small dependency graph, saved after every step: each step's role, model, device, tries, output and a note, plus the task's verified facts, unchecked assumptions (never saved as memories), history and corrections. Plain code decides what runs next. If DanDroid restarts mid-task, the task shows as interrupted with its finished steps kept; **Resume** in Settings continues it without repeating finished steps. You can also pause or cancel a task there. A paused task finishes its current step and starts nothing new.

**Fewer reloads.** After a successful step, a specialist stays loaded for 45 seconds (Settings: off, 45 seconds or 2 minutes), so the next step with the same model doesn't reload it. A failure unloads at once. The ordinary on-phone AI and the decisions model always get the memory first: they unload a waiting specialist before they start.

Before any model answers, plain code fetches the facts the request needs (bills for money questions, weather warnings and transport status for update checks, today's duplicates for calendar questions). Results go into a shared world state with their source, time, freshness, verification and uncertainties (`world.ts`). A fresh entry is reused by the next request instead of being fetched again. Settings lists what is shared and whether it is still fresh. The checker receives a structured handover: objective, evidence, constraints, completed steps, outstanding steps and the proposal. A choice in **Expert responsibilities** changes the lead for that kind of request.

The chat's live activity shows each step with who did it and why: the plan ("Multi-step planning: Qwen3.5-4B leads, Phi-4 checks (Team)"), which model is working and why it was picked ("best tested for this", "your choice for this", "standing in for the usual specialist"), lookups, the check and how the two answers were reconciled.

**When the bot's usual AI answers instead.** Specialists are on by default, but they only run once a model has passed its test on the phone. The usual AI answers, with an activity step that says why, when:

- no specialist has passed its test, none fits the phone's free memory or temperature, or the model runner doesn't answer;
- the request asks DanDroid to change something (send, delete, book, pay, create an event and so on), because specialists only look things up and advise, and the usual AI has the approval steps;
- the attachment isn't text or an image;
- a specialist fails before any reply is shown.

With **Local AI only** on, the fallback is the ordinary on-phone AI, never an online one. With **External inference for specialist chat** set to **Blocked**, there is no fallback: the specialist's error is shown and no other AI is used. A phone with no tested specialist skips the team entirely, with no extra steps. Requests from calls, voice and background routines keep their existing paths.

## Status against the distributed team plan

Built for the POCO first, as asked. Verified with the engine's automated tests against a simulated phone, not yet on the POCO.

| Area | Status |
|---|---|
| Expert roles with their own instructions, limits, answer formats and done-when checks | Built |
| Plain-code dispatcher and orchestrator (models never hold execution state) | Built |
| Saved task graphs that survive restarts, with pause, resume and cancel | Built |
| Plan-do-check-write, independent analyses, proposal-and-critic, fix-and-recheck | Built (independent analyses run one after another on one phone) |
| Measured results per role and model, and routing that follows them | Built (results build up with use) |
| Keeping a model loaded between steps to cut reloads | Built |
| Evidence first: plain-code facts and figure checks outrank model claims; assumptions aren't saved as memories | Built |
| Five-run review of new workflows; local-first with optional, explicit frontier models | Existing, unchanged |
| Persistent goals, routines and the work list | Existing (Goals, Routines, Work list); not yet connected to team tasks |
| Other phones (Pixel 9 Pro, Pixel 7 Pro) as workers, scheduling between phones, true parallel steps | Not started, by request. Each step already records its device so phones can be added later |
| Benchmark of team patterns against single models and frontier reference answers | Not started. The existing benchmark scores single models |
| Device dashboard across phones | Not started (single phone); Settings shows this phone's tasks and roles |

## Repository audit

| Existing path | Integration |
|---|---|
| Android folder picker and local llama.cpp runner | Reuses the read-only Android folder grant. The companion runner gets open file descriptors, so there is no second copy of each model. Only one specialist process can own the slot. It checks the existing chat and decision slots before loading. |
| Agent and shared chat history | Specialist output uses the existing bot identity, chat, memory and Playbook. Tool reads still go through the bot’s tool and approval settings. Independent reviewers receive their own objective and evidence packet before seeing any primary conclusion. |
| TypeScript workflow registry, runner and approval queue | New workflow versions created while specialists are on start with zero reviewed runs. A permitted older version keeps its existing behaviour. Review evidence belongs to one run and version. A reported failure suspends the version and closes queued approvals for it. |
| Android native build | The existing llama.cpp b12800 pin already declares the candidate architecture families. The build applies a small Android-specific file descriptor adapter for weights and vision components. Architecture support in the source is only a prerequisite for running each downloaded file. |
| Existing model configuration | The tracked repository had no AgentWorld 35B registration or default to remove. Files outside the five specialist families are left unassigned in the specialist screen. |

The lifecycle manager uses a cold-start memory estimate, checks thermal status, battery and free memory, and adapts the context size, CPU threads and batch sizes. It uses memory mapping with memory locking disabled, CPU inference, the native default KV precision and no specialist prompt cache between sessions. Specialist inference requires an ephemeral loopback credential. The manager unloads after inference or failure and can try another eligible local expert before returning an error. The original phone-model and Decision Intelligence settings retain their behaviour when the specialist path is off.

The first deterministic chat checks cover the phone clock, cached weather warnings, upcoming bills and possible calendar duplicates. Conversational specialists can also retrieve an authorized calendar day or conflict check, Reply Desk data, available transport, Playbook references and saved context through a small set of built-in tools. Tool outputs are sourced data. Specialist advice and workflow predictions are kept separate from verified outcomes. Selected workflow actions record the possible consequences and recovery method. A calendar write that cannot be confirmed stops that workflow and asks for inspection before retrying.

## Testing on the POCO F8 Pro

**The easy way: Test all models.** At the top of Settings → AI → On-phone specialists, the setup wizard checks the
folder, finds the models and tests them one at a time, smallest file first (`engine/src/intelligence/wizard.ts`,
`ui/src/model-wizard.tsx`). While it runs:

- the ordinary on-phone AI is stopped (and started again afterwards), the Decision model is unloaded and waits, and
  chat doesn't use specialists (`intelligence/test-lock.ts`). Cloud AIs keep answering;
- it shows the model and step under way, a timer for that step, the overall percentage and a rough time left, which
  improves as this phone measures its own steps;
- a step that takes 90 seconds gets an alert; a step that reaches 5 minutes is stopped and reported as a problem;
- a model that passes leads straight on to the next. A failure pauses the wizard with an alert, and you choose
  **Try again**, **Skip this model** or **Stop**. The other on-phone AIs stay paused until you choose;
- at the end you get an alert with how many passed. A model that passes text but not tools or images is marked
  with a warning, and isn't given tools or pictures.

**The skills benchmark.** The wizard's second choice, **Skills benchmark**, runs 17 tasks on each model that has
passed the quick check (`engine/src/intelligence/skills-bench.ts`), covering eight skills: coding, creating a product,
using allowed skills (including not calling a skill that needs approval), following instructions, reviewing,
testing, writing in your style (Australian spelling, plain words, short sentences, and your sign-off if you paste a
writing sample) and multi-step workflows (a plan, and a calendar lookup followed by a reminder). Each answer is
marked by plain code with named checks, never by another model. Model-written code is never run: coding is marked by
the answer it gives, the bug it finds, and a regular expression it writes, matched against fixed strings.

- Each task runs on its own; one that takes over 5 minutes is stopped and recorded, and the rest still run.
- Every answer is kept. **Skills benchmark results** (below the wizard) shows who does each team job, each model's
  scores, and **Read the answers**: what was asked, what the model answered (including skills it used and what they
  returned) and each check.
- Each job's score weights the skills it needs (Planner: workflows and instructions; Builder: coding, product,
  skills and workflows; Inspector: reviewing and testing; Communicator: style and instructions), minus up to 30
  points for slow answers. A model scoring 40 or more takes the job, chosen by file, so two copies of one model are
  told apart. Your choice in Settings still comes first, and the Inspector is always a different kind of model from
  the Builder.
- These are phone-sized models. The scores show how each does on these tasks; they don't show it matches a cloud
  assistant.

**Share results.** In Skills benchmark results, **Share results** saves every model's answers, scores and checks as one
Markdown file in Download/DanDroid, then opens the share sheet with a short summary (`skillsReport()` in
`skills-bench.ts`, `POST /api/skills-bench/share`). It contains the benchmark answers only: no settings, keys or
writing sample.

**DanDroid's own goals.** The Goals screen opens with DanDroid's goals (`engine/src/standing-goals.ts`,
`GET /api/standing-goals`), set up from the start: never touch sign-in secrets, ask before anything that can't be taken
back, no hidden paid AI use, errors fixed quickly, routines on time, repeating jobs as code, work on the phone where it
can, team jobs to tested models, and new automations proving themselves first. Each is checked by plain code against
what DanDroid already records, and shows On track, Needs attention (with what to fix) or Always kept (enforced by code).

The manual steps below still work for one model at a time.

1. On a test build with the matching engine and APK, open Settings → AI → On-phone specialists. Choose the existing **AIModels** folder. The grant applies to that folder. The app leaves its files in place.
2. Stop the ordinary phone model and Decision Intelligence model for the test, if either is loaded. Close any active voice call and let the phone cool first.
3. Run **Test model** separately on each recognized file. The checks inspect the GGUF directory, ask the native loader to check tensors, and probe text and tool-call syntax. The image probe checks recognition on two distinct fixture images. If a projector is available, the test tries the one matched to the Gemma file. A successful text probe alone does not grant image capability.
4. Run **Run benchmark** on each text-tested model, with other workloads and battery conditions held as steady as possible. The app measures elapsed time, sampled process memory and charge-counter change when Android provides them. An unavailable component leaves the full weighted result unscored. Task-level scenario scores can still inform routing.
5. Enable specialists after checking those results. Use conversations with each bot, a calendar conflict lookup, a plan with independent review and a screenshot. A model that has not passed its relevant capability probe is ineligible for that route.
6. Test an existing workflow and a newly approved workflow. The new version needs five distinct successful supervised runs and five reviews before its trigger can execute autonomously. An optional subscription setting authorizes automatic review of redacted step evidence. Version changes restart the count. Review and repair never grant permission to send mail, buy, or edit a calendar.
7. Check voice, calls, Reply Desk, calendar writes, notifications and background routines on the matching APK before approving a release.

## Rollback

Turn off **Use on-phone specialists for typed chat** in Settings → AI. DanDroid unloads the specialist and restores the usual chat path. Until a model passes its test, the usual path is already used for every request, so a phone without specialists behaves as before. To undo this change in code, revert the merge commit; the shared world state is a separate collection (`world-state`) that older engines ignore. Files, history, Playbook and bot settings remain on the device. Previously imposed workflow supervision and suspensions persist. An earlier workflow definition requires normal approval as a new version before it can run again. Before reverting to an older engine, pause workflows still completing their five runs under Goals. Use the existing approved release or OTA rollback process if an application rollback is needed.

## Current limits

- Phone calls, voice entry, pre-existing proactive checks and other background routines still use their existing model and provider paths. The specialist external-inference restriction applies to the opted-in chat path and workflow review.
- Specialist chat performs bounded reads and gives advice. Consequential execution remains in the existing tool and workflow paths. Model reviewers produce an independent assessment without authority to execute a proposed action.
- The shared world state holds the latest results of lookups (up to 120, each with its freshness). It is not a complete mirror of every service. Disagreements between two specialists are settled by plain code on figures only (amounts, times, dates); a disagreement about wording or judgement keeps the checker's correction unless it adds unsupported figures.
- New workflows need five supervised runs only after you've turned specialists on yourself in Settings. The new default doesn't start supervision on its own, so existing routines and goals keep running as before. Device and workflow data are refreshed or verified only where a concrete source is available.
- Some workflow repairs require a new tool or a change beyond the constrained repair steps the app can validate. Those versions remain suspended until an approved correction exists.
- GPU offload, KV precision tuning, multi-model residency and real-device validation remain open. The current benchmark uses deterministic fictional scenarios and two visual diagnostics. It does not replace real-device tests with the user’s own files and services.

## Device results

The Cloud checkout did not have a connection to the POCO F8 Pro or access to its model directory. The pinned source declares these architecture identifiers. The five installed files have no recorded compatibility or performance results yet.

| Requested model | Expected identifier in the native loader | Phone result |
|---|---|---|
| Qwen3.5-4B | `qwen35` | Text and tool probes pending |
| Granite 4.1 3B | Granite architecture family | Text and tool probes pending |
| Phi-4 Mini Reasoning | `phi3` | Text and tool probes pending |
| Gemma 4 E2B | `gemma4` | Text, projector matching and image probes pending |
| LFM2-2.6B | `lfm2` | Text and tool probes pending |

The build continues to use the repository's pinned llama.cpp, Node, Go/Tailscale and speech components. The Android descriptor adapter uses POSIX and Android platform APIs. Its build-time source patch uses Python 3 from the release runner. There are no new runtime services or npm dependencies.

## Changed files

| Area | Files |
|---|---|
| Discovery, routing and inference | `engine/src/intelligence/{lifecycle,router,assistant,benchmark,calendar,routines,world}.ts` |
| Chat, shared context and providers | `engine/src/{agent,main,playbook,server,settings,types}.ts`, `engine/src/tools/index.ts`, `engine/src/providers/{cli,openai}.ts` |
| Deterministic workflow controls | `engine/src/workflow/{auditLog,authoring,prediction,registry,runner,supervision,tools,triggerManager}.ts` |
| Android model bridge and metadata | `android/app/src/main/java/au/mausdroid/{BridgeServer,GgufMetadata,LocalModel}.kt` |
| Native build and version | `scripts/build-llama.sh`, `scripts/llama-android-saf.h`, `scripts/patch-llama-android-saf.py`, `version.json` |
| Settings, chat and Goals | `ui/src/{chat,expert-settings,goals,main,settings}.tsx`, `ui/src/types.ts`, `ui/public/app.css` |
| Tests | `engine/test/intelligence.test.mjs`, `engine/test/_supervision-entry.ts`, `android/app/src/test/java/au/mausdroid/GgufMetadataTest.kt` |
| Audit, verification and rollback | `docs/local-specialists.md` |

## Build and verification

| Check | Result |
|---|---|
| Engine and UI TypeScript checks | Passed |
| Full engine suite against the packaged build, with Node 18.20.4 phone compatibility settings | 455 passed, one failed and three skipped |
| Live-call interruption test | Failed on the branch and on the original `7475407` checkout with the same assertion, “the rest of the answer was dropped” |
| Three skipped cases rerun with their dependencies | Both website pairing tests passed against a local relay. The APK signing gate passed with a generated test key and a temporary local repository. |
| Android release compile, lint and unit tests | Unsigned APK built successfully. All 15 unit tests passed, including the two GGUF metadata tests and 13 speech-player tests. |
| Android file descriptor path | Patched arm64 runner cross-compiled. A Linux host test opened two transferred descriptors twice without opening the originals by pathname. The Android handset handoff still needs a device run. |
| Specialist settings | Rendered in Chromium at 390px and 1024px without page errors or page-wide horizontal overflow, using synthetic inventory. |
| Artifacts | Engine `0.17.66` and unsigned APK `0.19.5` assembled using the existing build scripts. Archive checks passed, and the APK embeds the same engine archive. |
| Release | No signing, production deployment, release dispatch, or installation on the POCO. The full release gate remains open because the engine suite has a failing baseline test and phone acceptance is pending. |

Engine archive SHA-256 `c5c840550095ae3b7b4360743e897629eecdd77f085019f79d9dcf47026a39bc`

Unsigned APK SHA-256 `ccc57d0eefadf858d2df5177e63fb0bc8a03f4e969226793467fb3a442d9cbd2`
