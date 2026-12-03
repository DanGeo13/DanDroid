# Check-ins (`features.proactive.heartbeats`)

**What it does:** every 15 minutes (5–240, set in Automations) DanDroid looks for:
- new unread mail from the last day (Gmail through Composio, if connected)
- events starting in the next hour (your chosen calendars)
- automations that failed, timed out or were missed in the last day and won't retry
- things waiting on you for more than a day (approvals and cards)

**No AI is used.** It sends **one** summary, and only when something is **new**. Each item is reported once.

**Rules:** check-ins always go through the guard rails, even when the guard-rail switch is off:
- In quiet hours the summary is held, and those items are sent when quiet hours end.
- Over the daily limit it isn't sent. Those items are marked done and logged.
- With "Send you a notification" set to "Ask me first", it appears as a card.
- For a failed routine it adds **"Run it again?"**, which always asks. Nothing is rerun by itself.

**Screen:** Automations → Check-ins: switch, interval, "Check now", last result and summary.

**API:** `POST /api/automations/heartbeat` runs one now (400 if switched off).

**Code:** `engine/src/proactive/heartbeat.ts`, started from `main.ts`.

**Plan name:** "heartbeats". Native, no service.

**Rollback:** switch off. The timer still ticks each minute but does nothing. `heartbeat.json` can be deleted.
