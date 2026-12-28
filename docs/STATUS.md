# Where work stands

The current version numbers are in [`version.json`](../version.json). Update this file in the same PR as the work
it describes.

## Built, waiting for review: 170 more jobs without AI, and a new look for the chat

Engine 0.18.21, no new Android app. Dan asked on 28 Dec 2026.

**Jobs.** 170 of the 753 jobs that were a message for the AI are now done by plain code (`actions.ts`, `watches.ts`):

- **Reads:** Gmail searches and pulling out order, tracking and booking numbers; Drive files by name; today's notifications; who's waiting; leave
  times, traffic and public transport; places ahead; term dates; old chats; web page tables and links.
- **Saves, only when Dan taps the button:** tasks, a timed calendar event, place reminders, details to remember, links.
- **Watches:** prices, stock, tickets, new notices, a website going down, emails, messages, clashes, bills, weather. Each is a routine that runs saved code.
  A page that only draws itself with JavaScript can't be watched this way, and the run says so.

583 still use the AI: writing, explaining, planning, understanding pictures and long emails, and acting on websites.

**Look.** Smaller text and tighter spacing, bubbles on both sides, times only after a pause, a drawer for chats, and earlier web pages as one line. Colours,
orb, typeface and pictograms are unchanged. See `DESIGN.md`. A text size above Default is set back to Default **once**; Settings still changes it.

**Checked:** new tests run the jobs and every watch against made-up Gmail, Drive, Calendar and web pages, and the look in a desktop browser at phone size.
**Not verified:** nothing has run on a phone or with Dan's real accounts. Driving, public transport and "ahead of me" jobs were only run with
nothing set up; the engine code behind them has its own tests. Claude alone wrote it, and nobody else has reviewed it.

## Built, waiting for review: Things to ask (the job library)

Engine 0.18.20 (numbers here are for 0.18.21), no new Android app. On 28 Dec 2026 Dan asked for a full list of what DanDroid can do, five times more of it, and then TypeScript
code for all of it. **Yours → Things to ask** lists 1,132 jobs in 27 groups, with search. Tap one to run it.

| What the job's code does | Jobs | Uses AI? |
| --- | --- | --- |
| Works it out from what's typed (`sums.ts`) | 35 | No |
| Reads calendar, tasks, bills, weather or routines, and changes nothing (`lookups.ts`) | 69 | No |
| Reads email, Drive, messages, trips, web pages and more, saves something, or starts a watch (`actions.ts`, `watches.ts`) | 166 | No |
| Sets a reminder that runs saved code | 30 | No |
| Asks something DanDroid already answers with plain code | 14 | No |
| Opens the screen where it's done, and says where to look | 235 | Opening it, no. Some screens do, such as reply drafts |
| Puts a clear message in Main's message box, for Dan to read and send | 583 | Yes, when sent |

- **Code:** `engine/src/job-library/`. The list is in `catalogue/`, one file per group. To add a job, add a line there.
- **Nothing acts by itself.** A job saves something only when Dan taps its button. Messages go through Main and the usual approvals.
- The 583 messages add no new abilities. How well they go depends on the AI, the connected apps and the website.

**Checked:** a test runs all 1,132 and checks that each gives an answer, a screen or a message. Sums are checked against answers worked out by hand,
and lookups against a made-up calendar, tasks, bills and weather. **Not verified:** nothing has run on a phone, the 583 messages haven't been sent
to a real AI, and the lookups haven't read Dan's real calendar. Claude alone wrote it, and nobody else has reviewed it.

## Built, waiting for review: more repeating jobs without AI

Engine 0.18.19, no new Android app. On 28 Dec 2026 Dan chose to keep TypeScript for saved code (Blood and Rust can't be compiled on the
phone) and asked for more jobs to run without AI. These kept jobs on AI for no good reason, and are fixed:

- **One word** ("summary", "review", "reply") anywhere in the job. Now a summary of facts (calendar, bills, to-dos, weather) can be code.
  Making up or weighing up words (drafts, advice, "summarise my emails") still uses the AI.
- **Any condition.** Now "if a bill is due in the next 7 days" can be code. "If it looks urgent" still uses the AI.
- **Saved code couldn't see** to-dos, Payday bills, the forecast or weather warnings. Now it can read them, and change nothing. Code that reads bills or
  to-dos can't open web pages.
- **One "no" from the AI was for good.** Jobs refused before are offered once more, now that saved code can do more.
- "Show my routines" and the Automations screen say **why** a job still uses AI.

**Checked:** on 30 made-up jobs written after the rules, 7 of the 16 that plain code can do were allowed before, and 16 are now. Of the 14 that need
the AI, 13 were kept on it before and after (the AI can still refuse the other). That is which jobs may be *offered* to saved code.
**Not verified:** how many of Dan's own routines move over, and how good the code is that his AI writes for them. The tests use a stand-in AI and
nothing has run on a phone. Each job that moves costs one or two AI calls to write its code. Claude alone wrote it, and nobody else has reviewed it.

## Released on 24 Dec 2026: a small message box, and hearing (again)

Engine 0.18.18 and app 0.19.17 (**a new Android app**). On 24 Dec 2026, on engine 0.18.17, Dan said an empty message box is huge,
swiping the chat doesn't shrink it, and neither voice mode nor the mic button turns his voice into words.

- **Message box: cause found and fixed.** Its height was set while typing and never put back after sending. It's now measured from
  its words each time, and one row when empty, also at large text. Not typing, a long draft shows two lines.
- **Swipe the chat** and the keyboard goes away.
- **Hearing: the cause on Dan's phone is still not confirmed.** Both ways in share the same microphone and listener. Fixed there:
  - Two apps recording at once: Android gives one of them silence. Dan's screenshots show the green in-use dot all the time, in other apps too,
    so something may be holding the microphone (or camera). DanDroid's recording is now marked private, which wins; it notices being silenced,
    takes the microphone back, or says another app has it (`Mic.kt`).
  - DanDroid could itself keep the microphone open for good: ending a call on hold opened it again. It now closes after 15 s unused.
  - The small listener (Moonshine Tiny) misses clear speech, and the mic button never offered the better one. "Not now" in voice mode
    also hid it for good. Both now offer it when no words come.
  - If the big listener takes the engine down twice, the small one is used until the next app version.
- **Settings → Voice & assistant → On-phone voice → Check my hearing** listens once and says what went wrong, with the numbers to send back.
- An old "Unable to resolve host" no longer stays under Updates after a check that worked.

**Not verified:** box, swipe and messages were tested in a desktop browser with a stand-in phone. The Android microphone changes compile and
the unit tests pass, but they've run on no phone. Claude alone wrote it, and nobody else has reviewed it.

## Released on 24 Dec 2026: jobs from messages go in Tasks

Engine 0.18.17, no new Android app beyond 0.19.16. Dan asked that things like "remember to…", "can you go and get…" and "this needs to be
done by…", from any messaging app, email or other system, end up in the to-do list.

- **Plain code on the phone** (`asked-of-me.ts`), no AI and nothing sent anywhere. It finds the job, who asked and any day or time.
- **Where:** Tasks → Suggested, with their words. **Add to my list**, **Start** or **Discard**. Nothing starts by itself.
- **From:** WhatsApp, Messenger and the other messaging apps, any other app he lets DanDroid read, and Gmail every 15 minutes (its
  Updates tab once an hour, for bills, bookings and school systems).
- **Left out:** group messages not for him (unless they're to everyone, with a day), selling, common scams, and anything with a code or password.
- Ask Main to "stop suggesting jobs from messages" to turn it off (`todos_from_messages`).

**Limits:** it goes by wording, so it misses hints ("the bins are overflowing") and sometimes suggests ordinary chat. On 40 made-up messages
it hadn't been built around, it found 17 of 20 jobs and wrongly suggested 6 of 20 chats; what that showed was then fixed, and it hasn't been measured
again. It sees a message only if its notification is read, so muted chats, chats already open, and pictures or voice messages are missed.
Gmail's Promotions, Social and Forums tabs aren't read, and Outlook only through its notifications.

**Not verified:** tested with a stand-in phone, not with real messages on Dan's phone.

## Released on 24 Dec 2026: the live browser and form filling

Engine 0.18.16 and app 0.19.16 (**a new Android app**). Comes after the calmer DanDroid below. On 24 Dec 2026 Dan asked to see
the page a bot is on and take over where needed, with forms filled in from saved details, tappable choices for the rest, and
as little AI as possible.

- **A live card in the chat** for each page a bot opens: the picture, what's filled in, and **Open browser**, **Take control**
  and **More** (let the bot carry on, close the page).
- **Take control** shows the same page full screen, with everything already on it. The phone itself refuses every bot until
  it's handed back (`BackgroundBrowser.held`), and a bot that was waiting then carries on.
- **Forms are filled by plain code** (`form-page.ts`, `form-match.ts`, `live-browser.ts`). A bot calls `browser_fill` once; there
  is no AI per box, per answer or per page. Choices become buttons, and "Car" or "Postcode: 2000" in the chat also works without
  an AI, as does "fill in this form https://…". Boxes it isn't sure about, or that are about someone else, are asked, not guessed.
- **My details** (Settings): name, contact, address and number plate, locked by the phone. Each site needs one OK first. Bots
  are told which boxes were filled, not what's in them, and get no pictures of the page afterwards.
- **Always Dan's:** passwords, codes, card, bank, tax file and licence numbers, "not a robot" checks and anything that pays.
  The page's own button is only pressed by his tap on a button with the same words.

**Limits:** forms inside another site's frame, custom drop-downs and file uploads need Take control. Some sites block browsers
inside apps. Cards say Closed after DanDroid restarts, because its pages close too.

**Not verified:** tried with a made-up form in desktop Chromium behind a stand-in phone. The Android app builds, but the
full-screen page, its keyboard and menus, and real websites haven't been tried on a phone. Nobody else has reviewed it.

## Released on 24 Dec 2026: breaths

In the same version as the live browser. On 24 Dec 2026 Dan asked for breaths in the voice. Plain code (`breaths.ts`) puts a soft
in-breath in some of the gaps between sentences: only after enough has been said, only before a sentence worth one, and never
regularly. Each differs in length, loudness and sound. Calls, voice mode and reading aloud. On by default, with a switch in
Settings → Voice & assistant. The voice and its pace aren't changed. The app before 0.19.16 plays them all with the same sound.

**Not verified:** the sound has been measured, not listened to, and not tried on a phone.

## Released on 24 Dec 2026: no silent thinking

Same version. Dan asked for "smart responses if extra thinking time is required instead of long pauses with no response".
Plain code (`thinking-aloud.ts`), no AI. About 2 seconds into a slow answer on a call it says a few words that fit the question
("Let me look at the forecast"), gentler ones for someone who's upset, and not the same line twice running. If it then goes quiet, even
after the reply has started, it says what it's doing: after about 6 seconds, then further apart, with a way to cancel. It never
says anything about the answer. The switch is the existing "Let me check" one. Voice mode outside calls is unchanged.

**Not verified:** tested with a stand-in phone and AI, not on a real call.

## Released on 24 Dec 2026: check a design before it's made

Same version, no new Android app needed for this part. Dan asked to see a rough mock-up and all the wording first, to save tokens.

- A bot calls `design_draft` with a list of parts. Plain code draws the mock-up, so no picture is made for a draft.
- He fixes any wording on the card (no AI), then taps **Looks good, make it**, **Change the layout** or **Drop it**.
- The final is made once, from his exact words, and fixed only for real mistakes.
- Skills he already saved are followed as they are, with this step put first. Picture-making and Canva uploads through connected
  apps are refused until the latest draft is approved (OK lasts 2 hours). If the bot tries again without one, he's asked.

**Limits:** the lock knows picture and Canva tools by name, so a tool with an unusual name isn't caught, and the bot then only has
its instructions. "Make it once" is an instruction, not a limit in code. The mock-up shows layout, not real fonts or pictures.

**Not verified:** not tried with Dan's own saved skill or a real Canva account.

## Ready for review: a calmer DanDroid

Engine 0.18.15, no new Android app. On 24 Dec 2026 Dan showed an assistant app he likes and asked for DanDroid to be
overhauled the same way, keeping what's special to it: "Keep the main chat, which will spin off other bots for temporary
jobs, or ongoing in the background if necessary."

- **Look.** A calm dark (or light) room, soft cards, one typeface (Figtree), and one glowing orb. The yellow bands, outlines
  and "Advanced" sections are gone. The pictograms, yellow, text sizes and themes stay. See [DESIGN.md](../DESIGN.md).
- **Main starts the day.** A card in Main's chat: a greeting, what's really waiting, and up to two suggestions with why, to
  **Start** or **Discard**. Plain code writes it, so it costs no AI use.
- **Helpers.** Bots that Main has set to work show above its message box and in Tasks.
- **Tasks** replaces For you and the old Tasks screen: approvals, suggestions, what's under way (with its real steps) and
  the to-do list, in one place. Old links still work.
- **Yours** keeps the day, money, saved things, goals and routines. Nothing is folded away.
- **Settings** is one page with search. Each row shows its current value.
- **Apps and skills** is new, at the top of every tab: connected apps, skills and tools together, with one search that
  also finds new ones. Adding a skill or connecting an app still takes its own tap.
- **Add to chat** (+): Camera, Photos, Files, Apps and Skills. Picking an app or skill only starts your message.
- **Voice in the chat.** Dictating shows your voice moving, with Cancel, Done and Send. Talking keeps the chat on screen with
  the orb above the message box. The voice, hearing and speaking parts themselves aren't changed.
- **Starts lighter.** Settings load when first opened, so the code read at startup is about a third smaller.

**Not verified:** checked in a desktop browser at phone sizes with made-up data and a stand-in phone, in both themes and at
the biggest text size. Not tried on a phone. Claude alone wrote it, and nobody else has reviewed it.

## Released on 23 Dec 2026: replies you can hear, sooner, and far better hearing

Engine 0.18.14, app 0.19.15. On 0.19.14 Dan's words do arrive (screenshots, 23 Dec 2026), so the deafness is fixed. But no
reply was heard, replies took about 20 seconds or never came, and only very clear speech was understood.

- **Replies that were written but never spoken: reproduced and fixed.** Any small noise while DanDroid was thinking stopped
  the reply. By the time it had decided the noise was nothing, the reply had been written, so it was taken as already said
  and thrown away. Now a noise only pauses the voice, the reply keeps being made, and only real words end it. DanDroid's
  own voice coming back through the microphone, and "Are you speaking?" while it thinks, don't end it either.
- **Loudspeaker.** Call sound could also end up in the earpiece, because Android can drop the loudspeaker choice partway
  through. It's now checked while playing and put right (`CallAudio.kt`), and call volume is at least 70% during a call.
  Whether this happened on Dan's phone isn't known.
- **Sooner.** Calls were always barred from the free, quick AI by a check meant for something else. They can now use it, and
  the time, date and weather are answered without AI. Waiting for an unfinished sentence takes 2 s, not 8.
- **Hearing.** New listener: Parakeet, 482 MB, offered in voice mode and in Settings, on phones with 8 GB of memory or more.
  On ten real recordings, also with added noise and echo, it got nearly everything right. The old one (Moonshine Tiny)
  returned nothing at all for some clear recordings and garbled others.
- **Settings → Voice & assistant → On-phone voice** shows how long each part of the last spoken reply took, and where the
  sound came out.

The first release try (engine 0.18.13) stopped at the tests on 23 Dec 2026, and nothing was published. "What's the weather
like for the beach?" on a call was looked up as a town called "the beach". Now a place that isn't a name, or can't be found,
goes to the AI, and the forecast's credit is no longer read out loud. Fixed in 0.18.14.

**Not verified:** not tried on a phone. How fast Parakeet and the voice are on Dan's phone isn't known. The free AI only
helps if Groq or OpenRouter is set up. Claude alone wrote it, and nobody else has reviewed it.

## Released on 23 Dec 2026: DanDroid hears by itself, and a simple voice mode

Engine 0.18.12, app 0.19.14. After 0.19.13, Dan said on 23 Dec 2026 that voice mode and the chat mic still pick up no words
at all, and asked for something as seamless as ChatGPT: no beep, no mechanics on show.

- **Its own listener everywhere.** Voice mode, the chat mic and the long-press assistant now use DanDroid's own microphone
  and recognizer (Moonshine, already in the app). Google's speech service was the one thing both failing routes shared; it
  can go deaf without saying so, and it makes the beep. The listener is a 109 MB download that Dan is asked about on first
  use. It's then used automatically, unless the phone's is chosen in Settings.
- **Quiet microphones.** Calls ignored anything under -50 dB. That's gone, and quiet sound is turned up (`AutoGain.kt`).
  Tested on a desktop with the real models: at a very soft -61 dB, voice detection went from 0% to 95% of the speech, and
  plain noise still counted as nothing.
- **Dead microphones.** If the phone-call microphone gives nothing, the plain one is tried. If none gives sound, the screen
  says the phone is blocking the microphone and what to do.
- **Voice mode:** one shape that moves with your voice, and captions, mute and end. No greeting, "still there?" or spoken
  error messages. A cough no longer loses the reply: it carries on. Leaving the screen ends the call.

**On Dan's phone:** it hears Dan, but see above for what was still wrong. Claude alone wrote it, and nobody else has
reviewed it.

## Released on 23 Dec 2026, but Dan still wasn't heard: a pace that moves, and letting go of the microphone

Engine 0.18.11, app 0.19.13. Dan asked for it on 23 Dec 2026. The voice itself is unchanged.

- **Pace:** it speeds up and slows down inside each sentence, differently every time ([voice/warm-voice.md](voice/warm-voice.md)).
  New setting **Changes of pace**: Even, Natural, Lively (Dan's pick, and the default). The speed slider now moves in 5% steps.
- **"It doesn't hear me at all":** Dan's words. **The cause isn't confirmed**, and Dan hasn't said on which screen. Found by
  reading the code, and fixed:
  - A call left on hold, or a podcast you stopped by talking, kept the microphone with no time limit. While DanDroid holds
    it in phone-call mode, Android gives other listeners, such as Google's speech pop-up, only silence. DanDroid now lets go
    whenever you tap the mic or Talk, and takes it back afterwards (`engine/src/mic.ts`). This fits hearing nothing best.
  - Google's pop-up could close without a word. DanDroid now says "I didn't hear anything."
  - The chat mic and the assistant's Talk button didn't stop a reply being read out, so the phone could hear that instead.
  - On calls, a microphone that failed or gave only silence was never noticed, so the call sat there deaf. Now it's
    opened again, and the phone's own speech service is used meanwhile.
  - On calls, a soft voice might never count as "talking". The recognizer now checks for itself every 6 seconds.
  - While a slow voice was still being made, you had to talk louder to be noticed. Now only while it can be heard.

**Not verified:** none of this has been tried on a phone. Claude alone wrote it, and nobody else has reviewed it.

## Released on 23 Dec 2026: a warmer voice, a calmer pace, and prices said properly

Engine 0.18.10, app 0.19.12. Dan asked for it on 23 Dec 2026. Details: [voice/warm-voice.md](voice/warm-voice.md).

- Every voice: prices, dates and times are written out in words first, sentences and list items get a breath between them,
  and the normal speed is a little slower. This part needs no new app.
- New app: **DanDroid Warm**, an original female voice. Bright, the one Dan picked, is the default,
  and it changes its tone to suit each sentence and what Dan just said. A 350 MB download, only when Dan
  taps Download in Settings → Voice & assistant → On-phone voice.

- A design for training a voice that stresses single words: [voice/training-pipeline.md](voice/training-pipeline.md).
  Nothing has been trained; it needs a graphics card, a consenting voice actor and Dan's go-ahead.

**Not verified:** nobody has heard it on a phone, and its speed there is unknown. Claude can't hear audio, so Dan's ears
are the test; it isn't proven better than ElevenLabs or ChatGPT's voice. The new Android code couldn't be compiled here
(the Maven download site is limiting this computer); the release run compiles it. Claude alone wrote it, and nobody else
has reviewed it.

## Merged (#166): free AI first, and small checked steps when ChatGPT is out

**Release:** run 51214679890 passed its tests on 23 Dec and is waiting for Dan's two approvals.

Engine 0.18.9, no new app. Dan asked for both on 23 Dec 2026. Details: [AI-PROVIDERS.md](AI-PROVIDERS.md).

- Everyday requests go to Groq's and OpenRouter's free models, in small packets that fit their limits. ChatGPT keeps the
  hard, private and acting ones, and takes over when a free model is slow or unsure.
- When ChatGPT's allowance runs out, free models work in small steps. Each step shows whether a second AI checked it.

**Not verified:** never tried with the real Groq or OpenRouter, or on a phone; the tests use stand-ins. Claude alone
wrote it, and nobody else has reviewed it.

## Merged (#164): several requests at once, and spoken updates

Engine 0.18.8, app 0.19.11. Dan asked for both on 23 Dec 2026. Details: [SIDE-BY-SIDE.md](SIDE-BY-SIDE.md).

- A new request to a busy bot starts straight away (four at once; more wait). Each shows its own progress and Stop. A
  message that continues the one before ("actually, make it Saturday") waits for it.
- When a request that took over 30 seconds, or ran beside another, is ready, a notification says so if DanDroid isn't
  on the screen.
- With earbuds connected and no call on, DanDroid says what needs Dan. Off screen it starts "Hi Dan, DanDroid here…".
  Cars and speakers start switched off. Settings → Voice & assistant has the switch, the devices and **Try it**.

**Not verified:** nothing here has been tried on a phone. The new Android code (`PhoneAudio.kt`) couldn't be compiled
here because the Maven download site was limiting this computer; the release run compiled it on 23 Dec. Claude alone wrote it,
and nobody else has reviewed it.

**Release:** published on 23 Dec 2026 (engine 0.18.8, app 0.19.11; the files match their fingerprints). The first try (23 Dec, 00:15 UTC) stopped safely in the tests. Three repeat-task tests failed only when
started between about 00:00 and 00:35 UTC, because their pretend clock ended just before a 03:00 job. Tests only: they
now start at a fixed time, and a quiet-hours test no longer fails at 23:59.

**Known limit:** a voice call to a busy bot still waits for that bot's own current request.

## Released on 22 Dec 2026: the OpenAI pass (six stages)

Engine 0.18.7 and app 0.19.10 are published (from engine 0.17.86, app 0.19.8). The first try stopped safely in the
tests (two tests' pretend ChatGPT program, fixed in #163).

**What isn't verified**

- Whether it's installed, and how it works on the phone and with Dan's real accounts.
- How good the AI's own suggestions are (goal plans, step-by-step offers, details it chooses to remember).
- Claude alone wrote #152 to #163, and nobody else has reviewed that code.

**Next, in order**

1. [PHONE-CHECKLIST.md](PHONE-CHECKLIST.md) on the phone.
2. Merge and release 0.18.8 with app 0.19.11.
3. Fix what those find before adding anything new.

Small things noted and left alone: Playbook rules and pinned memory have no Undo line; "Always use AI" sits oddly on the
Routines page; first-run text still mentions a Gemini key.

### What each stage did

- **Stage 1, fix-up audit** (merged as #144, engine 0.17.89): a clean baseline before the big
  changes. Fixed the Voice engine dropdown that did nothing, made "Turn all off" hide extra screens at once, fixed
  messages that named the wrong Settings path, removed 14 feature entries that could never be turned on, removed
  unused code, and made deleting a bot also clear its chat-sync marks. Report: [AUDIT-2026-12-21.md](AUDIT-2026-12-21.md).
  Desktop tests: 536, 533 pass, 0 fail, 3 skipped. Not tested on the phone.
- **Stage 2, remove the on-phone AI** (merged as #145, engine 0.17.90, app 0.19.9): every
  on-phone language model is gone. Removed the phone model and its runner (`LocalModel.kt`, llama.cpp), the
  specialists team, the model wizard and benchmarks, phone-model-first, Local AI only, the gateway's "local" mode and
  the "local" provider preset. A one-time start-up move (`engine/src/migrate-local-ai.ts`) switches bots that used the
  phone's AI to ChatGPT with smart model choice, logs each change in What I did and sends one notification. Decision
  Intelligence now uses plain rules first, then ChatGPT (quick). Workflow review choices moved to
  `engine/src/workflow/review-prefs.ts`. Also fixed a chat-sync race: a note that arrived while a reply was finishing
  never reached the AI. On-phone speech and voices stay. Desktop tests: 515, 512 pass, 0 fail, 3 skipped. The app
  (APK) was not built here (no Android SDK). Not tested on the phone.
- **Stage 3, smart model choice** (merged as #146, engine 0.17.91): each request from a bot
  set to Smart gets a slot (Quick, Everyday, Hard or Deep) picked by plain code in well under 5 ms
  (`engine/src/routing/`). Quick is a strict allow-list; everything else starts at Everyday, with floors for
  troubleshooting and research. Voice calls and the assistant pop-up step down a tier, and background work steps down
  near the ChatGPT usage limit. The models come from the ChatGPT program's own list (cached a day), never hard-coded.
  New page Settings → AI brain: four slots, Fill in for me (from the list's own descriptions), recent choices. An answer
  that fails plain-code checks gets one retry a tier up, never after an action. Each reply has "Why this model?".
  Also: a Settings button deletes the old on-phone AI model files (asks first), and the old Smart models box loads
  again (its route was shadowed). Golden set 136/136; private unseen requests about 85%, mostly erring high.
  Desktop tests: 541, 538 pass, 0 fail, 3 skipped. Not tested on the phone.
- **Stage 4, AI-free repeat tasks** (merged as #147, engine 0.17.93): plain code does more, so fewer
  requests need AI. Quick answers now come from one typed list of 13 kinds (`engine/src/quick/registry.ts`). When you ask
  the same bot for the same thing twice in 30 days, DanDroid can save a short script that finds the answer
  (`engine/src/recipes/`), but only if a test run gives the same facts as the AI did. Saved answers only read, match
  strictly, can reach only the websites the first answer used, and never mix web pages with private data. Three failures in a row, or
  asking again within 2 minutes, hands the request back to the AI. New page Settings → Things I've learned (switch off,
  delete, see the code), a note under each such reply, and "AI calls saved" there and on Usage. In a desktop trial with
  a real model and made-up web pages, 8 of 9 suitable requests were learned and 13 follow-up checks gave no wrong
  answer; real pages will be harder. Calendar answers are not reused between requests. Desktop tests: 628, 625 pass, 0 fail, 3 skipped.
  Not tested on the phone.
- **Safety fix** (merged as #148, engine 0.17.94): the ChatGPT program no longer receives DanDroid's own
  access tokens or other `MAUSDROID_*` settings; only the one-run token it needs in a chat. Prowlarr uses the same
  filter (`engine/src/child-env.ts`). Desktop tests: 628, 625 pass, 0 fail, 3 skipped. Not tested on the phone.
- **Stage 5, assistant support** (one PR per part):
  - **Never, even with your OK** (merged as #149, engine 0.17.95): moving money, trading, buying and driving Meta
    accounts are refused in plain code (`engine/src/never.ts`), before any approval, "always allow" or admin right, and
    again where the action would run. Reading and drafting still work. In the background browser it reads the page to see
    what a click would press; no list can know every pay button on every site. Desktop tests: 643 run, 640 pass, 3 skipped. Not tested on the phone.
  - **Three tabs** (merged as #150, engine 0.17.96), asked for by Dan on 22 Dec: Chat opens Main; For you lists what
    needs him, then replies, tasks, heads-ups, today and running jobs (`GET /api/for-you`); Yours holds search and five
    rows, with rarely used settings under Advanced. On for everyone, no switch. Desktop tests: 648 run, 645 pass, 3 skipped.
    Not tested on the phone.
  - **Repeating tasks stay on saved code** (merged as #151, engine 0.17.97): an outage no longer counts against
    the code (same code again after 1, 5 and 15 minutes, no AI), new code is tried out before it is trusted, code that
    breaks is rewritten and never given up on, and a restart or quiet hours no longer turn a run into an AI run. In a
    simulated 60 days, 253 successful runs needed 13 AI answers (`engine/test/repeat.test.mjs`). Rules:
    [TASK-CODE.md](TASK-CODE.md). Desktop tests: 658 run, 655 pass, 3 skipped. Not tested on the phone.
  - **More accurate dictation** (merged as #152, engine 0.17.98, app 0.19.10): "Words I use" in Settings → Voice &
    assistant, the best of the phone's guesses, no ums, spoken corrections ("3 pm, no sorry, 4 pm"), and chat dictation
    goes into the message box to check before sending. Plain code, no AI ([voice/dictation.md](voice/dictation.md)). The
    phone half (Australian English, hints, several guesses) needs a new app, so it waits for Dan's "Release". Its Kotlin was
    type-checked, not built or run. Desktop tests: 665 run, 662 pass, 3 skipped. Not tested on the phone.
  - **Password and secret check** (merged as #153, engine 0.17.99): one plain-code check at every way out to an AI hides
    passwords, one-time codes, PINs, cookies and sign-in keys, and a test fails if any get through. On for everyone, no
    switch, because it enforces a house rule. It can't read pictures or PDFs ([AI-PROVIDERS.md](AI-PROVIDERS.md)). Desktop tests: 675 run, 672 pass, 3 skipped. Not tested on the phone.
  - **Heads-up cards** (merged as #154, engine 0.18.0): on For you, each card says what, why and where from, with one
    button and Dismiss. Plain code picks and orders them (`engine/src/heads-up.ts`), including "Leave by" and weather alerts,
    which didn't show there before. They clear when it's too late, the bill is paid or the routine works again. Read-only, on
    for everyone, and what buzzes the phone hasn't changed. Desktop tests: 683 run, 680 pass, 3 skipped. Not tested on the phone.
  - **Morning Brief sections** (merged as #155, engine 0.18.1): "Waiting on your OK" and "Things I'm working on for
    you" at the top of today's brief (`engine/src/brief-progress.ts`). Off until Dan ticks it in Morning Brief → Settings.
    Read from the records each time the brief is opened, plain code, no AI. The "Morning Brief ready" notification also
    says how many are waiting. Not read aloud: the brief has no read-aloud of its own. Desktop tests: 685 run, 682 pass, 3 skipped.
    Not tested on the phone. The same PR fixes repeating tasks: a too-slow website could be blamed on the saved code.
  - **Ongoing jobs** (merged as #156, engine 0.18.2): the top of the Ongoing jobs screen lists every job and routine
    run going on now, each with its steps, progress, next check time and Stop (`engine/src/ongoing.ts`). New: a bot can say a
    job has to wait and check again later (tool `job_progress`, `engine/src/work-list.ts`). Waiting jobs survive a restart.
    Part of the existing Work list switch, which starts off. Limits: 15 minutes to 14 days between checks, 60 checks a job,
    10 jobs waiting. With "Automation guard rails" on, checks follow the same consent, daily limit, AI budget and quiet hours as routines.
    Desktop tests: 687 run, 684 pass, 3 skipped. Not tested on the phone.
  - **Goals and settings by talking** (merged as #157, engine 0.18.3): Dan says or types what he wants to achieve, or
    what he just did, and the bot keeps his goals up to date in the background (`engine/src/my-goals.ts`, tool
    `my_goals`). A suggested plan sets nothing up until he says yes in a later message (or taps Start). Then one-off
    steps become tasks, steps he repeats become reminders that run saved code (no AI), and repeating steps DanDroid
    does become routines. One Undo per goal. The Goals screen shows his goals first and can add one by hand. Weekly
    progress shows in the Morning Brief on Mondays (or daily, or never). Every optional feature, and the switches for
    the brief, journeys, weather, calls and voice, can now be changed by asking any bot (`self-settings.ts`). Only
    Dan's own message can change settings or goals: a routine or automatic run is refused. Also fixed a call test
    that failed now and then on a busy computer.
  - **Learning from Duet and Dots as well as Muse** (merged as #158, engine 0.18.4): the daily look at what
    Muse does for Dan now covers Claude Duet (its own app) and OpenAI's Dots (in the ChatGPT app; its messages about
    chats, coding and the account are ignored). `engine/src/assistants.ts` says which notification is whose and adds
    those apps to the ones the phone reads once each has sent a notification; one he takes off stays off. Safe kinds
    become read-only routines with Undo, anything that would act becomes a card, and each names who it was learned
    from. Improver looks once at each assistant's notifications for wording, timing and tact. Each can be switched off
    by asking or in Settings → Phone. The app names are from public reporting, not checked on his phone.
  - **"I'll remember: …" with Undo** (merged as #159, engine 0.18.5): whenever a bot saves a detail (a note or a
    fact) its chat shows the line with an Undo (`engine/src/remembered.ts`). Memory has "Remembered lately", saying when,
    by which bot and after what he said. "Forget that…" works by asking, in his own chats only; if several match, the
    bot asks which. An undone detail isn't saved back until he says it again. Notes and facts that look like passwords,
    codes or card numbers are refused. Bots are told to say where a remembered detail came from when a suggestion
    uses it, facts now reach their instructions (at most 1,500 characters), and a Heads-up card naming someone shows
    what was remembered about them. The Memory screen is now always listed under Yours (it was behind `ui.nebula`).
    Playbook rules and the optional pinned memory have no Undo line yet.
  - **Step-by-step offers** (merged as #160, engine 0.18.6): one card with what was found, what was already checked,
    and up to 5 steps, in For you and in the chat (`engine/src/offers.ts`). Each step waits for its own tap and says
    exactly what it will do. The only kinds are: reply to a Reply Desk message (always to its sender), add a calendar
    event, add a to-do, and give the bot a job. Replies can be edited on the card. A step runs once; a changed step, a newer
    message or a restart needs a fresh look. Bots use `step_offer` to make, change, skip or dismiss, never to approve.
    New switch `offers.email` ("Step-by-step offers from email", off): new mail that asks something gets a card, at
    most 5 a day; the AI that prepares it has no tools and DanDroid checks the calendar itself.
  - **Connected apps list** (merged as #161, engine 0.18.7): Settings → Connected apps shows each app and
    account, what it was used for in the last 7 days and by which bot, and Disconnect, which says what will stop and
    asks first (`engine/src/connected-apps.ts`). Uses are counts by the action's name, kept 8 days on the phone, never
    content (`engine/src/app-uses.ts`, recorded in `composio.ts` and `prowlarr.ts`). By chat: `connected_apps`; a
    disconnect only when he asks, with his OK every time. Bots can no longer remove a sign-in through Composio's own
    connection tool without asking. Disconnecting the calendar account events are saved to clears that choice.
    Code run in Composio's cloud workbench is listed as such, because DanDroid can't see which apps it used.
- **Stage 6, wrap-up** (branch `wrap-up`, documents only): the phone checklist, this summary, and out-of-date lines
  fixed in the release and build guides. Final check of engine 0.18.7: 711 tests run, 708 pass, 0 fail, 3 skipped, on
  both Node 22 and Node 18.20.4 (what the phone and the release run use). Both type checks and the engine and screen
  builds pass. Skipped: the website relay (2) and app signing (1), which need tools not installed here.

## Merged since 7 Dec 2026

From GitHub's merged pull requests. Check each PR for what was tested on the phone.

- [#112](https://github.com/DanGeo13/DanDroid/pull/112) (2026-12-07): Decision Stage D: loose ends and things to remember in chats (switch, off by default)
- [#113](https://github.com/DanGeo13/DanDroid/pull/113) (2026-12-07): Fix text size setting (had no effect since the redesign)
- [#114](https://github.com/DanGeo13/DanDroid/pull/114) (2026-12-07): Navigation part 1: feature registry, search, More tab, rules and checks
- [#115](https://github.com/DanGeo13/DanDroid/pull/115) (2026-12-07): Navigation part 2: consistent Back and screens that keep their place
- [#116](https://github.com/DanGeo13/DanDroid/pull/116) (2026-12-07): Navigation part 3: Settings switches in plain groups
- [#117](https://github.com/DanGeo13/DanDroid/pull/117) (2026-12-07): Navigation part 4: clear labels, first run, layouts, polish and final report
- [#118](https://github.com/DanGeo13/DanDroid/pull/118) (2026-12-07): Home: give the bots the screen
- [#119](https://github.com/DanGeo13/DanDroid/pull/119) (2026-12-07): Chat: bigger message box on phones
- [#120](https://github.com/DanGeo13/DanDroid/pull/120) (2026-12-09): Add opt-in local specialist intelligence
- [#121](https://github.com/DanGeo13/DanDroid/pull/121) (2026-12-09): Live activity, chat scrolling fix and Local AI only
- [#122](https://github.com/DanGeo13/DanDroid/pull/122) (2026-12-09): On-phone specialists work as a team, on by default with a visible fallback
- [#123](https://github.com/DanGeo13/DanDroid/pull/123) (2026-12-09): Shared facts keep one timestamp (fixes the release test)
- [#124](https://github.com/DanGeo13/DanDroid/pull/124) (2026-12-11): Specialist team: expert roles, saved task graphs and fix-and-recheck (POCO only)
- [#125](https://github.com/DanGeo13/DanDroid/pull/125) (2026-12-11): Model setup wizard: test every on-phone model in turn
- [#126](https://github.com/DanGeo13/DanDroid/pull/126) (2026-12-11): Model setup wizard: say finished only after the other AIs are back
- [#127](https://github.com/DanGeo13/DanDroid/pull/127) (2026-12-11): Stop the app closing when a specialist model is switched
- [#128](https://github.com/DanGeo13/DanDroid/pull/128) (2026-12-11): Model tests: room for reasoning models, clearer reasons, fairer memory check
- [#129](https://github.com/DanGeo13/DanDroid/pull/129) (2026-12-11): Model tests: give reasoning models time, and say why image reading failed
- [#130](https://github.com/DanGeo13/DanDroid/pull/130) (2026-12-11): Model tests: choose which models to test, and accept a boxed answer
- [#131](https://github.com/DanGeo13/DanDroid/pull/131) (2026-12-11): Skills benchmark: test eight skills, decide team roles, review answers in the app
- [#132](https://github.com/DanGeo13/DanDroid/pull/132) (2026-12-12): Share benchmark results, and set up DanDroid's own goals
- [#133](https://github.com/DanGeo13/DanDroid/pull/133) (2026-12-12): Main chat with history, helpers, settings by chat, What I did
- [#134](https://github.com/DanGeo13/DanDroid/pull/134) (2026-12-12): Phone AI on demand; 'use local models only' works without an AI
- [#135](https://github.com/DanGeo13/DanDroid/pull/135) (2026-12-12): Phone-only mode that fits, one-tool gateway, Tasks screen, call voice fix
- [#136](https://github.com/DanGeo13/DanDroid/pull/136) (2026-12-12): Task code for the jobs in the process logs
- [#137](https://github.com/DanGeo13/DanDroid/pull/137) (2026-12-12): Phone's AI: weather forecasts, internet through tools, no wrong-tool runs or empty answers
- [#138](https://github.com/DanGeo13/DanDroid/pull/138) (2026-12-13): Quick answers by plain code (no AI), and routines become scripts after one good run
- [#139](https://github.com/DanGeo13/DanDroid/pull/139) (2026-12-13): Plain code first for follow-ups, checks and saved-code routines; one model per turn
- [#140](https://github.com/DanGeo13/DanDroid/pull/140) (2026-12-13): More plain code: calendar for any day, everyday questions, alert routine scripts; online AI first
- [#141](https://github.com/DanGeo13/DanDroid/pull/141) (2026-12-14): ChatGPT mode, Claude Code removed, smart thinking effort, TypeScript task code (engine 0.17.87)
- [#142](https://github.com/DanGeo13/DanDroid/pull/142) (2026-12-22): Indexers: your own Torznab list, and Prowlarr managed from DanDroid (engine 0.17.92). Guide: [INDEXERS.md](INDEXERS.md). The real Prowlarr has not been run on a phone; it may not start.

## Open pull requests

- [#26](https://github.com/DanGeo13/DanDroid/pull/26): Delivery plan: stage-by-stage expansion (TomTom, TfNSW, BoM)
- [#28](https://github.com/DanGeo13/DanDroid/pull/28): Prefer Chrome for external websites and finish AMP review details

## Notes from 7 Dec 2026

The plan and cautions as they stood then. Check the list above before starting the next stage.

### Current status

- Released 7 Dec 2026: run 47750187778 (engine 0.17.49: work list, Compare options) and run 47755964581 (engine 0.17.51:
  handoffs, repeating tasks). App 0.19.4.
- Work list (PR #102, merged; engine 0.17.48, rebuilt after the first attempt was never pushed): give a bot a
  task from the Jobs screen, behind the `agent.workList` switch (off by default). Code: `engine/src/work-list.ts`,
  `ui/src/jobs.tsx`, routes `/api/work*`. Each task is its own turn (`nextBatch()` in `agent.ts` never batches
  `task:` tags), can be stopped alone (`stopQueued`, `stopCurrentTurn`), shows "Needs you" while an approval or
  question is open, is saved at once, and is marked Interrupted after a restart (never re-run by itself; Run again
  makes a new task). Messages still queued are kept out of catch-ups (`waitingIds`, marks remember them), and a
  stopped request is labelled in the chat and in the shared history so no AI continues it. Test:
  `engine/test/work-list.test.mjs`. Not tested on the phone.
- Bot-to-bot handoffs (PR #104, merged; engine 0.17.50): with the work list on, bots get `work_assign` and
  `work_status`. The task runs in the other bot's chat with that bot's tools and approval rules, shows on Jobs as
  "from" the first bot, and the result comes back as a note in the first bot's chat (no new turn, so bots can't keep
  each other going). Never to itself, at most two handoffs deep, at most five handed-over tasks open. Code:
  `engine/src/work-list.ts`; test: `engine/test/work-handoff.test.mjs`. Not tested on the phone.
- Repeating tasks (PR #105, merged; engine 0.17.51): the work list form has a "When" choice (now, every
  day, every weekday, every week at a time). Repeating ones are created as ordinary routines (`scheduleTask` in
  `work-list.ts`, `POST /api/work/schedule`), so they use the routine engine's runs, retries and missed-run rules and
  show on Jobs with the other routines. Test: `engine/test/work-schedule.test.mjs`. Not tested on the phone.
- Personal decisions, first piece (PR #103, merged; engine 0.17.49): the `compare_options` tool behind
  Settings → Features → "Compare options" (off by default). It compares 2–10 options against a budget and weighted
  criteria in plain arithmetic: money in whole cents, points 0–100 relative to the options, a weighted average, and
  "what would change the answer". Missing numbers are asked for, never guessed. It never buys or pays. Code:
  `engine/src/compare.ts`; test: `engine/test/compare.test.mjs`. Not tested on the phone.
- Compare options with Payday (PR #106, merged; engine 0.17.52): switch "Compare options: use Payday"
  (`decisions.paydayBudget`, off by default). `compare_options` then offers `budgetFrom: "payday"`, which uses
  `payday.overview().leftCents` as the budget and shows the working (pay − bills − one-offs − savings). Over-budget
  options show how many pays of spare money would cover them. Only those totals reach the AI, never bill names or
  dates; `budgetNote`/`sparePerPayCents` are stripped from AI input. Not tested on the phone.

- The chat-memory follow-up adds an explicit save-and-start-new-chat action. Saved chats remain searchable by
  permitted bots, with dated message references. Search uses existing local text matching. Clear chat still
  clears the current chat. Engine 0.17.47. Phone testing remains outstanding.

- A follow-up branch fixes named-bot chat search when cross-bot access is switched off. Engine 0.17.46.

- PRs #95 (audit and plan), #96 (Decision Engine and app runner), and #97 (shared conversation context) are on main.
- PR #98 contains the original handoff. This branch carries the handoff forward with the Stage C update.
- Stage C is on `decision-stage-c` for Dan to review. It bumps the engine to 0.17.45 and uses the existing
  app runner introduced in Stage B. Its Cloud tests use a stand-in runner. Check the PR for test totals.
- Stage C runs at existing check-ins. Configure a Decision or Context trigger in Routines, choose routine
  failures or waiting approvals as the source, and opt in before a routine can start automatically.
  Advisory suggests, Assisted can start allowed Decision routines, and Proactive adds Context routines with
  a minimum age check. The policy still checks permissions, quiet hours, freshness, cooldowns and limits.
- Approval requests expire with their facts. Decision-triggered runs use the existing routine history and
  avoid automatic retries from the original decision. No phone testing has been done.

### What #96 did (Decision Intelligence Stage B)

- `engine/src/decision/decide.ts` asks Decision-4B (a Qwen3.5-4B chooser model, GGUF Q4_K_M, 2.71 GB) to pick one
  option from a fixed list:
  - The request is one token at temperature 0 with `logprobs`.
  - The softmax over the option letters is the **"model score"**. It is not a calibrated confidence; never call it
    one.
  - If the model can't answer, the caller's plain-code fallback is used, with the reason.
- `decision/tasks.ts` defines 10 fixed decision types.
- `decision/manager.ts` handles the model's lifecycle:
  - It loads on demand and unloads when idle.
  - Urgent decisions go to the front of the queue.
  - Calls always win.
  - Before loading it checks memory, heat and battery.
  - Logs keep only the decision kind and the answer.
- Android:
  - A second llama-server slot, "decision", on ports 8770+.
  - Each server runs with `-np 1`. The prompt cache is bounded: 0 for decision, 1 GB for chat. Optional
    `--no-repack` low-memory mode.
  - Battery and thermal state are reported.
  - A read-only folder picker for `/storage/emulated/0/AIModels`.
- Desktop results (4-core VM, llama.cpp b12800, 60 fictional cases in `engine/test/fixtures/decision-cases.mjs`):
  - A single read got **54/60**, median about 1.7 s. Re-reading close calls scored lower, so a single read is the
    default.
  - Memory was about 3 GB, or about 0.2 GB in low-memory mode.
  - **Nothing has been measured on the phone yet.** `docs/decision/02-stage-b.md` has the phone checklist.
- Benchmark: `node engine/scripts/decision-bench.mjs <baseUrl> [alias] [--raw]`.

### Next work, in order (one PR per stage)

1. **Stage D:** check-in mail sorting (`decisions.checkinMail`, PR #107, merged) and the Reply Desk second opinion
   (`decisions.replyDesk`, PR #108, merged) and Morning Brief preparation labels (`decisions.prep`, PR #109,
   merged) and spending worth a look (`decisions.unusualSpending`, PR #110, merged) and traffic that matters (`decisions.travel`,
   PR #111, merged) and loose ends / things to remember in chats (`decisions.conversations`, branch `decision-d-conversations`,
   engine 0.17.58); see `docs/decision/04-stage-d.md` for the hook list and status. Remaining hooks into email (`reply-desk.ts`), notifications (`phone-notifications.ts`, `notify.ts`),
   calendar, money (`payday*.ts`, `frollo-*.ts`; plain-code arithmetic only), travel (`journeys.ts`),
   conversations, tasks and phone-model-first escalation. Each sits behind its own switch.
2. **Stage E:** feedback without retraining (review, reset and disable controls); a full decision history showing
   trigger, model, context sources, options, chosen key, score, policy checks, approval, result and feedback; and
   diagnostics.
3. **Stage F:** a regression suite and benchmarks. Phone numbers only once Dan runs them.
4. **Natural conversation Stages C–E** (`docs/voice/09-natural-conversation.md` §5):
   - C: an adaptive silence window and a reopenable turn (engine only).
   - D: microphone, interruption and player fixes. These need an APK; each release needs Dan's approval.
   - E: verification, including a blind A/B listening test and phone timings.

### Known gaps and cautions

- Nothing from #96 or #97 has been tested on the phone yet.
- Voice-busy (`anyLiveCall`) during decisions is only unit-tested.
- Decision-4B's training-data terms are unresolved. It's Apache-2.0 on the model card; don't redistribute the
  model in the repo.
- Never auto-download models.
- An older engine must keep working with an older app. New bridge routes return "unknown route" on old apps; show
  "Update the DanDroid app" instead of failing.
