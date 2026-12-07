# Decision Intelligence — Stage D: hooks

Stage D connects the Decision model to the places where a small, fixed choice helps. Each hook has its own switch
(off by default), works only when Decision Intelligence isn't Disabled and a Decision model is chosen, and behaves
exactly as before when the model can't answer, is unsure or is too slow. Options always come from
`engine/src/decision/tasks.ts`; untrusted text only ever goes into `state`.

| Hook | Switch | Status |
|---|---|---|
| Check-in mail: interrupt now / later / keep quietly | `decisions.checkinMail` | This PR |
| Email kind and needs-reply (Reply Desk) | — | Next |
| Calendar: does this event need preparation? | — | Planned |
| Money: is this transaction unusual? (plain code keeps all arithmetic) | — | Planned |
| Travel: does this disruption matter for this trip? | — | Planned |
| Conversations: commitment / worth remembering | — | Planned |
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
