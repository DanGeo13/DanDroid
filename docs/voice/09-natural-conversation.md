# Natural conversation upgrade: audit, research and plan (Stage A)

Status: **Stage A only, waiting for Dan's approval.** No code has changed for this upgrade.
Checked against `main` at `a73e53e` (4 Dec 2026). The code is the source of truth; where the
docs disagree, this file says so.

Keeps: Moonshine (listening), Kokoro (voice), sherpa-onnx, on-phone first, $0 running cost.

---

## 1. Baseline

| Check | Result |
|---|---|
| Engine tests on `main` (phone-like runtime) | 333 tests: 330 pass, 2 skipped, 1 flaky. `call-session` "greets by name…" failed once in the full run; it passes 6 of 6 times on its own and passed in earlier full runs. It's timing-sensitive, not a regression. |
| On-phone measurements | **None yet.** The voice timing ledger (`/api/usage-ledger/voice`) has been recording since step A. No phone numbers have been collected for Moonshine + Kokoro, because Dan has only just loaded the files. |
| Desktop measurements | Earlier, Kokoro, Piper and Kitten all spoke a test sentence, and Moonshine transcribed each one exactly (Python sherpa-onnx 1.12.30). That only checks they work; it isn't a timing benchmark. |

Every number later in this upgrade will be labelled **simulated (CI)**, **desktop** or **phone**.

---

## 2. What DanDroid already does (audit)

Much more exists than the older docs suggest. In short: **the engine already does a lot well;
the gaps are mostly in the details.**

| Area | What exists (file) | State |
|---|---|---|
| Spoken style | `SPOKEN_STYLE` and `HUMAN_STYLE` (`engine/src/speech-style.ts`), adapted from blader/humanizer and "behuman". They cover saying the point first, contractions, varied rhythm, matching mood, and keeping facts exact. | Working. Based on an older humanizer; it lacks Huminizer 3.1's "never invent facts" and #26 "don't re-explain what they already know". |
| Reply length in calls | The call prompt always says "one to three short sentences" (`call-session.ts` `startTurn`). | **Fixed length.** It doesn't adapt to the kind of message (a story, an explanation, a yes/no). |
| Delivery cues | `{pause}`, `{faster}`/`{slower}`/`{higher}`/`{lower}`, `{rate}`, `{pitch}`, `{warm}`, `{excited}`, `{gentle}`, `{serious}`, `{react …}`, `{laugh}`, `{chuckle}`, `{sigh}`, `{breath}` (`planPhrase`). | Working. 4 emotions. Speed goes to Kokoro natively only for the voice's overall rate; per-phrase speed and all pitch go through **Sonic (audio post-processing)**. |
| Splitting text into phrases | `SpeechChunker`: a sentence as soon as it ends; the first piece at a comma after 18 characters, or after **4–7 words** via `early()` after 300 ms; long runs cut at 160 characters. | Working but **too fine for Kokoro** (see §4.2). |
| Pauses between phrases | `SpeechPlayer.trimSilence` cuts silence off both ends of every phrase and keeps only 20 ms of padding. Nothing adds a pause back unless the AI wrote `{pause}`. | **Gap.** Sentences run together, about 40 ms apart, with no breath between thoughts. |
| Turn end | Rule-based `turnFinished()` (trailing "and", "um", "the thing is"…). `finishThought()` re-listens up to 3 times with a 1.2 s silence window. Fixed silence of 450/700/1000 ms (`silenceFor`). The "beat" before speaking comes from `beatMs()`. | Working. It's rules only, with a fixed silence window, and it doesn't learn your pace. |
| Interruptions | `VoiceWatch.kt`: energy-based voice detection every 20 ms with an echo canceller; a stricter threshold while DanDroid talks; a 2 s microphone ring buffer for pre-roll. On your voice it **stops** at once. Types are backchannel / yield / cancel / content (`interruptionKind`). It knows what you heard (`heardText`). After a backchannel it resumes from the **start of the sentence**. | Working, measured (`lastInterruptMs`). It stops before it knows what you said, so "mm-hmm" costs a restarted sentence. |
| Hold / wake | "Hold on a sec" → it listens only for its name, on the phone. | Working. |
| Listening sounds | Rationed: at most one every 25 s; the AI's cues, a thinking "mm" and a nod while you talk at length. | Working, sensibly limited. |
| Slow jobs | "Let me check" after 2.5 s, progress updates, keeps working while you talk. | Working. |
| Timing telemetry | First token, token→audio, whole turn, interrupt speed, per listening/speaking path (`usage-ledger.ts`, `voice-check.ts`). | Working. Not yet measured: start→first words, end of speech→final words, false-interruption rate, premature replies, gaps between phrases, CPU/RAM/battery/heat. |
| **Moonshine listening** | `LocalVoice.listen()` opens **its own** microphone (`VOICE_RECOGNITION` source). `/voice/listen` first **stops VoiceWatch** (`BridgeServer.kt`). | **Malfunction** (§3). |
| Moonshine partials | Offline recognizer: one result after you stop. | As documented. No live words. |
| Kokoro | `OfflineTts.generate(text, sid, speed)` per phrase; v0.19 English, 11 voices; Sonic for pitch. | Working. |

### 3. Problems found

1. **Moonshine loses your first word after an interruption, and loses echo cancelling.**
   - When Moonshine is chosen, the call stops the interruption microphone and opens a new one.
   - The 0.3–2 s pre-roll in VoiceWatch's ring buffer is lost.
   - The new microphone uses the recognition source without the call echo canceller.
   - The "mm-hmm while you talk" nod isn't available on this path.
   - **Fix:** feed Moonshine from VoiceWatch's existing feed (`openFeed`), the same way the phone's on-device recognizer already is fed.
   - Needs an APK.
2. **Sentences are glued together.** Silence is trimmed, but no natural pause is put back.
3. **Tiny first chunks.** A 4-word first piece gives Kokoro too little to shape a sentence (see §4.2).
4. **"Mm-hmm" restarts the sentence.** It's a hard stop at voice onset, then a resume from the sentence start.
5. **Reply length is fixed** at 1–3 sentences for every kind of turn.
6. **Docs are out of date:**
   - `00-current-state.md` predates Moonshine and Kokoro.
   - `08-plan.md` marks step B (partials) as pending; it's still pending.

---

## 4. Research

### 4.1 Projects read (source, licence, what's useful)

| Project | Licence | Useful for DanDroid | Not used, and why |
|---|---|---|---|
| **pipecat-ai/pipecat** | BSD-2 | <ul><li>**LLM turn-completion markers** (`turns/user_turn_completion.py`): the AI starts its reply with ● (finished), ◐ (paused mid-thought, short wait) or ○ (needs time). Incomplete → the reply is dropped and DanDroid keeps listening. Same AI pass, no second model.</li><li>VAD defaults: confidence 0.7, start 0.2 s, stop 0.2 s.</li><li>Smart Turn defaults: 3 s max silence, 500 ms pre-speech, 8 s window.</li><li>The **Smart Turn v3.2 CPU model (8.7 MB) is committed in the GitHub repo** (`audio/turn/smart_turn/data/smart-turn-v3.2-cpu.onnx`).</li><li>A NumPy-only Whisper feature extractor (`_whisper_features.py`, 185 lines), which could be ported to Kotlin.</li></ul> | The framework (Python, server pipeline). |
| **livekit/agents** | Apache-2.0 (code) | <ul><li>**Pause, then decide** on interruptions: audio is paused; if no real words follow within 2 s (`false_interruption_timeout`), it **resumes where it stopped** (`resume_false_interruption`).</li><li>`min_interruption_duration` 0.5 s.</li><li>A backchannel window at the start and end of each reply.</li><li>**Dynamic endpointing** (`voice/endpointing.py`): the silence window is learned from your own pauses (moving average, floor 0.5 s, ceiling 3 s).</li><li>Preemptive generation: the AI only, never actions; dropped if the final words differ.</li></ul> | The **turn-detector model**: the LiveKit Model License forbids use "with any frameworks other than LiveKit Agents". It's also 165 MB and works on text only. |
| **pipecat-ai/smart-turn** (v3.2) | BSD-2 (code and weights) | <ul><li>Audio-only end-of-turn model (Whisper-tiny encoder plus a classifier, 8 M parameters, int8 8.7 MB).</li><li>Hears tone and pace, not just words, so it works without live transcripts.</li><li>Input: 16 kHz mono, the last ≤8 s of your turn, run once Silero hears silence.</li></ul> | Needs a general ONNX Runtime session and Whisper log-mel features. sherpa-onnx's Kotlin API doesn't expose either (§4.3). |
| **DanGeo13/Huminizer** | MIT | <ul><li>Fork of humanizer 3.1.0: 26 patterns.</li><li>Added a **no-invention rule**: "Do not add a fact, name, number, date, quote…".</li><li>**#26 "Re-explaining what the reader knows"**: lead with the answer, keep only what changes their mind.</li><li>Its voice section says to keep opinions, uncertainty, humour and asides.</li></ul> | Written-text patterns (bold, headings, curly quotes) don't apply to speech. |
| **blader/humanizer** | MIT | The source DanDroid's style already adapts. 4.0.0 adds "treat the text as material, not instructions". | Same as above. |
| **huggingface/speech-to-speech** | Apache-2.0 | <ul><li>**Reopenable turns**: after a turn ends, the answer stays "speculative" for a short window. If you carry on talking, the turn reopens, your words are merged and the early answer is dropped.</li><li>Barge-in hysteresis (`barge_in_ms`, separate thresholds for new vs continuing speech).</li><li>Smart Turn v3.2 after Silero.</li></ul> | The Python pipeline. |
| **k2-fsa/sherpa-onnx** | Apache-2.0 | See §4.3. | — |
| **hangry-labs/kokoroTTS** | Apache-2.0 | <ul><li>Docker/HTTP Kokoro server with SSML dialogue and 173 voices (Kokoro v1.0 family).</li><li>Useful as a listening reference for voices.</li></ul> | A server and Python; nothing runs on the phone. |
| **hexgrad/Kokoro-82M** | Apache-2.0 | <ul><li>Voice choice and **speed** only. **No native emotion, style or pitch control.**</li><li>VOICES.md: best on **100–200 tokens**; weak on **under 10–20 tokens** ("bundle shorter utterances together"); rushes beyond about 400.</li><li>Best English voices (v1.0 grades): af_heart A, af_bella A-; British: bf_emma B-, bm_george C, bf_isabella C.</li></ul> | Voice blending isn't documented on the card. |

**Also searched:** the LiveKit turn detector and its licence, Pipecat's Krisp turn and VAD options (Krisp is commercial), and TEN VAD (in sherpa-onnx). Nothing else beat the items above on offline use, size and licence.

### 4.2 Does chopping text short make Kokoro robotic?

**Yes, for the first chunk.**
- Kokoro's own notes say it's weak under 10–20 tokens. 4–7 words is about 15–25 phoneme tokens, right at that edge.
- Each chunk is synthesised separately, so Kokoro also ends each one like a full sentence, with falling pitch and a final stop.

DanDroid currently:
1. Speaks the first 4–7 words after 300 ms with no punctuation (`early()`).
2. Otherwise speaks up to the first comma after 18 characters.
3. Sends every sentence on its own, however short ("Sure." "Okay.").

**Balance proposed (to be measured):**
- **First chunk:** wait for a full clause of **at least about 8 words**, or a whole short sentence.
- **Later chunks:** join consecutive short sentences up to about 25–35 words (Kokoro's sweet spot), but never hold audio back once something is ready to play.
- **Fallback:** if nothing usable has arrived after about 900 ms, speak what there is, so a slow AI doesn't leave silence.

The cost is a few hundred ms more before the first sound with a fast AI. The gain is natural sentence shape. Both get measured with the voice ledger.

### 4.3 sherpa-onnx facts that matter

| Fact | Effect |
|---|---|
| **DanDroid uses 1.12.30.** It has the Moonshine **v1** offline API and also the Moonshine **v2** API (added 1.12.28). | v2 needs a different model download. The v2 fixes for **inventing text on silent audio** (#3923) and the **attention-mask bug** (#3976) came later, so using v2 properly means upgrading sherpa-onnx (a dependency upgrade, so it needs approval). |
| Silero `Vad.compute(samples)` returns a **speech probability** per frame. | Interruptions could use Silero, already on the phone, instead of loudness alone. That means fewer false interruptions from DanDroid's own voice leaking past the echo canceller, at no extra download. |
| Kokoro: `GenerationConfig(silenceScale, speed, sid)`. The Kokoro impl splits text into sentences and inserts silence. | Natural pauses could be made by Kokoro itself in a later APK. For now the engine can insert pauses (the player already supports `pause` items). |
| Kokoro takes `sid` only: no mixing API. The voices file is checked against the model. | **Voice blending isn't supported by the runtime.** It would need a modified voices file and a second Kokoro instance (about 100 MB more RAM). Not recommended. |
| There's no general ONNX session in sherpa-onnx's Java/Kotlin API, and no Smart Turn support. | Smart Turn would need either Microsoft's `onnxruntime-android` AAR (a second ONNX Runtime beside sherpa's `libonnxruntime.so`, risking a library clash) or a small custom JNI wrapper. Either is a native dependency, so it needs approval. |
| Offline Moonshine can give **"live" words** by re-decoding the growing recording every about 0.5 s (sherpa's own "simulated streaming" example). | Partial words in a later APK. Moonshine-tiny decode cost on the phone must be measured first. This isn't true streaming, and the docs will say so. |

---

## 5. Plan (prioritised)

Each item is behind a setting or flag. With them off, behaviour is exactly today's. One PR per stage.

### Stage B: engine only (no new APK)

| # | What | Source | Files | Benefit | Cost / risk |
|---|---|---|---|---|---|
| B1 | **Spoken style v2.** <ul><li>Huminizer 3.1's no-invention rule and #26 (don't re-explain).</li><li>No repeated acknowledgements ("Great question", "Absolutely").</li><li>Plain Australian-friendly English, no forced slang.</li><li>Natural uncertainty.</li><li>Remember and don't repeat.</li><li>Each bot's own personality still wins.</li></ul> | Huminizer (MIT) | `speech-style.ts` | Less chatbot tone, in the same AI pass | Slightly longer prompt (about 150 tokens) |
| B2 | **Conversation awareness** (rules, no AI call). Sorts each turn into: casual, question, instruction, correction, clarification, reflective, emotional, brief acknowledgement, stop/wait, or continue. It sets the **reply length** (brief / adaptive / detailed), a tone hint, and the beat. "Yeah, exactly" answering DanDroid's question is an answer; said while DanDroid talks, it's a nod. | LiveKit/Pipecat patterns; existing `interruptionKind`, `beatMs` | `speech-style.ts`, `call-session.ts` | <ul><li>"Is it worth it?" gets a question back, not an essay.</li><li>Long answers only when they're wanted.</li></ul> | Rules can misjudge; an eval suite guards them |
| B3 | **Kokoro phrase planning.** <ul><li>Natural pauses put back between phrases: about 300 ms at sentence ends, 120 ms at clauses, 500 ms between topics, scaled by pace.</li><li>Kokoro-sized chunks (§4.2).</li><li>Speakable numbers, times, dates and money ("9:30" → "nine thirty", "$12.50").</li><li>Questions end on the question mark, not cut mid-way.</li></ul> | Kokoro VOICES.md; sherpa Kokoro silence | `speech-style.ts` (`SpeechChunker`, `planPhrase`) | Less robotic rhythm and clearer numbers | First sound a little later with a fast AI (measured) |
| B4 | **Emotional delivery.** Adds curious, thoughtful, reassuring, playful, concerned and calm to the existing 4. **Honest label: post-processing** (speed and pitch through Kokoro speed and Sonic, plus pause shaping). Kokoro has no emotion input. Kept subtle: ±3–8 %. | — | `speech-style.ts` | Tone matches the moment | Overdone = cheesy; capped and optional |
| B5 | **Expressive sounds audit.** Keep the rationing. `{laugh}`/`{chuckle}` are Kokoro reading "Ha ha!" sped up, which sounds fake, so they're used only on the "Expressive" setting. Breaths and sighs (shaped noise) stay rare. No random filler. | — | `call-session.ts`, `speech-style.ts` | Fewer artificial sounds | — |
| B6 | **Natural Conversation settings** (collapsible, under Voice). Uses the existing switches: natural speech, listening sounds, smart waiting, beat = pace, interrupt by voice. New controls: response length, expressiveness, intelligent turn detection, adaptive interruptions, emotional delivery, natural pauses. Per-bot voices untouched. | — | `settings.ts`, `ui/src/settings.tsx` | One place to tune it | — |
| B7 | **Evaluation suite.** 30+ scripted scenarios (hesitation, corrections, "wait, wait", "yeah, exactly", long explanations, rapid exchanges, emotional turns, background speech, failures, flags off = identical calls). Runs in CI. | — | `engine/test/conversation-eval.test.mjs` + fixtures | Repeatable before/after | Simulated, not phone |

### Stage C: conversation timing (engine only)

| # | What | Source | Benefit | Risk |
|---|---|---|---|---|
| C1 | **Adaptive silence window.** It learns your pauses each call (moving average, floor about 450 ms, ceiling about 1.5 s). It's longer after an unfinished-sounding phrase and shorter after a clear question. The existing rules stay as the fallback. | LiveKit `DynamicEndpointing` | Fewer cut-offs, and no extra wait when you're done | Needs phone tuning |
| C2 | **More unfinished-speech patterns:** "What I actually meant was…", "Actually, no, wait…", "I was thinking, um…", "And then…". | Dan's examples | Doesn't jump in | — |
| C3 | **Reopenable turn.** If you start talking again within about 1.5 s of finishing, before DanDroid's first sound, the early reply is cancelled and your words are joined into one turn. | speech-to-speech | Fixes "it answered half my question" | — |
| C4 | **Turn-completion markers (optional).** The AI writes ●/◐/○ first, which is hidden; incomplete → keep listening. Free with the phone model. Off by default for cloud AIs (each pause costs a request). | Pipecat | Semantic turn detection in the same AI pass | A weak model may misuse the markers; it falls back to the rules |
| C5 | **Telemetry:** false-interruption rate (stopped, then only a nod or nothing), premature-reply rate (reopened turns, or "I wasn't finished"), and turn length by type. Numbers only, never words. | — | Targets become measurable | — |

### Stage D: needs a new APK (each needs Dan's approval to release)

| # | What | Benefit | New download? | RAM / CPU |
|---|---|---|---|---|
| **D1** | **Fix the Moonshine microphone** (§3.1): use VoiceWatch's shared feed with pre-roll and echo cancelling, plus nods while you talk. | First word kept after interrupting; less of DanDroid's own voice in your transcript | No | Less (one microphone, not two) |
| **D2** | **Pause, then decide** on interruptions. Fade out about 20 ms on your voice. If only "mm-hmm"/"yeah" or noise follows within about 1.5 s, **resume at the exact spot**; otherwise drop. | No restarted sentences | No | — |
| D3 | **Player polish:** <ul><li>10–20 ms fades at phrase edges and on stop (no clicks).</li><li>Even loudness across phrases and clips.</li><li>Per-phrase speed sent to **Kokoro natively** (better than Sonic); Sonic kept only for pitch.</li></ul> | Smoother joins | No | Negligible |
| D4 | **Silero-assisted interruption.** Silero's speech probability, together with loudness, decides "is this a person talking". | Fewer false interruptions | No (Silero already on the phone) | About 1–2 % of one core while listening (to measure) |
| D5 | **Live words from Moonshine** (re-decode every about 0.5 s while you talk). Feeds C1/C3 and lets read-only lookups start early (memory, calendar; never sending, paying or deleting). | Earlier turn decisions | No | More CPU while you talk (to measure) |
| D6 | **Smart Turn v3.2** (BSD-2, 8.7 MB, from Pipecat's **GitHub** repo). An audio end-of-turn check when Silero hears silence. Needs a Kotlin port of the Whisper features and an ONNX session (§4.3). Rule-based stays as the fallback. **Asks for approval** before any download or native dependency. | Better "finished or just pausing" | Yes, 8.7 MB | About 10–30 ms per check (unverified), about 20–40 MB |
| D7 | Moonshine v2 (with a sherpa-onnx upgrade), and/or Kokoro v1.0 (more and better voices, e.g. af_heart A). | Accuracy and voice quality | Yes | To measure |

**Not adopted:**
- LiveKit's turn-detector model (licence and size).
- Kokoro voice blending (no runtime support).
- Whole frameworks (Pipecat, LiveKit, speech-to-speech).
- Any cloud voice service.
- A second AI rewriting pass.

### Stage E: verification

- Full regression suite.
- The eval suite.
- Blind A/B listening: pairs rendered with desktop sherpa-onnx and the same Kokoro voice, old chunking and pauses vs new, labelled only A and B, for Dan to rate.
- Phone measurements from the voice ledger, against the targets: end of speech → first sound under 1.2 s, AI → audio under 500 ms, interrupt → silent under 150 ms, false interruptions near zero, $0 running cost.
- Each kept separate from simulated and desktop numbers.

---

## 6. Phone model first (Dan, 4 Dec 2026)

> "I want the local LLM to be the default use of AI unless required to use another service – is inaccurate, is unable to complete the complexity of the task."

**Today:**
- Each bot has one AI. A different service is only tried when the first one *fails* (outage, payment, size; `fallback.ts`).
- "Smart" model choice (`model-router.ts`) picks bigger or smaller models **within** one service. It never chooses between the phone and the cloud.

**Plan (engine only):** a "phone model first" setting, which Dan asked to be **on**. While the phone model is running, each request goes to it unless:
1. It's a big job (the existing `classify()` "heavy": coding, research, long writing, long requests).
2. It has attachments or images.
3. It won't fit the phone model's context window.
4. The phone model fails, times out or returns nothing.
5. You signal it was wrong ("that's not right", "ask Claude") → that turn is redone with the bot's normal AI.

Every switch is logged and shown ("answered by Claude: long report"). There's no second AI pass and no extra cost: escalation only uses the AIs already set up. Approvals, permissions and the never-send/pay/delete rules are unchanged.

**Risk to measure first:**
- A 4B model on the phone's CPU reads long instructions slowly.
- DanDroid's full instructions plus tool list can be several thousand tokens, and the phone model runs with a 4,096-token window.
- The first reply may be slow, and big tool lists may not fit.
- So the plan includes a **lean phone-model prompt** (core memory, fewer tools) and a voice-latency check before it's used for **calls**. For calls, the phone model is used only if its time to first sound is close to the targets; otherwise calls keep the bot's normal AI until it's tuned.

---

## Progress

### Stage B: built (engine only, off by default)

Switch: Settings → Voice → Natural speech → **Natural conversation (new)**. Off = calls exactly as before (tests hold the call instruction to the old wording, and `planPhrase` without options to its old output).

| # | Status | What was built |
|---|---|---|
| B1 | Done | `SPOKEN_STYLE_V2` (`engine/src/natural-speech.ts`): the old rules plus no invention, don't re-explain, no stock acknowledgements, plain Australian-friendly English, honest uncertainty, personality kept. |
| B2 | Done | `conversationKind()` sorts a turn into 11 kinds using patterns (no AI call). "Yeah, exactly" after DanDroid's question = an answer. `replyGuide()` replaces the fixed "one to three short sentences" with a hint per kind, adjusted by **Reply length** (brief / adaptive / detailed), plus a tone suggestion when the phrase player is on. |
| B3 | Mostly done | `NaturalChunker`: first phrase waits for about 8 words and a full clause, later short sentences are joined (up to 32 words), abbreviations ("e.g.", "Dr.") don't end a sentence, cues are never split. Fallbacks: after 900 ms with nothing said, it speaks what's there; when the stream pauses for 700 ms, finished sentences are spoken. Pauses before each phrase: 300 ms after a sentence, 120 ms after a clause, 500 ms at a paragraph break, ×0.75 Quick / ×1.3 Relaxed. "e.g.", "i.e.", "etc.", "&", "%", "vs" are said in words (the transcript keeps the original). **Not done:** spoken numbers, times and money ("9:30", "$12.50"). Kokoro's own text front end may already handle them, so this waits for the Stage E listening test rather than guessing. |
| B4 | Done | Tones curious, thoughtful, reassuring, playful, concerned, calm, neutral added. These and the older four are scaled by **Expressiveness** (Subtle ×0.5, Balanced ×1, Expressive ×1.4 of the change). **Post-processing only:** a small change of speed and pitch. Kokoro has no emotion input. **Tones** off = even delivery (pace cues still work). |
| B5 | Done | `{laugh}`/`{chuckle}` are dropped unless Expressiveness is Expressive, and the AI is told "no laughing" otherwise. Sighs and breaths are unchanged; listening sounds are still rationed. |
| B6 | Done (part) | Settings: `naturalConversation` (off), `responseLength`, `expressiveness`, `emotionalDelivery`, `naturalPauses`. Collapsible section in Voice. "Intelligent turn detection" and "adaptive interruptions" come with Stage C/D, when they do something; no dead switches. |
| B7 | Done | `engine/test/conversation-eval.test.mjs`: 24 turn-reading scenarios plus 19 checks on reply hints, the flags-off instruction, chunking, pauses, shorthand and tones. Also an end-to-end call test in `call-voice.test.mjs` with the setting on (fake phone and fake AI). **All simulated:** no phone or listening results yet. |

**Limits (honest):** the turn reading is pattern-based and will sometimes guess wrong; a wrong guess only changes the length hint. Fuller first phrases can make the first sound a little later with a slow AI; the 900 ms fallback caps that. No phone timings have been measured yet; Stage E does that.

## 7. Approvals needed

1. The plan and order: B → C → D → E, with phone-model-first alongside B.
2. **Phone model first on by default.** Dan asked for it, but the standing rule is that new flags start off. This is Dan's explicit request, so it's on, and it can be switched off in Settings.
3. Each APK release (Stage D, and PR #90 for loading voice files).
4. Optional downloads, only when reached:
   - Smart Turn v3.2, 8.7 MB, from GitHub.
   - Later Moonshine v2 / Kokoro v1.0, with a sherpa-onnx upgrade.

## 8. Rollback

- **Stage B/C:** switch off Natural Conversation (or the single control) in Settings → Voice, or revert the PR. The flags-off tests prove calls are identical.
- **Phone model first:** switch it off; bots go back to their own AI.
- **Stage D:** each change sits behind a setting, and an older APK can be reinstalled from GitHub releases.
