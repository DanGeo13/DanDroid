# Several requests at once, and spoken updates

Engine 0.18.8, app 0.19.11.

## Several requests at once

Ask for something new while a bot is busy and it starts straight away. The first one carries on.

- **A new request** gets its own worker: the same bot, with the same memory, tools, approvals and settings, but its own
  AI conversation. Up to four run together (the bot's own turn and three workers). More say "Waiting its turn".
- **A message that continues the one before** ("actually, make it Saturday", "send it to Mum") waits for the latest
  request and carries on its conversation. Plain code decides this (`carriesOn`), no AI.
- **Each request** shows its progress and a Stop button under your message. Stop at the top stops everything.
- **Answers** land in the same chat. One that arrives after a later request says "About: …". So does an approval or
  question card while more than one request is running.
- **A restart** marks unfinished requests "Stopped". They don't start again by themselves.
- Calls, routines and jobs keep their own order. A call to a busy bot waits for its current turn.
- To switch it off, tell Main "work on one request at a time" (setting `several_at_once`).

How it works: `engine/src/side-work.ts` (worker ids, what a worker owns, which request code is running for) and
`agent.ts` (`placeFor`, `startSide`, `deliver`). A worker's id is `<bot>-side-<hex>`. It never appears in the list of
bots, and tools always see the real bot, so a routine it makes belongs to the bot. A worker is told the chat so far and
which requests are being done elsewhere; the bot is told about them only once they're answered. Its private notes are
deleted a minute after it finishes.

## Telling you it's ready

`engine/src/request-updates.ts`: a request that took over 30 seconds, or ran beside another, raises a "Done" alert. It is
a phone notification only when DanDroid isn't on the screen.

## Spoken updates

`engine/src/spoken-updates.ts` reads out alerts that need you: approvals, questions, finished requests, reminders and
urgent alerts. Never copies of other apps' notifications.

| Situation | What happens |
| --- | --- |
| Earbuds connected, DanDroid on screen | It just says it |
| Earbuds connected, DanDroid not on screen | "Hi Dan, DanDroid here, just letting you know about…" |
| On a call, microphone in use, or already speaking | Waits up to 30 minutes, then says it |
| No earbuds, quiet hours, or switched off | Notification only |
| A car or speaker | Off until you switch that device on |

- The name comes from the Calls settings, or from what DanDroid remembers about you.
- An approval says what it's for, never its details, and you still approve in the app.
- Whether a Bluetooth device is a car or speaker is a guess from its name. Settings → Voice & assistant lists every device
  seen, each with a switch, and **Try it**.
- Android says whether earbuds are *connected*, not whether they're in your ears.
- It uses the phone's own voice and no AI. Music dips while it speaks.

The phone's side is `PhoneAudio.kt` (`/audio/state` and `/audio/focus`). It needs app 0.19.11 and no new permission.
