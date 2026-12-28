---
name: DanDroid
description: A calm dark room with one light on. Quiet cards, plain words, and one glowing orb that is DanDroid.
colors:
  signal-yellow: "#ffcc00"
  on-yellow: "#0b0b0b"
  night: "#0b0b0b"
  night-card: "#1b1b1a"
  night-inset: "#2b2b29"
  night-float: "#262624"
  night-text: "#f4f4f0"
  night-muted: "#a8a8a1"
  day: "#f4f4f2"
  day-card: "#ffffff"
  day-inset: "#eaeae6"
  day-text: "#141413"
  day-muted: "#5c5c56"
typography:
  body: { fontFamily: "Figtree, Roboto, Noto Sans, sans-serif", fontSize: "1rem", fontWeight: 400, lineHeight: 1.45 }
  title: { fontFamily: "Figtree, Roboto, Noto Sans, sans-serif", fontSize: "1.2rem", fontWeight: 650 }
  greeting: { fontFamily: "Figtree, Roboto, Noto Sans, sans-serif", fontSize: "1.35rem", fontWeight: 600 }
  help: { fontFamily: "Figtree, Roboto, Noto Sans, sans-serif", fontSize: "0.88rem", fontWeight: 400 }
rounded: { inside: "0.8rem", card: "1.25rem", sheet: "1.6rem", control: "999px" }
spacing: { sm: "0.6rem", md: "1.1rem", lg: "1.6rem" }
---

# Design: DanDroid

The colours and sizes that ship are the variables at the top of [`ui/public/app.css`](ui/public/app.css). If this file
and that one disagree, fix whichever is wrong in the same change.

## The idea

A calm dark room with one light on. The light is DanDroid: a glowing yellow orb. Everything else is quiet, so what
needs Dan is easy to see. Dan asked for this on 24 Dec 2026, after using an assistant app whose approach he liked:
it starts the day by itself, everything has one obvious place, there's one Settings page, and suggestions are cards you
run or throw away. We follow that approach. We don't copy that app's logo, pictures, fonts or wording.

What stays DanDroid's own: the orb, the hand-drawn pictograms, signal yellow, Main and its helpers, and never sending,
paying or deleting without Dan's OK.

On 28 Dec 2026 he asked for that app's style, formatting and text size too, with DanDroid's own colours and some of its look.
So the chat has quiet bubbles on both sides, smaller text, the day and time only where there's a pause, and a drawer for the chats.

## Rules

1. **Yellow means DanDroid or "needs you".** The orb, counts, and the dot on live work. Never a background, a button or a
   decoration.
2. **No boxes in boxes.** Cards sit on the page by being a little lighter than it. No outlines and no heavy rules. Hairlines
   only between rows of one list.
3. **One main button.** Near-white in the dark, near-black in the light. Everything else is a quiet grey pill.
4. **A suggestion is a card.** What it is, why it came up, then **Start** and **Discard**. Nothing starts by itself.
5. **Say what's happening in words.** "Working on it", "Needs you", "Ready for you to check". Status comes from recorded
   steps, never a guess, and never from colour alone.
6. **Show the current value.** A settings row says what it's set to now ("Large text, dark"), not what the page is for.
7. **Motion explains.** The orb moves only while DanDroid works, listens or talks. With reduced motion on, nothing moves.
8. **Everything is in rem,** so Text size scales it all. Nothing is smaller than .8rem. Controls are at least 3rem (48dp).
9. **Text is easy to read.** At least 4.5 to 1 against what it sits on, in both themes. Measured lowest: 5.0 to 1.
10. **Sentence case, plain words.** No jargon, no all caps, no slang greetings.

## Pieces

- **Typeface:** Figtree (SIL Open Font License, in `ui/public`), one variable file. Weights 400 to 650.
- **Pictograms:** the hand-drawn set in `ui/src/icons.tsx`. Strokes overshoot and cross. No emoji for controls and no stock
  icon sets.
- **Orb:** `.orb` in app.css. Still when idle, moving while it thinks, following your voice while you talk.
- **Header of the three tabs:** `TabHeader`. Chats and bots on the left; the orb with one line about what it's doing, or the
  title, in the middle; Apps and skills and Settings on the right. Other screens use `ScreenHeader`, with Back.
- **Chat:** both sides are bubbles, text at 1rem. Dan's are a step lighter. The day and time sit in the middle after a pause of 30 minutes. Copy,
  Play and Share are under the newest reply; tap an earlier one for its own. An earlier web page is one line. The chat fades out under the header.
- **Chats and bots:** a drawer over Main's chat on a phone. New chat and New bot are plain rows.
- **Bottom bar:** `PrimaryNav`, one floating pill with Chat, Tasks and Yours. Scrolled well up in Main's chat, it folds into a button in the message box.
- **Day card:** `day-card.tsx`, at the start of the day in Main's chat. A greeting, one sentence made from real counts, up to
  two suggestions, and links to the Morning Brief and Tasks. Plain code writes it, not AI.
- **Helpers:** a small strip above the message box in Main's chat, one pill per bot that Main has set to work.
- **Message box:** + on the left; the microphone and one round button on the right. The round button is Send when there's
  something to send, End while you're talking, Stop while it works, otherwise the orb (Speak). A longer message gets the
  full width, with the buttons in a row underneath.
- **Dictating:** the message box becomes a line that follows your voice, with Cancel, Done and Send.
- **Talking:** the orb sits above the message box and the chat stays. No beeps, no mechanics on show. A bot that calls Dan
  still gets the full screen.
- **Sheets:** `Sheet` in `mobile.tsx`. Used for "Add to chat" and other quick choices.
- **Rows:** `SignRow` for places to go, `.set-row` for settings, apps and skills. Icon, name, one short line, arrow.
- **Big text on a narrow phone:** `data-tight` on the page (set in `appearance.ts`) switches the few places that need another
  layout.

## Not this

Coloured header bands, white outlines, gradients (other than the orb and the fade under the chat's header), shadows on cards, square badges, groups that hide
what's inside them, an "Advanced" section, or a second place for the same setting.
