# DanDroid expansion: delivery plan

How the features in [EXPANSION-PLAN.md](EXPANSION-PLAN.md) and the concept screens get built, in what order, and what Dan needs to do at each step. EXPANSION-PLAN.md stays the source for *what* each feature must do; this file is *how and when*.

## Decisions (confirmed by Dan)

- **Driving uses TomTom, not Google.** TomTom's free tier needs no credit card. DanDroid uses the TomTom Routing API (live-traffic travel times, `departAt`/`arriveAt`, and a second call with `avoid=tollRoads` for the no-toll comparison) and TomTom Search for turning venues into coordinates. A button still opens the route in Google Maps for turn-by-turn directions. This replaces the Google Routes API in EXPANSION-PLAN.md.
- **Sydney public transport uses Transport for NSW Open Data** (free key): Trip Planner, departures and service alerts.
- **Weather uses the Bureau of Meteorology NSW warnings feed** (no key; personal, non-commercial use with attribution).
- **Bottom bar: Home · Today · Journeys · Talk · Saved** (Talk stays; Tracker via Today; Alerts via the bell).
- **Delivery is stage by stage.** Each stage is its own pull request to `main` with tests and phone-size screenshots (light and dark). Dan merges it, it's released, Dan tries it on the phone, then the next stage starts.

## Rules for every stage

- Pull requests always target `main` (not another feature branch).
- Keys are never in the repo, prompts, logs or tests. On the phone they're entered once in DanDroid (Settings → Connected services) and kept in its encrypted secret store. Tests use fake providers.
- Each provider has its own on/off switch and a monthly request cap. If a provider is off, unreachable or out of quota, screens say so ("live traffic unavailable", "warning check stale") and the rest keeps working offline.
- New alerts go through the existing Notifications rules (Needs you / Updates / Background, quiet hours). New categories start silent; sound only for time-critical "leave now" alerts once Dan turns it on.
- Anything that sends, books, pays or changes a calendar uses the existing approval cards. Meta stays draft-only.
- New screens follow Impeccable (DESIGN.md's airport-sign world); the finish reviewer checks each stage before it ships.
- Full engine test suite, type checks, Android build where Android changes, and a check on a real phone before sound or background checks are enabled.

## Already delivered (0.17.x)

Payday tracker, bills and maintenance, savings, bill reminders, My AMP payment handoff (approval, then open My AMP; never marks paid by itself), Today (first version), Arrange a time with calendar checks, verified Google Calendar sync for approved appointments, Reply Desk drafts and reminders, Morning Brief commitments.

## Stage 2: Places and weather (delivered in engine 0.17.7)

- **Places:** saved places with aliases (Home, School, …) and buffers; expected locations for today and tomorrow from accepted calendar events and their venues, with a confidence level; "Venue to confirm" when an event's location is ambiguous; one-time "Check location once" through the existing permission flow (no background tracking).
- **Weather:** BoM NSW warnings matched to the places *and* times in your plans; a Weather screen (warning, related plans, checked time, expiry, link to the official warning); stale or failed checks shown as unknown; one alert per warning per plan.
- **Wiring:** Today and Morning Brief show relevant warnings; Notifications "Travel & weather" group.
- **Dan:** nothing to set up (no key).
- **Done when:** moved/cancelled events update places, missing venues ask, false matches avoided, withdrawn warnings disappear, location denied handled.

## Stage 3: Journeys (driving and Sydney transport)

- **Driving (TomTom):** for a planned trip with a known destination: leave-by time from live traffic plus parking/arrival buffer; toll and no-toll times side by side; Driving journey screen; open in Google Maps; short check windows before departure only (no all-day polling); a firm "leave now" warning that states the consequence ("you'd arrive about 12 minutes late"); "Draft a late message" through Reply Desk drafts and approval; alerts stop after you leave, acknowledge, cancel or reschedule.
- **Public transport (TfNSW):** suggested journey, live departures, delays/cancellations and a usable alternative; scheduled times labelled when live data is missing; open in Trip Planner.
- **Settings:** Connected services: TomTom key and TfNSW key, each with a switch, a monthly cap and a "test key" button.
- **Dan:** create the two free keys (steps below) and enter them in DanDroid when this stage ships.
- **Done when:** toll/no-toll times and arrival shown, missing live data labelled, delays and alternatives shown, alerts capped and stopped correctly, quotas respected.

## Stage 4: Commitments, voice recaps and the full Today

- **Commitments:** a Commitments screen (Needs review / Confirmed / Done) fed by explicit promises and dates from chats, Reply Desk, calendar and tasks, each with its evidence; accept, snooze, dismiss or correct; accepted dated items offer the one-approval DanDroid + Google Calendar change.
- **Voice recap:** "Capture what I need to do" → speak → review suggestions (task, calendar change), with clarification when a meeting or date is ambiguous. On-device transcription by default.
- **Escalation:** one bump per item at a clear action window, capped, quiet hours respected.
- **Today, full version:** next action band (leave-by, bill needing OK), Today and This week lists, Plan & capture, Coming up.
- **Navigation (decided by Dan):** the bottom bar becomes **Home · Today · Journeys · Talk · Saved**. Talk (the one-tap hands-free call) stays; Tracker is reached from Today and Alerts from the bell in the header. Built with Impeccable and recorded in DESIGN.md.

## Stage 5: Live meeting notes

- First, verify on Dan's phone that on-device transcription works for long sessions.
- Then: explicit Start recording (after confirming participants agreed), recording indicator and Stop always visible, audio only in memory (never saved or uploaded), live notes in 30-second batches with edit protection, no speaker names, private Google Docs save after stopping (offline queue, same doc on retry), optional agenda and sharing with exact recipients approved.
- Considerations below the notes: schedule, school schedule and permitted Google Drive files, plus generalised web results, each with an Open evidence link; Accept / Reject / Star; starred ideas saved privately for later reminders.
- **Dan:** confirm work-account access and any school permission before school sources are switched on.

## Later and optional

AMP read-only reconciliation (needs a consented Consumer Data Right provider), fitness, and one-time spreadsheet import, as in EXPANSION-PLAN.md.

## Getting the free keys

**TomTom (driving):**
1. Go to developer.tomtom.com and choose **Register** (free; no credit card).
2. Confirm your email and sign in to the **Developer Portal**.
3. Open **Keys** (on the dashboard). A key named "My first API key" is created for you; or choose **Create key**, name it "DanDroid", and tick at least **Routing API** and **Search API**.
4. Check the current free allowance on TomTom's pricing page; DanDroid keeps a monthly cap below it.
5. Keep the key private. Don't paste it in chat or GitHub; enter it in DanDroid (Settings → Connected services) when Stage 3 ships. For testing, Claude asks for it through a secure form.

**Transport for NSW (public transport):**
1. Go to opendata.transport.nsw.gov.au and choose **Sign up** (free).
2. Confirm your email and sign in.
3. Open **My account → Applications → Add application**, name it "DanDroid", and add the **Trip Planner APIs** (and the public transport **realtime alerts** API if listed).
4. Copy the **API key** shown for the application, and keep it private as above.
