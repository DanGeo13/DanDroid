# Training a voice that stresses the right words (design)

Dan asked for this on 23 Dec 2026. It's a design: **nothing has been trained**. The tokeniser
(`scripts/voice-training/prosody_tokens.py`) is written and passes its own check on a made-up recording, not on real data.

## Why train at all

Bright's moods (see [warm-voice.md](warm-voice.md)) change the tune of a whole sentence. They can't stress one word.
Measured on 12 sentences, doubling a word's stress mark made it 10% to 17% longer and 1 dB louder, with no lift in
pitch. A person uses pitch, length and loudness together. That has to be learned.

**Target:** fine-tune a StyleTTS 2 model. It's the family Bright comes from, is small enough for a phone, and already
predicts length, pitch and energy separately. Kokoro's own training code wasn't found, so start from the StyleTTS 2
LibriTTS checkpoint.

## 1. Recordings and alignment

| Data | Use | Licence |
| --- | --- | --- |
| One voice actor, 5 to 10 hours, 48 kHz, half read and half unscripted talk | The voice | Written consent for a synthetic voice |
| LibriTTS-R, Hi-Fi TTS | General speech | CC BY 4.0 |
| Expresso | Study of styles only | CC BY-NC 4.0: keep it out of anything shared |

- Never use film audio, a public figure, or a paid service's voice. That includes the actor in "Her".
- Record whole conversations, not lists of sentences. Stress depends on what was said just before. Ask for about 15%
  prices, dates and times, and contrast pairs ("the *red* one, not the blue one").
- Transcribe word for word: every "um" stays. Mark sounds as `[breath]`, `[laughter]`, `[sigh]`.
- Trim only the outside of each clip, leaving 100 ms. **Never remove silence inside one.** Clips run 3 to 12 seconds and
  are cut at breaths, never in the middle of a breath group.
- Don't denoise so hard that breaths go. Level each session, not each clip, or quiet and loud lose their meaning.

Montreal Forced Aligner (3.x):

```bash
mfa model download acoustic english_mfa
mfa model download dictionary english_mfa
mfa model download g2p english_us_mfa
mfa validate corpus/ english_mfa english_mfa                      # unknown words, bad files
mfa g2p corpus/ english_us_mfa new_words.dict                     # read these by eye, then add them to the dictionary
mfa adapt corpus/ my.dict english_mfa voice_adapted.zip           # fit the aligner to this speaker
mfa align corpus/ my.dict voice_adapted.zip aligned/ --config_path mfa.yaml \
    --output_format json --fine_tune --single_speaker --no_textgrid_cleanup
```

```yaml
# mfa.yaml
beam: 10
retry_beam: 40          # a clip that needs more usually has a wrong transcript: fix that first
boost_silence: 1.25     # default 1.0; finds short pauses more willingly. Check by eye, 1.5 starts eating soft consonants
```

- `--no_textgrid_cleanup` keeps small silences that tidying would merge into words.
- Add `[breath]` and `[sigh]` to the dictionary as noise (`spn`), or breaths get glued to the next word.
- Throw out clips with a phone at the 30 ms minimum for three phones running, or a vowel over 400 ms that isn't last.
- Check 100 clips by hand. Aim for 90% of word edges within 25 ms before training on any of it.
- Take only **timing** from the aligner. Keep the model's own phoneme set for the text, and match by word.

## 2. Pitch, energy and rate, without flattening them

Flat speech has a simple cause. The same sentence can be said many good ways; a predictor trained on squared error learns
the average of them, and the average is monotone. So predict a *spread*, not one answer.

| Signal | Measure | Normalise | Predict |
| --- | --- | --- | --- |
| Length | Frames per phone, 12.5 ms each | log | Flow matching |
| Pitch | RMVPE or CREPE, checked by a second tracker | log, minus speaker mean, over speaker spread | Flow matching, plus a separate voiced/unvoiced yes or no |
| Energy | Loudness per frame, dB | per session | Flow matching, joined to pitch |
| Rate | Syllables per second in each breath group | speaker z-score | Given as an input, not guessed |

Split pitch in two: the slow fall across a sentence, and the quick movement on each syllable. Predict both. Otherwise the
slow part dominates the loss and word stress is lost.

```yaml
# StyleTTS 2, Configs/config_ft.yml: only what changes
batch_size: 8
max_len: 800            # was 400 (5 s). Room for a whole breath group and the next. Lower it if memory runs out
model_params:
  max_dur: 50           # 50 frames = 0.625 s. A pause over that needs two silence tokens (see below)
loss_params:
  lambda_F0: 1.0
  lambda_norm: 1.0      # energy
  lambda_dur: 1.0
  lambda_slm: 1.0       # judged by a speech model: this pushes against averaged delivery
  diff_epoch: 10
  joint_epoch: 30
# Added: these need new code in the predictor
variance:
  type: flow_matching   # replaces the squared-error heads for length, pitch and energy
  layers: 4
  hidden: 256
  steps: 8              # at use; distil to 2 for the phone
  temperature: 0.7      # 0 is flat, 1 is as varied as the recordings
  context: previous_two_sentences   # text embedding of what was said before
  lambda_spread: 0.2    # penalty when the spread of pitch per clip is narrower than the recording
  predicted_input: 0.3  # share of batches where the decoder hears predicted pitch, not the real one
```

- `context` matters most for stress: "I said *Tuesday*" only makes sense after someone said Thursday.
- `lambda_spread` stays small. Too high gives sing-song speech that scores well and sounds fake.

## 3. Phrasing tokens

| Token | Meaning |
| --- | --- |
| `<p1>` `<p2>` `<p3>` `<p4>` | Silence of 50 to 150, 150 to 350, 350 to 700, and over 700 ms |
| `<br>` | An audible breath, placed before its pause |
| `<em>` | The next word is stressed |
| `<laugh>` `<sigh>` | Those sounds |
| um, uh, mm | Ordinary words with their own phonemes, never stressed |

```text
Said:    It's TEN dollars less. (breath) So I'd get that one.
Tokens:  ɪts <em> tˈɛn dˈɑləɹz lˈɛs . <br> <p3> sˌO Id ɡɛt ðˈæt wˌʌn .
```

- **Punctuation and silence are separate tokens.** People pause where there's no comma, and run through commas. If a
  comma *is* the pause, the model can't learn that. Under 50 ms counts as part of a consonant and gets no token.
- **Stress is found by measurement.** A word is stressed when its pitch, vowel length and loudness together stand out from
  its neighbours, after taking out the natural fall and the stretch on the last word. At most one word in five.
- **Hide 30% of the pause and stress tokens** in training. The model learns to place them itself, and still obeys when
  they're given. That lets DanDroid mark the word that matters.
- The Kokoro list uses 114 of its 178 places, so these tokens fit without changing the model's size. Start each from the
  nearest existing one (`<p2>` from the comma), not from random numbers.

`python scripts/voice-training/prosody_tokens.py clip.json clip.wav` does the pauses, breaths and stress for one clip.

## 4. How to know it worked

| Check | Aim |
| --- | --- |
| Spread of pitch, made against recorded | 0.9 to 1.1 (below 0.8 is flat) |
| Pauses in the same places as a person | F1 over 0.75 |
| Listeners pick the stressed word from sound alone | Over 80% |
| Words heard correctly by a recogniser | No worse than today |
| Blind choice against Bright, and against a paid voice | At least 20 listeners, 30 sentences |

Automatic naturalness scores aren't enough: Bright with and without moods both scored 4.46.

## Order of work, and what it needs

1. **Pilot:** one hour of one consenting speaker, fine-tuned as it is. Stop here if it isn't clearly better than Bright.
2. Add the tokens. 3. Add the flow-matching predictor. 4. Shrink it, and convert it for the phone (ONNX, sherpa-onnx).

It needs a rented or owned graphics card (24 GB or more is a fair guess, not measured) and a paid, consenting voice actor.
Kokoro's makers report roughly 1,000 hours on a large data-centre card for training from nothing; fine-tuning should need
far less, and the pilot will show how much. Nothing is bought or rented without Dan's say-so.

## Sources

[StyleTTS 2](https://github.com/yl4579/StyleTTS2) ·
[MFA adapt](https://montreal-forced-aligner.readthedocs.io/en/latest/user_guide/workflows/adapt_acoustic_model.html) ·
[MFA options](https://montreal-forced-aligner.readthedocs.io/en/latest/user_guide/configuration/global.html) ·
[FastSpeech 2](https://arxiv.org/pdf/2006.04558) ·
[Over-smoothness in speech](https://arxiv.org/pdf/2202.13066) ·
[Flow matching for prosody](https://arxiv.org/html/2507.00227v1) ·
[Random lengths for unscripted speech](https://arxiv.org/html/2406.05401v1) ·
[Hi-Fi TTS](https://arxiv.org/pdf/2104.01497) ·
[LibriTTS-R](https://google.github.io/df-conformer/librittsr/index.html) ·
[Expresso](https://speechbot.github.io/expresso)
