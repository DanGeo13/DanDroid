# Phase 8 — re-based plan

The original Phase 8 plan assumed push-to-talk voice. [00-current-state.md](00-current-state.md) found that calls already stream partial words (inside the app), detect speech, end turns on silence, wait for trailing thoughts, and can be interrupted. Dan chose (3 Dec 2026):
- **re-base Phase 8** on what exists
- **model downloads from GitHub releases only** (no Hugging Face)

The same rules still apply: every new behaviour behind a flag that is off by default; on-device first; one PR per step, each with tests, docs and a rollback note; and always a way back to the phone's own recognizer and voices.

## Steps, in order

| Step | What | Where | Needs a new APK? | Flag |
|---|---|---|---|---|
| **A** (8.7) | Voice timing in the usage ledger: AI response time, time to first sound, interrupt speed and whole turn, per listening and speaking path. Usage screen section. | Engine | No | None. It's passive and numbers only, like the Phase 1 ledger, and makes no new calls to the phone. |
| **B** (8.1, part) | Partial words cross the bridge: shown on the call screen as you talk. The app measures start-of-speech → first words and end-of-speech → final words. | App + engine | Yes | `voice.livePartials` |
| **C** (8.1) | Built-in streaming recognizer: **Moonshine** through **sherpa-onnx** (Apache-2.0; models on sherpa-onnx's GitHub releases), with Silero VAD. Downloaded on first use, falls back to the phone's recognizer. | App | Yes | Built (sentence-based, not streaming): `voice.listenEngine` setting, see local-voice.md |
| **D** (8.5) | Built-in voices through sherpa-onnx: **Piper** (fast), **Kokoro** (high quality), **Kitten**. A tier picker based on the phone's RAM and CPU. Any failure → Piper → the phone's own voice. | App | Yes | Built: voices `dandroid-kokoro` / `-kitten` / `-piper`, see local-voice.md |
| **E** (8.4) | Interruptions: measure false interruptions (DanDroid's own voice) from the step A data, plus a recorded-voice test. Interrupting itself already works; resuming from the interrupted sentence already exists ("continue"). | App + engine | Maybe | `voice.bargeInTuning` if thresholds change |
| **F** (8.2) | A learned turn detector, compared against today's rules. Only if a model is published on GitHub (smart-turn is on Hugging Face). | App | Yes | `voice.semanticTurnDetection` |
| **G** (8.3) | Early read-only work on partial words: memory recall and calendar lookup start before you finish. Never anything that sends, posts, pays or deletes. Goes through the Phase 1 token savings and is measured in the ledger. | Engine (needs B) | No | `voice.speculativeExecution` = `off` / `readonly` |
| Deferred (8.6) | Full-duplex relay (LiveKit / Qwen3-TTS). Needs a GPU server, and `@mastra/livekit` assumes Mastra, which DanDroid doesn't use. Revisit after G. | — | — | `voice.highFidelityRelay` |

**Checked (3 Dec 2026):** these files download from `github.com/k2-fsa/sherpa-onnx/releases`: `sherpa-onnx-moonshine-tiny-en-int8`, `silero_vad.onnx`, `vits-piper-en_US-amy-low`, `kokoro-en-v0_19`, `kitten-nano-en-v0_1-fp16`. Each model's own licence is checked in its step before it's added.

**Order:** A comes first so every later step has a baseline. B to D need APK releases, which Dan approves.

## Changes from the original plan, and why

- **No `StreamingSttEngine` / `TtsEngine` refactor up front.** `SpeechPlayer.PhraseSynth` and `Voice.Listener` are already the seams. Step C/D engines plug into them, so a separate refactor PR would change nothing.
- **Golden test = the exact sequence of engine → phone calls with flags off,** plus Kotlin unit tests of `SpeechPlayer` with a fake synthesizer. Audio bytes can't be compared in CI (no phone or TTS engine there).
- **Flags live in `engine/src/features.ts`.** The selectors (`legacy | moonshine`) need a small extension of the flag store (step C).
- **`@qvac/tts-ggml`, VoxSherpa-TTS and speech-core aren't used.** Native npm packages don't load in the phone's Node runtime. VoxSherpa wraps sherpa-onnx, which DanDroid can use directly. speech-core would replace working parts.
- **Rollback for each step:** flag off, or `scripts/disable-voice-features.ts` once flags exist (step B), returns to the phone's recognizer and voices.
