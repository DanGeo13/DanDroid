# Automation guard rails (`features.proactive.codo`)

**What it does:** puts one set of rules in front of everything DanDroid starts by itself. That covers scheduled and alert routines, workflows started by email, calendar, schedule, webhook or file, and check-ins. Before each automatic action it checks, in this order:

1. **Consent for that kind of action:** "Just do it", "Ask me first" or "Never".
   - Safe kinds (notify, save, draft, start a routine) can be automatic.
   - Risky kinds (send, add to calendar, sign in, rerun) always ask.
   - Buying is "Never". It can't be set to automatic, in code or over the API.
2. **Daily limit:** default 20 actions a day, counting things done automatically or put in front of you. Over the limit, the action is stopped and the reason is logged.
3. **Daily AI budget:** default 200,000 tokens a day for automatic runs that use AI. It's read from the usage ledger (`source: "automation"`). Your own chats don't count.
4. **Quiet hours** (Settings → Routines & alerts): the action waits until they end.
   - A workflow run is held at that step and carries on afterwards (checked every minute).
   - A routine start gets a `retryAt` at the end of quiet hours.
5. Otherwise it runs, or asks if consent is "Ask me first" or the step needs approval anyway.

Every verdict goes in the **decision log**: when, what started it, why, what it proposed, the outcome and reason, and your answer (approved, rejected or edited).

**Things you start yourself** ("Run now", or a goal you typed) aren't checked. The guard rails are for automatic starts.

**Edit before approving:** workflow approvals now have **Edit**. You can change the email's to/subject/body (it edits the draft first), or the calendar event's title/start/location, then approve. Only those fields can change, and the log records "edited".

**Screen:** Goals → Automations shows:
- what's waiting for you
- the guard-rail switch, limits and consent per kind
- check-ins
- every routine and workflow, with its next run and last result, and Pause/Resume
- suggested automations (end-of-day review, weekly summary), added only when you tap Add
- the decision log
- a MEMORY.md download

**API:**
- `GET /api/automations`
- `PUT /api/automations/policy` with `{dailyActionLimit, dailyTokenBudget, heartbeatMinutes, consent:{kind:"auto"|"ask"|"never"}}`
- `POST /api/automations/templates/:id`
- `POST /api/goals/approvals/:id` with `{approve:true, edits:{…}}`

**Limits:**
- Edit only works on workflow approvals. Routine tool approvals stay Approve/Deny.
- A routine waiting on "Ask me first" (a card) doesn't survive a restart. The next scheduled time asks again.
- The AI budget only counts API-key runs. Subscription runs don't report tokens.

**Code:**
- `engine/src/proactive/policy.ts` and `decisions.ts`
- checks in `scheduler.ts` (`execute`) and `workflow/runner.ts` (`runSteps`)
- edits in `workflow/approvalQueue.ts`

**Plan name:** "CoDo" (a hosted proactive-agent service). DanDroid doesn't use it. This is the same idea built natively on DanDroid's routines, workflows, approvals and quiet hours, so there's no second scheduler.

**Rollback:** turn the switch off. Routines and workflows then behave exactly as before. Policy and decision-log files can stay or be deleted (`proactive-policy.json`, `proactive-decisions.json`).
