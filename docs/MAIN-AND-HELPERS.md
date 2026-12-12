# Main, helpers, settings by chat, and "What I did"

Engine 0.17.78. This update makes the app quieter: one main chat, short-lived helpers instead of bots that stay open,
and settings DanDroid changes itself when you ask in chat.

## Main and earlier chats

- The main assistant is now called **Main** (it was "Maus"). On the first start after the update, a bot named Maus is
  renamed once. Its instructions are swapped only if they were still the original ones, so your own edits are kept.
  (`bots.ts`: `mainBot`, collection `bot-migrations`.)
- Home lists **Main**, then **Earlier chats** (six, then "Show all"). Tap an earlier chat to go back to it. The chat
  you were in is saved to the list first, so nothing is lost. **New chat** starts a fresh one.
  (`chatList`, `reopenChat`, `POST /api/bots/:id/archives/:chat/reopen`.)
- Other bots are folded under **Other bots**. None were deleted, because routines depend on them.

## Helpers (short-lived bots)

Main can start a helper for a separate job (`helper_start`). A helper:

- closes by itself when its job is done, when the main chat moves to a new conversation, or after 1 to 30 days;
- never has more freedom than the bot that started it (it always asks before risky things, and has the same tools or
  fewer);
- can't start helpers of its own. At most 4 can be open at once.

When a helper closes, any routines it made move back to Main, and Main's chat gets a one-line note.
(`helpers.ts`. A sweep runs every 5 minutes and at start-up.)

## Settings by chat

Settings → **Overview** is the first page. It shows:

- **Needs you:** sign-ins and phone permissions, the only things DanDroid can't do for you;
- **Looked after for you:** the current values, read-only;
- **All settings:** folded away, for when you want to look.

To change a setting, tell Main ("quiet hours from 10pm to 6:30am"). Main uses `settings_change`
(`self-settings.ts`). Any change that loosens a safety limit asks for one OK first: raising the daily action or AI
limits, turning off phone-AI-only, or letting an action happen without asking. Every change goes in "What I did",
with the old value and how to undo it.

## What I did

More → **What I did** keeps one record of every action, newest first. Each entry shows:

- who started it (you, DanDroid on its own, or a routine);
- why, the tools used, and how it went;
- a filter, and a **Share** button that saves a Markdown report to Downloads.

(`process-log.ts`, `GET /api/process-log`, `POST /api/process-log/share`. Anything that looks like a password or a
code is hidden before it's saved.)

## Routines

- **Keeps failing:** after 3 failures in a row, you get ONE "keeps failing" notification with the reason. Further
  failures are quiet until the routine works again. The routines screen shows the streak.
- **End dates:** a routine can have an end date ("watch this for two weeks"). On that date it pauses itself (it isn't
  deleted) and tells you once.
- **Task code:** see [TASK-CODE.md](TASK-CODE.md). Routines that worked twice with AI are turned into saved code
  that runs without AI. This now also catches up on routines made before the update, a few minutes after start-up.

## Chat scrolling and time estimates

- When you send a message, the "thinking" steps stay in view. When a long reply starts, the screen stops at its first
  line so you can read it. Touch or scroll at any time to stop the screen moving. **Jump to live** brings it back.
- Longer jobs show "Jobs like this usually take about N min". This only appears with at least 3 similar finished jobs
  that took over a minute, so it's never a guess.

## Needs a phone test

These are tested on a computer (unit tests, engine tests, and screenshots in a phone-sized browser), not yet on the
phone:

- scrolling and touch-to-stop in the WebView;
- Share from "What I did";
- the Maus → Main rename on real data.
