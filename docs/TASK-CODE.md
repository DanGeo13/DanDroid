# Task code: how DanDroid turns repeating jobs into saved code

This guide is for DanDroid itself, and for any AI or person changing how it writes task code. DanDroid follows it on
its own, in the background. Dan doesn't need to do anything.

## Quick answers (no AI, about a second)

Everyday requests are answered by plain code before any AI is asked (`engine/src/quick-answers.ts`, run by `runQuick` in `agent.ts`): the time and date, the weather ("what's the weather tomorrow", "will it rain in Parramatta on Friday"), today's or tomorrow's calendar, your Tasks list, and "add … to my tasks". Each goes through the bot's real tool, so approvals and the log are the same. Anything less clear, or anything that sets something up for later ("tell me if…", "every morning…"), goes to the AI as usual.

Also answered by plain code (engine 0.17.85):

- **Short follow-ups** to the last quick answer that change only the day or the place: "Tomorrow?", "And Saturday?", "What about in Parramatta?", "Will it rain?" after a weather answer, and "And tomorrow?" after today's calendar. A follow-up only counts right after the quick answer (within 30 minutes, with nothing in between). A bare name ("What about Parramatta?") is used only if the place search finds it; otherwise the AI answers.
- **Checks**: "check the weather warnings", "show my upcoming bills", "find duplicate calendar events today" (exact phrases).
- **"Run my <routine>"** for one of the bot's routines that already runs by saved code (its exact name). The script runs and its result is the reply; if the script fails, the AI does that run as before.

Also answered by plain code (engine 0.17.86):

- **Calendar for any day**: "What do I have on for Thursday?", "next Monday", "the 15th", "15 December", "this week", "next week", "the weekend", and follow-ups like "And Friday?".
- **Your day**: "What's my day look like?" / "brief me": today's calendar, weather and tasks together.
- **Waiting on you**: "Who's waiting on me?" / "what needs a reply?" (the Reply Desk).
- **Missed calls**: "Any missed calls?" (the phone's notifications, last 24 hours).
- **Routines**: "Show my routines" (each one says whether it runs by saved code or AI).
- **What DanDroid did**: "What have you done today?"
- **Journeys**: "When do I need to leave?" / "what are my journeys today?" (no traffic checks used).

Codes, keys and passwords are hidden in these answers, so they never reach the chat history an AI reads later.

None of these choose, check or start an AI model first. "Local AI only" never blocks them: it only stops online AI from thinking, never the internet (weather, web search, web pages).

## Why

Doing the same job again and again with an AI costs tokens and time, and the answer can change from run to run. Once
a repeating job has worked, DanDroid saves it as a short piece of code. Later runs use that code with no AI call.
The result is faster, cheaper and the same every time.

## When it happens (automatic)

| What | When |
|---|---|
| Write code for a routine | After the AI has done the routine well **once** (`afterAiRun` in `engine/src/routine-scripts.ts`). |
| Try it before trusting it | New code runs once in the sandbox with its notifications, saved state and task suggestions thrown away. A draft that fails gets one repair, and a draft that still fails is never saved. |
| Catch up | A few minutes after each start-up, any routine the AI has already done well and that still has no code gets its chance (`catchUpScripts`). |
| A website or service is down | Not the code's fault: no AI and no rewrite. The same code runs again after 1, 5 and 15 minutes. If it still can't, that run is reported as failed and the next one uses the code as usual. Nothing is notified or saved by a try that fails (`tryAgainLater` in `engine/src/scheduler.ts`). |
| The job is to watch for an outage | Code that handles the outage itself ("The site is down") is believed once every retry agrees. |
| An address is gone for good | After 3 lost runs over at least 2 days, it is treated as broken code. |
| Fix broken code | When the code itself fails, the AI does that run instead, and its next good run rewrites the code. |
| Pause code that keeps failing | After 3 real failures in a row the AI does the routine while DanDroid tries to fix the code: after 1, 3, 7 and 14 days, then once a month. It never gives up for good. The routine shows the next try, and a "Try writing the code again" button. |
| The AI is offline or at its limit | Doesn't use up a try: DanDroid writes the code later. |
| Quiet hours, a restart | The held or interrupted run comes back as saved code, not as an AI run. |
| The job is edited or deleted | A new title or time keeps the code. New instructions, conditions or alert mean its old code, saved state, waiting retries and half-written drafts are dropped. |
| Routines that react to alerts | Also get code (engine 0.17.86). The code reads the alert with `alert()`. |
| A job with a condition | Gets code when plain code can check the condition ("a bill is due in the next 7 days", "rain chance is below 20%"). |
| The AI says plain code can't do it | It stays on AI, with the reason shown. It's asked once more when saved code learns to do more (`HELPER_SET`). |
| Never | Built-in routines, conditions only a reader can judge ("looks urgent"), jobs that make or weigh up words (draft, reply, translate, recommend, "summarise my emails") and routines you set to "Always use AI" (`task-code/judgement.ts`). A summary or review of facts (calendar, bills, to-dos, weather) isn't one of these. |

How DanDroid tells an outage from broken code: only the error from its own helper counts (no connection, a time-out, or
HTTP 408, 425, 429 or 5xx), never text a script made (`engine/src/task-code/failure.ts`). When unsure, it's broken.

Repeated chat requests ("saved answers", `engine/src/recipes/`) follow the same idea: during an outage the code is tried
once more after 2 seconds, then the AI answers that one time, and no failure is counted.

`engine/test/repeat.test.mjs` proves this over a simulated 60 days: five jobs, four outages, a page that changes and an AI
that is down for two days.

## TypeScript (engine 0.17.87)

Task code is written in **TypeScript**. DanDroid saves exactly what the AI wrote, and just before each run it removes
the types (`engine/src/task-code/typescript.ts`, using the small pure-JavaScript converter sucrase that is built into
the engine). The plain JavaScript that is left runs in the same locked-down sandbox as before. Scripts saved as
JavaScript by earlier versions still run unchanged (JavaScript is valid TypeScript). If the TypeScript can't be read,
the script is not saved; if a saved one can't be read at run time, the AI does that run and the code is rewritten.
The helpers' types are in `engine/src/task-code/helpers.ts` (`Helpers`).

Every saved script, skipped routine and failure is written to the **What I did** log (`engine/src/process-log.ts`),
so nothing happens silently.

## The rules (DanDroid follows these word for word)

These are the same lines as `TASK_CODE_RULES` in `engine/src/routine-scripts.ts`. A test checks that they match.

- Write ONE async arrow function in TypeScript that takes the helpers it uses as its argument, e.g. async ({ fetchText, notify }: Helpers): Promise<string> => { ... } (no imports, no require; types are removed before it runs).
- Use only the helpers listed: there is no require, process, fs, fetch, setTimeout or eval.
- Read, then check the data looks right; if it doesn't, throw new Error with a plain reason (the run then falls back to the AI and the script gets fixed).
- Decide with plain code (numbers, dates, text matching), never by guessing; if the job needs judgement about new text, reply NOT SCRIPTABLE instead.
- Listing, counting, adding up or comparing facts (events, bills, tasks, forecasts, who sent what) is plain code, even when the job calls it a summary or a review.
- Never send messages or emails, post, pay, delete or change anything: read, notify, suggestTask and saveState only.
- Notify only when something is worth telling the person, and use saveState so the next run knows what already happened (no repeats).
- Never put keys, passwords, codes or tokens in the code or the saved state.
- End by returning one or two plain sentences saying what you did or found.
- Follow the shape of the worked examples: same order (read, check, decide, notify, save, return) and the same kind of error messages.

## The helpers (the only things code can use)

Typed in `engine/src/task-code/helpers.ts` and implemented in `makeHelpers` (`engine/src/routine-scripts.ts`). Every
helper returns a Promise, so always `await` it.

| Helper | What it does |
|---|---|
| `fetchText(url)` / `fetchJson(url)` | GET a page (at most 10 a run). Throws on a network error or a non-2xx answer. |
| `calendarList()` / `calendarBusy(fromISO, toISO)` | Read the connected Google Calendars. |
| `readFile(fileId)` / `describeFile(fileId)` | Read a file DanDroid already holds. |
| `now()`, `localParts(iso?)`, `fmtLong(iso?)` | Dates and times in the phone's time zone. |
| `notify(title, body)` | Tell Dan (at most 3 a run). |
| `loadState()` / `saveState(value)` | The routine's own small memory between runs (JSON, under 4,000 characters). |
| `messages({ needsReply?, sinceHours? })` | Recent messages and emails already on the Reply Desk (sender, service, text, time, whether a reply is needed). |
| `phoneNotifications(sinceHours, app?)` | The phone's notifications from the last 1 to 72 hours (missed calls, app alerts). |
| `emailSearch(query, max?)` | A read-only Gmail search using Gmail's own search words (at most 5 a run, 20 results each). Nothing is marked read or moved. |
| `calendarEvents(fromISO, toISO, calendarName?)` | Events in a window of up to 31 days, from every calendar or the ones whose name contains `calendarName`. |
| `suggestTask(title, why)` | Put a suggestion in Tasks → Suggested; Dan accepts or dismisses it (at most 3 a run). |
| `tasks()` | Dan's to-do list: title, due date, important or not, and its group. |
| `bills(days?)` | Unpaid bills in Payday due up to that many days ahead (14 if not said), overdue ones included, in whole cents, plus the next payday. |
| `forecast(day?, place?)` | One day's forecast in numbers, at home or a named place (at most 7 a run). Uses the same weather service as chat. |
| `weatherWarnings()` | The Bureau's warnings that affect Dan's plans, from DanDroid's own last check. |
| `alert()` | For routines that run when an alert arrives: the alert's text (type, from, priority, title, body), or `null`. |

**Bills and to-dos never mix with web pages.** Code that reads `tasks()` or `bills()` can't use `fetchText` or `fetchJson`,
so neither can end up in a web address. Such a draft isn't saved, and the helpers refuse it at run time too.

**Codes and keys never reach code.** Any text that looks like a one-time code, PIN, key or password arrives as
`[hidden: looks like a code, key or password]` (`looksLikeCode` and `looksSecret` in `engine/src/audit.ts`). Phone
notifications that carry a one-time code are never stored at all.

Code runs in a locked-down sandbox (`runSandboxed`): no `require`, `process`, file system or network of its own, no
`eval`, and a 20-second limit. Code that looks like it contains a key or password is refused before it's saved.

## The worked examples (copy their shape)

`engine/src/task-code/examples.ts` holds tested examples, written in TypeScript and type-checked against the helpers.
When DanDroid writes code, it's given the one or two examples closest to the routine (`pickExamples`).

| Example | Shows how to |
|---|---|
| Watch a web page for a change | Find a value with a pattern, throw if the page changed shape, compare with saved state, notify only on a change. |
| Alert when a number crosses a limit | Read JSON, check the field exists, notify at most once a day. |
| Check the calendar for a busy time | Skip weekends, build a time window, read the calendar, say what clashes. |
| Remind only on certain days | Work out the day and week with plain date maths. |
| Summarise numbers from a saved file | Parse a CSV, find the column, total it, say how many rows were left out. |
| Warn before a due date in an email | Search email, read the common date formats, warn 3 days before and on the day, once each. |
| Watch for an answer from someone | Search for an answer or a bounce after a date; tell once; stop after an end date. |
| Nudge about messages waiting too long | Chosen people only, after N hours, one nudge per message, and a suggested task. |
| Flag security notices once | Search for breach and sign-in notices, one alert each, and a "check it" task. |
| Report a failed automation once | Search for failure emails; a failed release says "don't approve it yet". |
| Follow up a missed call | Find missed calls in notifications, check whether the caller also messaged, suggest calling back. |
| Check the timetable against the calendar | Compare a view-only calendar with the rest; list what's missing; change nothing. |
| Sum up a day: calendar, to-dos, bills and weather | Put facts from several places in one note, with no advice. |
| List the bills coming up and the total | Add up whole cents, and mention each bill once. |

## Jobs from the Muse and Claude process logs

The repeating jobs in Dan's process logs, and where each one now lives. Code covers the jobs that plain checks can do;
jobs that need judgement or approval stay with the AI on purpose.

| Job in the logs | Done by |
|---|---|
| Weekday school timetable → calendar (add only what's missing, never edit the timetable) | `compass-sync.ts` (built in), and the "Check the timetable against the calendar" example to flag differences |
| Due dates in emails (invoices, "last day to object") | "Warn before a due date in an email" |
| Waiting for a reply or a bounce until a date | "Watch for an answer from someone" |
| Messages from chosen people left unanswered | "Nudge about messages waiting too long", plus the Reply Desk |
| Security notices and key rotation | "Flag security notices once" |
| Failed scheduled scripts or app releases | "Report a failed automation once" |
| Missed calls | "Follow up a missed call" |
| Morning brief and check-ins | Built in (Morning Brief, routines) |
| Email triage into next / later / done | Reply Desk and Tasks (sorting needs judgement, so the AI does it) |
| Drafting replies, letters and documents; shopping searches; payments | Stay with the AI, and anything sent, paid or deleted needs Dan's approval |

To use one, ask DanDroid for a routine in plain words (for example "every morning, warn me about due dates in my
email"). After its first good AI run it writes code shaped like the closest example. The names and addresses in the
examples are made up; DanDroid fills in the real ones from the routine's instructions.

Every example is run in the real sandbox by `engine/test/task-code.test.mjs` with fake helpers.

## Errors: how fixes happen quickly

1. **Throw, don't hide.** If data is missing or looks wrong, the code throws with a plain reason ("couldn't find
   the price on the page"). It never returns a made-up answer.
2. **The AI covers that run.** A thrown error, a timeout or an empty result makes that same run fall back to the AI
   once, so Dan still gets the job done.
3. **The code is rewritten.** The reason is kept (`needsRewrite`), and the next good AI run writes fixed code using
   these rules and examples.
4. **Three strikes.** After 3 code failures in a row the code is paused, the AI does the routine, and DanDroid tries to
   write working code again after 1, 3, 7 and 14 days, then once a month.
5. **Failing routines are flagged once.** When any routine fails 3 times in a row (code or AI), Dan gets ONE "keeps
   failing" notification with the reason. After that the failures are only logged, until a success ends the run of
   failures (`failStreak` in `routines.ts`, `KEEPS_FAILING` in `scheduler.ts`).

## Adding a helper or an example

- **New helper:** add it to `Helpers` (`task-code/helpers.ts`), `makeHelpers`, `HELPER_DOCS` and the table above. It
  must not send, pay, delete or change anything outside DanDroid. Add a test.
- **New example:** add it to `EXAMPLES` with a `fits` pattern. Follow the shape: read, check (throw), decide, notify,
  save, return. Add it to the table above. The test runs every example automatically.

## Recipes

Settings → Things I've learned shows saved answers and lets you turn them on or off or delete them. Usage counts one AI call saved for each successful quick answer, saved answer, routine run by script or reused reply, counting a routine requested in chat only once. Separate daily totals keep 60 local days without storing text and exclude failures and practice runs.

After you ask the same bot twice in 30 days, DanDroid can test a shortcut in the background. It saves it only if the facts check out. Requests that need judgement or actions stay with AI. Disable a recipe to stop using and learning it. Deleting it stops learning for 90 days.

- Recipes only read data. Never take actions.
- Use slots() for anything that changes.
- Calculate money in whole cents with plain arithmetic. Never use floating point amounts.
- Never include codes, keys, passwords or tokens.
- Write an answer that works aloud and on screen.
- Throw an error if data is missing.
