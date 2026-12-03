# Phase 8 results — voice timing, before and after

Numbers come from the usage ledger (`GET /api/usage-ledger/voice`). Each step adds its before/after here.

## Step A — measurement (baseline)

Step A only measures; nothing about voice changed. The baseline comes from real calls on Dan's phone once this engine version is installed. CI only runs a stand-in phone, so these cells are filled from the phone afterwards.

| Step | Target | Baseline (phone default recognizer + voice) |
|---|---|---|
| Start talking → first words on screen | < 300 ms | not measurable until step B |
| Stop talking → words final | < 150 ms | not measurable until step B (includes the 700 ms silence window today) |
| Heard you → AI starts answering | track | _from phone_ |
| AI starts → first sound | < 500 ms | _from phone_ |
| You interrupt → DanDroid silent | < 150 ms | _from phone_ (the app has measured this since the calls update; also in Settings → Voice → check-up) |
| Heard you → first sound (whole turn) | < 1.2 s | _from phone_ |

Per listening path (on-device vs phone speech service) and speaking path (phrase player vs plain) are shown on the Usage screen.

## Tests (step A)

- `npm test` on the phone-like runtime: **324 tests, 322 pass, 0 fail, 2 skipped.** The existing call tests pass unchanged (no change to call behaviour).
- New: `voice-timing.test.mjs`. A full call with a stand-in phone: a row per reply, the interrupt row, each timing within its parts, the summary against targets, and **no words from the call in the ledger file**.
