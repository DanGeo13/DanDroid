# On-phone voice (Phase 8, steps C and D)

DanDroid can now listen and speak with its own speech models, running inside the app. Nothing is sent anywhere,
it works offline and it's free. Listening is offered the first time you talk to a bot. For voices, the phone's own are
used until you switch these on in **Settings → Voice → On-phone voice** (or ask any bot, e.g. "use the offline voice").

## What's in it

| Part | Model | Download | Notes |
|---|---|---|---|
| Listening | Parakeet TDT 0.6B v2 (English, int8), by NVIDIA, CC BY 4.0 | 482 MB | Used when it's downloaded and the phone has 8 GB of memory or more |
| Listening | Moonshine Tiny (English, int8) | 108 MB | The small one, for other phones and until Parakeet is here |
| Voice detection | Silero VAD | 0.6 MB | Comes with Listening; decides when you've stopped |
| Voice | DanDroid Warm (Kokoro v1.0, full size) | 350 MB | Most natural; see [warm-voice.md](warm-voice.md) |
| Voice | Kokoro (int8, 11 voices) | 103 MB | The older one, smaller |
| Voice | Kitten Nano (8 voices) | 27 MB | Smallest |
| Voice | Piper Amy | 67 MB | Quickest |

All run with [sherpa-onnx](https://github.com/k2-fsa/sherpa-onnx) v1.12.30 (Apache-2.0). Its two native libraries
(`libsherpa-onnx-jni.so`, `libonnxruntime.so`, 24 MB together) are fetched by `scripts/fetch-sherpa.sh` with a pinned
SHA-256. Its Kotlin API files are copied unchanged into `android/app/src/main/java/com/k2fsa/sherpa/onnx/`.

Models come from sherpa-onnx's GitHub releases only. The app checks every download against a fixed SHA-256
(in `LocalVoice.kt`) and throws away anything that doesn't match. Unpacking refuses any file path outside the
model's folder.

## How it fits

- **Listening:** since engine 0.18.12, DanDroid's recognizer is used as soon as it's downloaded, unless `voice.listenEngine`
  is `"phone"`. Voice mode, the chat mic and the assistant offer the download on first use. All three go through the app's
  `/voice/listen-local`. If the recognizer itself fails, calls use the phone's speech service.
- **Speaking:** the on-phone voices show up as voice engines `dandroid-warm`, `dandroid-kokoro`, `dandroid-kitten`,
  `dandroid-piper`, so the usual Voice engine and Voice pickers choose them. They're used for replies read aloud,
  calls, reactions ("mm-hmm") and podcasts. If one fails, the phone's default voice says it instead.
- **Any bot or the Improver:** the `local_voice` tool (status, download, use_listen, use_voice, use_phone_listen,
  use_phone_voice, delete). Downloads and deletes are flagged in the reply, not blocked.
- **Routes:** app `/local-voice/{status,download,cancel,delete}`; engine `/api/local-voice/*`.

## Differences from the plan

- Settings instead of feature flags (`voice.streamingStt`, `voice.ttsTier`): the choice already lives in Voice
  settings, and it's still off by default.
- Failure goes straight to the phone's own voice, not Piper first.
- No live partial words yet (step B). Moonshine in sherpa-onnx is sentence-based, so steps G (early work on
  partials) and F (learned turn detection) still wait for a streaming recognizer.

## Tested

- The exact model files and settings used by the app were run with sherpa-onnx 1.12.30 on Linux. Each voice said
  "Remind me to call the dentist tomorrow at nine." Silero heard speech, and Moonshine wrote it back word for word
  for all three voices (Piper 0.2 s, Kitten 0.9 s, Kokoro 2.3 s to speak it on the test computer).
- Both listeners were compared (23 Dec 2026) on ten real recordings, clean and with added noise and echo. Parakeet got nearly
  every word right and took about 0.05 s per second of speech on 4 desktop threads. Moonshine Tiny returned nothing for three
  of the ten clean ones. Moonshine Base (251 MB) and a 110M Parakeet (104 MB) were better than Tiny but clearly behind.
- The APK builds with the libraries. `engine/test/local-voice.test.mjs` covers the engine side with a pretend phone.
- **Not yet tried on a real phone.** The first time, check: download Listening, switch it on, say something to a bot.

## Loading voice files from the phone (no Wi-Fi needed)

Download the files on a computer, copy them to the phone (e.g. into Downloads), then in
Settings → Voice → On-phone voice tap **Load voice files from this phone** and pick them (several at once is fine).
Keep them exactly as downloaded; don't unzip. Each file is recognised by its size and SHA-256 fingerprint,
so the name doesn't matter, and anything else is refused.

- Better speech recognition: `sherpa-onnx-nemo-parakeet-tdt-0.6b-v2-int8.tar.bz2` **and** `silero_vad.onnx`
- Speech recognition: `sherpa-onnx-moonshine-tiny-en-int8.tar.bz2` **and** `silero_vad.onnx` (from the sherpa-onnx `asr-models` release)
- Voices: `kokoro-int8-en-v0_19.tar.bz2`, `kitten-nano-en-v0_1-fp16.tar.bz2` or `vits-piper-en_US-amy-low.tar.bz2` (from the `tts-models` release)
