# Task code: how DanDroid turns repeating jobs into saved code

This guide is for DanDroid itself, and for any AI or person changing how it writes task code. DanDroid follows it on
its own, in the background. Dan doesn't need to do anything.

## Why

Doing the same job again and again with an AI costs tokens and time, and the answer can change from run to run. Once
a repeating job has worked, DanDroid saves it as a short piece of code. Later runs use that code with no AI call.
The result is faster, cheaper and the same every time.

## When it happens (automatic)

| What | When |
|---|---|
| Write code for a routine | After the AI has done the routine well **twice** (`afterAiRun` in `engine/src/routine-scripts.ts`). |
| Catch up after an update | Once, a few minutes after start-up: every routine the AI has *already* done well twice gets its code, one at a time (`catchUpScripts`). |
| Fix broken code | When the code fails, the AI does that run instead. Its next good run rewrites the code (`rewrite`). |
| Give up on code | After 3 code failures in a row, the routine goes back to the AI for good (`scriptFailed`). |
| Never | Built-in routines, alert routines, routines with a judgement condition, and jobs about new text (summarise, draft, reply, review…) stay on AI (`neverScripted`). |

Every saved script, skipped routine and failure is written to the **What I did** log (`engine/src/process-log.ts`),
so nothing happens silently.

## The rules (DanDroid follows these word for word)

These are the same lines as `TASK_CODE_RULES` in `engine/src/routine-scripts.ts`. A test checks that they match.

- Write ONE async arrow function that takes the helpers it uses as its argument, e.g. async ({ fetchText, notify }) => { ... }, in plain JavaScript (no imports, no require, no types).
- Use only the helpers listed: there is no require, process, fs, fetch, setTimeout or eval.
- Read, then check the data looks right; if it doesn't, throw new Error with a plain reason (the run then falls back to the AI and the script gets fixed).
- Decide with plain code (numbers, dates, text matching), never by guessing; if the job needs judgement about new text, reply NOT SCRIPTABLE instead.
- Never send messages or emails, post, pay, delete or change anything: read, notify and saveState only.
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

Every example is run in the real sandbox by `engine/test/task-code.test.mjs` with fake helpers.

## Errors: how fixes happen quickly

1. **Throw, don't hide.** If data is missing or looks wrong, the code throws with a plain reason ("couldn't find
   the price on the page"). It never returns a made-up answer.
2. **The AI covers that run.** A thrown error, a timeout or an empty result makes that same run fall back to the AI
   once, so Dan still gets the job done.
3. **The code is rewritten.** The reason is kept (`needsRewrite`), and the next good AI run writes fixed code using
   these rules and examples.
4. **Three strikes.** After 3 code failures in a row, the routine stays on AI and the routine history says why.
5. **Failing routines are flagged once.** When any routine fails 3 times in a row (code or AI), Dan gets ONE "keeps
   failing" notification with the reason. After that the failures are only logged, until a success ends the run of
   failures (`failStreak` in `routines.ts`, `KEEPS_FAILING` in `scheduler.ts`).

## Adding a helper or an example

- **New helper:** add it to `Helpers` (`task-code/helpers.ts`), `makeHelpers`, `HELPER_DOCS` and the table above. It
  must not send, pay, delete or change anything outside DanDroid. Add a test.
- **New example:** add it to `EXAMPLES` with a `fits` pattern. Follow the shape: read, check (throw), decide, notify,
  save, return. Add it to the table above. The test runs every example automatically.
