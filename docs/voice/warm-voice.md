# A warmer voice, a calmer pace, and prices said properly

Dan asked for this on 23 Dec 2026: speech was too fast, hard to follow, and got prices wrong. Dan wanted a realistic,
well-paced female voice, warm and close like the assistant in the film "Her", better than the best paid ones.

## What was wrong

1. **No breaths.** The player trims the silence round every phrase, and nothing put it back, so sentences ran together.
2. **Lists and tables ran on.** A line with no full stop joined the next one.
3. **Prices were left to the voice.** "$5–$10" was read as "$510", and "$12.50/kg" as "slash kg".

## What changed for every voice (engine)

- **Words, not figures** (`engine/src/spoken-words.ts`): prices, dates, times, amounts, phone numbers, postcodes and
  shorthand are written out in Australian English before any voice sees them. "$12.50/kg" becomes "twelve dollars fifty a
  kilo". Only what's spoken changes, never the text on screen. Dan's own pronunciations still win.
- **Breaths:** 300 ms between sentences, 500 ms between list items and topics (a little less on Quick, more on Relaxed).
- **Whole sentences:** calls wait up to 0.6 s (was 0.3 s) for a full first sentence before starting with a part of one.
- **Pace:** speed 1 in Settings now asks the voice for 88% to 93% of its own "normal" (`atPace` in `speech-style.ts`).
  Podcasts and voice checks use the same rule.

## The new voice (needs the new app)

**DanDroid Warm** is Kokoro v1.0 at full size (Apache-2.0), run by the same speech library as before. It's a 350 MB
download, only when Dan taps Download, from the same GitHub releases and checked against a fixed SHA-256.

Three of its voices are DanDroid's own, mixed on the phone from the model's voices (`BLENDS` in `LocalVoice.kt`). They're
original: none copies a real person, including the actor in the film.

| Voice | Mix | Sounds like |
| --- | --- | --- |
| Warm (the default) | 70% Heart, 30% Nicole | Relaxed and close |
| Soft | 50% Heart, 50% Nicole | Quieter, breathier |
| Bright | 80% Heart, 20% Nicole | A little livelier |

Once it's in use, tap Warm, Soft or Bright beside it to choose one and hear it.

Loading it frees any other on-phone voice from memory first. It starts loading while the answer is being written.

## Measured on a desktop computer, not a phone

Eight sentences full of prices, dates and times. A separate speech recogniser wrote back what it heard. The quality
score is DNSMOS, an automatic guess (1 to 5) at how clean speech sounds to people. It doesn't measure how human it is.

| | Before (older Kokoro, Bella) | DanDroid Warm |
| --- | --- | --- |
| Quality score | 3.10 | 3.39 (Bright 3.43, Soft 3.32) |
| Time to make one second of speech, 4 threads | 0.69 s | 0.2 to 0.35 s |
| Same shopping message | 25 s | 29 s |
| Prices | Several wrong | All heard correctly |

Also tried: Pocket TTS (dropped words, and needs a recording of someone to copy), and the smaller Kokoro v1.0 file
(more than twice as slow here). Groq's free cloud voice allows 3,600 tokens a day, too few for daily use.

## Not known

- Whether it beats ElevenLabs or ChatGPT's voice. No side-by-side was done, and those use far bigger models in data
  centres. Dan's ears are the test.
- How quick it is on Dan's phone. If it can't keep up, there will be gaps between sentences; use the older Kokoro.
- Its use of memory on the phone (about half a GB is expected).
