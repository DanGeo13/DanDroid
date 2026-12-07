# Decision Intelligence — Stage D: hooks

Stage D connects the Decision model to the places where a small, fixed choice helps. Each hook has its own switch
(off by default), works only when Decision Intelligence isn't Disabled and a Decision model is chosen, and behaves
exactly as before when the model can't answer, is unsure or is too slow. Options always come from
`engine/src/decision/tasks.ts`; untrusted text only ever goes into `state`.

| Hook | Switch | Status |
|---|---|---|
| Check-in mail: interrupt now / later / keep quietly | `decisions.checkinMail` | Merged (#107) |
| Reply Desk: second opinion on needs-reply | `decisions.replyDesk` | Merged (#108) |
| Morning Brief: which events need preparation? | `decisions.prep` | Merged (#109) |
| Money: new spending worth a look (plain code keeps all arithmetic) | `decisions.unusualSpending` | Merged (#110) |
| Travel: does a smaller incident matter for this trip? | `decisions.travel` | Merged (#111) |
| Conversations: loose end / worth remembering (suggestion only) | `decisions.conversations` | This PR |
| Phone model first: escalate or not | — | Planned |

## Check-in mail (`engine/src/proactive/heartbeat.ts`)

- Asks the `notification` question for each new unread email in a check-in (at most 10), with only the sender and
  subject line as `state`. The Decision model runs on the phone.
- **Advisory:** every email is still listed; urgent ones get "⚡ … (looks urgent)", quiet ones "(looks like it can
  wait)". The alert itself is unchanged.
- **Assisted / Proactive:** "interrupt now" emails go first under "Needs attention now" and make the summary normal
  priority; "keep quietly" ones are left out and counted at the end. If every new item is quiet, no summary is sent.
- The check-in waits at most 30 seconds for answers; anything without an answer (no model, unsure, error, late) is
  shown exactly as before.
- Tests: `engine/test/decision-checkin-mail.test.mjs` (stand-in model; the real model's accuracy is Stage F).

## Reply Desk second opinion (`engine/src/reply-desk.ts`)

- Only for the word rules' **soft** judgements: "no clear question or request", "asks a question", "asks something
  of you", "mentions you". Firm ones (automated sender, mailing list, group chat not addressed to you, urgent or
  serious concern, acknowledgement, not a message) are never sent to the model or changed.
- Asks the `needs-reply` question with the service, sender, subject and up to 600 characters of the message as
  `state` (on the phone).
- **Advisory:** the card shows "Decision model: probably needs a reply / probably no reply needed"; nothing else
  changes. **Assisted / Proactive:** "yes" moves a soft "nothing clear" card to needs-a-reply (and reminds); "no"
  moves a soft question to "other" (no reminder). Their reminder waits for the answer, at most 30 seconds.
- No answer, unsure, error, too slow, or a newer message in the meantime: the card stays as the word rules left it.
- Tests: `engine/test/decision-reply-desk.test.mjs`.

## Morning Brief preparation (`engine/src/brief.ts`)

- `markPrep()` asks the `prep` question for up to 8 of today's events, with only the title, time and calendar name as
  `state` (on the phone). "Yes" adds `prep: true` to the event: the Briefing screen shows "📝 may need preparation"
  and the bot writing the brief is asked to mention them. A label only, so it's the same in every mode except
  Disabled; nothing is created or changed.
- No answer, unsure, error or more than 30 seconds: no label.
- Tests: `engine/test/decision-prep.test.mjs`.

## Spending worth a look (`engine/src/frollo-import.ts`)

- Runs after a transaction import that adds new rows (Frollo CSV, by hand or from email). Only purchases from the
  last 14 days; never income, transfers or excluded rows.
- **Plain code** works out, per purchase: times bought at that place before, the usual (median) amount there, how
  many times the usual this is, and a likely **duplicate** (same amount, same place, same account, within 3 days).
  Duplicates are flagged by plain code alone and never sent to the model.
- **The Decision model** answers the fixed `unusual-transaction` question from those facts (place, category, amount,
  date, weekday, history; never account numbers), at most 15 per import, within 60 seconds.
- Anything flagged goes into one low-priority notification ("N transactions worth a look") that says nothing has
  been changed or reported, and into `GET /api/payday/transactions/checks`. A label only, so every mode except
  Disabled behaves the same.
- No answer, unsure, error or too slow: not flagged.
- Tests: `engine/test/decision-unusual.test.mjs`.

## Traffic that matters (`engine/src/journeys.ts`)

- After a leave alert, Journeys sends at most one extra alert per trip. Plain code still decides first: a new
  incident adding **10+ minutes** always gets it, exactly as before, without asking the model.
- With the switch on, `incidentWorthAlert()` asks the fixed `travel-alert` question about smaller or unknown-delay
  incidents (at most 3), with the incident kind, road, short description, delay and the trip's drive time, minutes
  until start and lateness as `state`. "Alert" sends the extra alert as "Heads-up: … on your way to …", saying the
  Decision model thought it mattered: quiet in Advisory, normal priority in Assisted/Proactive.
- No answer, unsure, error or more than 20 seconds: no alert, as before.
- Tests: `engine/test/decision-travel.test.mjs`; the existing `journey-incidents` and `journeys` tests still pass.

## Loose ends and things to remember (`engine/src/conversation-notes.ts`)

- After you send a chat message, plain code decides first whether the Decision model may look at it at all: only
  your own typed messages (not routines, bots or attachments), 12–400 characters, never already saved, and never
  anything that looks private: passwords, PINs, one-time or verification codes, card, account or BSB numbers, long
  digit runs, keys, tokens or links. Those messages are skipped entirely and never passed to any model.
- With the switch on, the fixed `commitment` question is asked first ("yes" = a loose end), then `memory` ("keep" =
  worth remembering). Only the message text is passed.
- The answer is a **suggestion under your message** in every mode: "Save as a loose end" / "Save to memory" or
  "Not now". Nothing is saved unless you tap Save. Saving adds it to your shared "about me" memory, as an
  `open-loop` (loose end, shown first in memory) or a `note`; saving the same thing twice doesn't duplicate it.
- No answer, unsure, error or more than 30 seconds: no suggestion, as before.
- Tests: `engine/test/decision-conversations.test.mjs`.
