# On-phone specialists

This branch adds an opt-in specialist path for typed chat and version-specific workflow supervision. The existing single-model setting, decision runner, provider choices and saved chats are retained. Automatic routing and explicit-only external inference are the defaults inside the specialist path.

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

1. On a test build with the matching engine and APK, open Settings → AI → On-phone specialists. Choose the existing **AIModels** folder. The grant applies to that folder. The app leaves its files in place.
2. Stop the ordinary phone model and Decision Intelligence model for the test, if either is loaded. Close any active voice call and let the phone cool first.
3. Run **Test model** separately on each recognized file. The checks inspect the GGUF directory, ask the native loader to check tensors, and probe text and tool-call syntax. The image probe checks recognition on two distinct fixture images. If a projector is available, the test tries the one matched to the Gemma file. A successful text probe alone does not grant image capability.
4. Run **Run benchmark** on each text-tested model, with other workloads and battery conditions held as steady as possible. The app measures elapsed time, sampled process memory and charge-counter change when Android provides them. An unavailable component leaves the full weighted result unscored. Task-level scenario scores can still inform routing.
5. Enable specialists after checking those results. Use conversations with each bot, a calendar conflict lookup, a plan with independent review and a screenshot. A model that has not passed its relevant capability probe is ineligible for that route.
6. Test an existing workflow and a newly approved workflow. The new version needs five distinct successful supervised runs and five reviews before its trigger can execute autonomously. An optional subscription setting authorizes automatic review of redacted step evidence. Version changes restart the count. Review and repair never grant permission to send mail, buy, or edit a calendar.
7. Check voice, calls, Reply Desk, calendar writes, notifications and background routines on the matching APK before approving a release.

## Rollback

Turn off **Use on-phone specialists for typed chat** in Settings → AI. DanDroid unloads the specialist and restores the usual chat path. Files, history, Playbook and bot settings remain on the device. Previously imposed workflow supervision and suspensions persist. An earlier workflow definition requires normal approval as a new version before it can run again. Before reverting to an older engine, pause workflows still completing their five runs under Goals. Use the existing approved release or OTA rollback process if an application rollback is needed.

## Current limits

- Phone calls, voice entry, pre-existing proactive checks and other background routines still use their existing model and provider paths. The specialist external-inference restriction applies to the opted-in chat path and workflow review.
- Specialist chat performs bounded reads and gives advice. Consequential execution remains in the existing tool and workflow paths. Model reviewers produce an independent assessment without authority to execute a proposed action.
- World state is gathered for the current request and from permitted workflow state. The current integration does not keep a complete cross-service device mirror or automatically reconcile every disagreement. Device and workflow data are refreshed or verified only where a concrete source is available.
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
