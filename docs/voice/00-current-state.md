# Voice — current state (Phase 8 pre-work)

> Dictation changed in engine 0.17.98: see [dictation.md](dictation.md).

Checked against `main` after Phase 4 (PR #80), before any Phase 8 code. File references are to that commit.

**Result: the baseline in the Phase 8 plan (§0) does not match DanDroid.** Checks 2 and 4 match in part. Checks 1, 3 and 5 differ in ways that change what 8.1, 8.2, 8.4 and 8.6 should do. As the plan instructs, work stops here until the plan is re-based.

## The five checks

| # | Plan says | Actually | Match? |
|---|---|---|---|
| 1 | `InstructionDictation.kt` is batch-only (120 s → offline recognizer → one final transcript) and is the voice input | True of that class (`InstructionDictation.kt:28` `MAX_SECONDS = 120`; `:145` ignores partials). But it is **only used to dictate directions on the Reply Desk** (`ui/src/reply.tsx:121`). Calls, the assistant overlay and the chat mic use `Voice.kt`, which **streams partial words** (`Voice.kt:236`, `:361`). | **No** |
| 2 | `SpeechPlayer` makes whole phrases with system TTS, plays a cancellable queue, prepares the next phrase ahead, and uses the call audio path | True. Phrases go through the phone's voice engine to a WAV and then to PCM (`SpeechAndroid.kt:17`). One queue (`SpeechPlayer.kt`) has `stop()` taking effect within 20 ms, one phrase prepared ahead, and `USAGE_VOICE_COMMUNICATION` in calls (`SpeechAndroid.kt:65`, `Voice.kt:137`). **Also:** the engine already streams the AI's reply into this queue piece by piece as it arrives: the first piece at a comma, then each sentence (`call-session.ts:81`). | Yes, plus more |
| 3 | Push-to-talk: no VAD, no endpointing, no semantic turn detection, no barge-in | **All four exist in calls:** <br>• **VAD:** `VoiceWatch.kt` listens in 20 ms slices, with speech onset at about 0.15 s above the room's noise level. <br>• **Endpointing:** a silence window (default 700 ms, follows the "beat" setting) is passed to the recognizer (`Voice.kt:379`, `call-session.ts:461`). <br>• **Semantic turn detection (rule-based):** `turnFinished()` waits when you trail off ("and…", "the other thing is"), `speech-style.ts:158`, used at `call-session.ts:508`. <br>• **Barge-in:** your voice stops DanDroid mid-sentence (`VoiceWatch.kt:151`), with a 0.3–2 s microphone pre-roll so your first word is kept. <br>• **Interruption types:** backchannel / yield / cancel / content (`speech-style.ts:197`). <br>• **"Mm-hmm" nods** while you talk at length (`BridgeServer.kt` `/voice/listen-local`). <br>Only the Reply Desk dictation and the plain chat mic are tap-to-talk. | **No** |
| 4 | Telemetry: `SpeechPlayer.lastFirstAudioMs` | True, and also: <br>• `VoiceWatch.lastInterruptMs` (voice onset → silent) <br>• a per-call listen log (each attempt, the service and the result) <br>• both averaged per call into the voice check-up (`voice-check.ts:209` `recordCall`) <br>None of it is in the Phase 1 usage ledger yet. | Partly |
| 5 | Map call sites and the Kotlin↔Node bridge into the **Mastra** agent loop | **DanDroid has no Mastra.** The agent loop is DanDroid's own TypeScript (`engine/src/agent.ts`). The **engine drives the phone**: it calls a token-protected HTTP server in the app (`BridgeServer.kt`, `engine/src/bridge.ts`). Transcripts return to the engine as the reply to `/voice/listen-local` or `/voice/listen`. Partial words never cross the bridge (Kotlin only uses them for nods). | **No** |

## Call-site map

**Speech in (Kotlin)**

| Path | Recognizer | Partials | Endpointing | Used by |
|---|---|---|---|---|
| `InstructionDictation` (batch) | on-device, fed a finished recording | no | you tap Stop | Reply Desk directions (`MainActivity.kt:363` ← `ui/src/reply.tsx:121`) |
| `Voice.listenOnDevice` via `/voice/listen-local` | on-device, live call mic + pre-roll | yes (kept in Kotlin) | silence window | **Calls** (when on-device recognition exists), hold-for-name |
| `Voice.listenBlocking` via `/voice/listen` | phone's speech service, with fallback across services | no (final only) | silence window / service default | Calls without on-device recognition; chat mic (`ui/src/chat.tsx:180`) and Reply Desk mic (`ui/src/dictate.ts:22`) via `/api/voice/listen` |
| `Voice.listenWithFallback` | phone's speech service | yes, shown in the overlay | service default | Assistant overlay (`Assistant.kt:347`) |
| `Voice.recognizePcm` | on-device | — | — | Voice self-check (how clearly DanDroid speaks) |

**Speech out**

| Path | How | Used by |
|---|---|---|
| `SpeechPlayer` via `/speech/enqueue`, `/speech/stop`, `/speech/state`, `/speech/warm` | phrases → PCM → `AudioTrackSink`; pauses, cached reactions, Sonic speed/pitch | Calls with "natural speech" on, podcasts |
| `Voice.speak` / `Voice.say` via `/voice/speak`, `/voice/say` | Android `TextToSpeech` queue directly | Calls with natural speech off; reading replies aloud; Assistant overlay |
| `VoiceRecorder` via `/voice/synthesize` | phrase → WAV file | Podcasts, self-check |

**Engine side:** `call-session.ts` runs the call loop (listen → `sendToBot` → stream pieces into the queue → watch for barge-in via `/voice/await-speech`). Voice selection is the phone's installed TTS engines (Google, Samsung, Phonon, or a Kokoro engine app if installed), in `voice.ts` and Settings → Voice.

## What already exists vs Phase 8

| Phase 8 item | Already in DanDroid | Real gap |
|---|---|---|
| 8.1 Streaming STT + VAD | Streaming partials (on-device), energy VAD, silence endpointing, pre-roll | Partials aren't sent to the engine or screen. Recognition quality and speed depend on the phone's recognizer (no bundled model). |
| 8.2 Semantic turn detection | Rule-based `turnFinished()` plus a 3 s grace for trailing thoughts | No learned model (smart-turn / voxturn) |
| 8.3 Early action on partials | — | All of it (needs partials across the bridge first) |
| 8.4 Barge-in | Working, measured (`lastInterruptMs`), AEC via the call path, interruption types | False-barge-in rate isn't measured; there's no resume-from-next-clause option |
| 8.5 Streaming TTS / tiers | Clause-level streaming from the AI into the queue; any installed TTS engine (Kokoro via its app) | Bundled voices (Piper / Kokoro / Kitten) and a tier resolver. Synthesis is per phrase, not per audio chunk. |
| 8.6 Relay | — | All of it. Note: `@mastra/livekit` assumes Mastra, which DanDroid doesn't use. |
| 8.7 Telemetry | First-audio and interrupt times, listen log, per-call check-up | Not in the usage ledger; no onset→partial, end→final, or end-to-end numbers |

## Constraints found that affect the plan

- **New Android code means a new APK.** Kotlin changes (any new STT/TTS engine, VAD, partials over the bridge) can't ship as an engine update. Each needs an APK release, which needs Dan's approval.
- **Native npm packages (e.g. `@qvac/tts-ggml`) are unlikely to load** in the engine's runtime (nodejs-mobile 18 on the phone, no WASM). On-device models belong on the Kotlin side, as Android libraries (AAR).
- **Model downloads:** Moonshine, Piper, Kokoro and Kitten models are mostly published on Hugging Face, which DanDroid was not given access to. Some (sherpa-onnx builds) are also on GitHub releases. The APK grows, or the app downloads 30–300 MB on first use.
- **"Byte-identical golden audio"** can't run in CI (no phone or TTS engine there). The workable equivalent is (a) engine tests asserting the exact sequence of bridge calls with flags off, and (b) Kotlin unit tests of `SpeechPlayer` with a fake synthesizer. Both are possible now.
- **Flags live in `engine/src/features.ts`** (with `features.json` in the data folder), not `config/features.ts`. Flags are true/false today; the plan's selectors (`legacy | moonshine | …`) need a small extension.
