# Voice timing (Phase 8 step A / 8.7)

**What it does:** for every spoken reply in a call, DanDroid writes one row to the usage ledger (the same file as Phase 1, not a new store):

| Field | Meaning |
|---|---|
| `firstTokenMs` | heard you → the AI's first words |
| `tokenToAudioMs` | AI's first words → first sound: queueing, making the phrase, and the phone starting playback (the phone reports that last part) |
| `turnMs` | heard you → first sound, including the short beat DanDroid leaves before answering (`beatMs`) |
| `silenceMs` | the silence window that ends your turn (a setting, not measured) |
| `stt` / `tts` / `ttsEngine` | the listening path ("on-device" or "phone speech service"), the speaking path ("phrase player" or "plain") and the voice engine |
| `tokens` | AI tokens used while answering (API-key calls only) |
| `noAudio` | stopped before any sound |

Each interruption also gets a row: your voice → DanDroid silent (`interruptMs`, measured by the phone).

**Never what was said.** Numbers and names only; tested by searching the ledger file for the words used in the test call.

**Where to see it:** Usage screen → Voice calls (needs the "New screens" switch), or `GET /api/usage-ledger/voice?days=30`. The screen shows typical (median) and slowest 10% against the Phase 8 targets.

**Not measured yet:** start talking → first words, and stop talking → final words. These need the phone app to report them (Phase 8 step B, a new APK). With "plain" speech (natural speech off), the phone doesn't report when sound starts, so only the AI timing is kept.

**No switch:** it's passive like the rest of the ledger. It makes no new calls to the phone; it reuses the timings calls already collect.

**Rollback:** revert the PR. Voice rows are ignored by the token totals, and the ledger keeps its last 3,000 rows.
