# Decision Intelligence: Stage A audit and plan

> Since engine 0.17.90 Decision Intelligence no longer uses an on-phone model: plain rules decide first, then ChatGPT (quick). This file is kept as history.

Status: **Stage A (audit and plan) only. No code has changed.** Written 4 Dec 2026.

Nothing here has been run on the phone or on a desktop yet. Every number below comes from the model's published card unless it says "measured".

## 1. What Decision-4B really is (checked)

Sources read: the Hugging Face cards for `evalengine/decision-4b` (adapter) and `evalengine/decision-4b-gguf`, their NOTICE, licences, SOURCE_REVIEW and `evaluation/benchmark.csv`; the AnyJev repo (README, `docs/levels.md`); and DanDroid's pinned llama.cpp (`scripts/build-llama.sh`, tag b12800).

| Question | Answer |
|---|---|
| What is it? | Qwen3.5-4B with a small LoRA merged in (rank 8, trained on 74,308 examples). It's a **chooser, not a chatbot**: you give it a situation, a question and a list of options, and it picks one option. |
| Files | `decision-4b-Q4_K_M.gguf` 2.71 GB (the one for phones); Q8_0 4.48 GB; F16 8.42 GB. A split Q4_K_M also exists. |
| Licence | Apache-2.0 (Qwen base, Apache-2.0; Tev recipe, MIT). The publisher notes that training-data terms (CC-BY-SA and others) are unresolved for the weights. That's fine for personal use; keep the NOTICE with the file. |
| Input | One JSON object: `state` (the facts), `question`, and **2 to 24** `options`, each with a letter `label`, a `key` and a `description`. A fixed system line tells it to treat `state` as data and return only a letter. Thinking must be off (`enable_thinking: false`). |
| Output | **One token**: the letter. With `logprobs`/`top_logprobs`, a softmax over the listed letters gives a score per option. |
| Are the scores real confidence? | **No.** They're the model's relative preference, not calibrated probabilities. AnyJev shows these raw scores have **position bias**: reversing the option order changed the answer on 23% of items in their test (Qwen3-8B). DanDroid will label them "model score" and won't call them confidence. |
| Published accuracy | 88.9% on the publisher's own 892-case dev panel (Q4_K_M). On their 2,800-case panel: 84.1% on language tasks (intent, emotion, paraphrase…), **66.8% on rule workflows** (quorum, veto, exception, fallback). The publisher says the panel overlaps its training sources, so it doesn't mean "better everywhere". |
| Runs in DanDroid's llama.cpp? | Very likely. b12800 is newer than Qwen3.5 support, and `llama-server` supports `logprobs`, `top_logprobs` and `chat_template_kwargs`. **Not yet verified:** that Qwen3.5's hybrid layers load on the phone build, and that `top_logprobs` come back pre-sampling at temperature 0. Stage B checks both on a desktop first. |
| Cost per decision | One prompt read (prefill) and one output token. Speed is mostly prompt length: about 300–700 tokens per decision. Phone speed has not been measured. |

**What it means for the design:**
- It's good at reading messy language: is this email a bill, an appointment, a request or noise? Is this notification worth interrupting for? Is this sentence a commitment? Is this memory worth keeping?
- It's weak at rules. Anything with arithmetic, dates, money, duplicates, permissions or limits stays **plain code**. Its own benchmark backs this up (66.8% on rule workflows).
- A low score margin, or an answer that changes when the options are reordered, means "**not sure**". Not-sure decisions fall back to today's behaviour. AnyJev's "L0" method reads the options in each rotation; DanDroid will do that only for close calls, to save battery.

## 2. What DanDroid already has (reuse, don't duplicate)

| Need in the spec | Already in DanDroid | File(s) |
|---|---|---|
| Routine engine | Routines with honest run status, locking, retries, timeouts and catch-up of missed runs | `routines.ts`, `scheduler.ts` |
| Trigger types | **Already built:** daily, weekly, custom (intervals, dates, every N days, windows, conditions), once, interval, and **alert** (phone notifications, Compass notices). Geofence is modelled but not switched on. **Missing:** "context" and "decision" triggers. | `schedule.ts` |
| Plain-code workflows | Triggers on schedule, email keywords, calendar title words, webhook, new file; no AI at run time | `workflow/*` |
| Safety policy | **Already built:** consent per action kind (auto / ask / never; risky kinds can never be auto), daily action limit, quiet hours, daily AI budget. Every decision is logged. | `proactive/policy.ts` |
| Decision history | **Already built:** a log of what fired, why, what it proposed, the guard-rail verdict, and your answer. Shown in Automations → Decision log. | `proactive/decisions.ts` |
| Proactive check-ins | **Already built:** every 15 minutes, no AI. Checks new unread mail, events in the next hour, failed automations and stale approvals; sends one summary only when something is new. | `proactive/heartbeat.ts` |
| Approvals | Allow / Deny cards on the phone, in the notification and on the website | `approvals.ts`, `workflow/approvalQueue.ts` |
| Notification levels | act (interrupts) / info / log | `notify.ts` |
| Email | Reply Desk (one card per conversation, sends only after approval); heartbeat mail check; Frollo emails | `reply-desk.ts`, `frollo-email.ts` |
| Money | Payday tracker (pay cycle, bills, maintenance, goals: plain-code cents and dates); payday reminders; Frollo transaction import | `payday*.ts`, `frollo-import.ts` |
| Travel | TomTom traffic and Transport for NSW, in short windows before a journey only; BoM weather warnings matched to places in your plans | `journeys.ts`, `weather.ts`, `ahead.ts` |
| Calendar | Calendar read and write, commitments, planning, place reminders, Morning Brief | `calendar*.ts`, `place-reminders.ts`, `brief.ts` |
| Memory | Layered memory (capped core block, recall, deep search) | `memory-layers/*` |
| Phone notifications | Read-only copies from chosen apps that start alert routines | `phone-notifications.ts` |
| Local AI | One llama.cpp runner (`LocalModel.kt`), file import from phone storage, a free port if 8740 is taken, phone-model-first routing | `LocalModel.kt`, `local-model.ts`, `local-first.ts` |
| Voice | Moonshine, Kokoro, Silero (sherpa-onnx); calls; podcasts | `LocalVoice.kt`, `call-session.ts`, `podcast-session.ts` |

**Gaps found:**
1. The runner holds **one model at a time** (one process, one port). Decision-4B plus a chat model needs a second slot and a manager.
2. There's no "decision" or "context" trigger kind.
3. The decision log records outcomes but not model scores, context sources, or a "was this right?" answer.
4. Nothing learns from dismissals: the policy has fixed limits only.
5. Importing a model copies one picked file. There's no access to `/storage/emulated/0/AIModels/`.
6. Not every spec area has data behind it. "Teaching preparation" works from calendar titles plus the Brief. "Vehicle registration and servicing" works only from Payday "maintenance" items. "Tasks" are approvals, routines and memory notes; there's no separate to-do list. The plan uses what exists and doesn't invent new data stores.

## 3. Architecture (proposed)

```
 sources (unchanged)            NEW                                      existing
 calendar, mail, payday,  ──►  context.ts  ──►  decide.ts  ──►  policy.check()  ──►  routine / notify / approval card
 journeys, weather, notifs     (picks only       (Decision-4B,      (consent, limits,       (scheduler.ts, notify.ts,
 memory, decision log          relevant, fresh   letter + scores,   quiet hours, cooldowns,  approvals.ts)
                               facts, sourced)   or plain-code      duplicates, freshness)
                                                 fallback)
```

- **`engine/src/decision/decide.ts`** (new): one function, `decide(task)`. A task is `{ kind, state, question, options[] }`, and options come only from a fixed list in code. It returns `{ choice, key, scores, margin, model, rotations, fallback?: reason }`, checked against the option list. It never returns an action the caller didn't offer.
  - **Task types** (each just a different question and option list): yes/no, multiple choice, priority (urgent / today / this week / none), relevance, intent, notification (interrupt / later / log only), escalate (phone model / own AI), memory (keep / skip), commitment (yes / no / unsure), and routine pick (one of the allowed routines, or none).
  - **Multi-label:** one yes/no question per label, batched. The model only picks one option per question.
  - **Close calls:** if the margin is small, reread with the options rotated (AnyJev L0). If the answer changes, the result is "unsure" and the plain-code fallback is used.
- **`engine/src/decision/context.ts`** (new): builds `state` from the sources above. Each fact has a source, a timestamp and an age, with a short size cap per task. Facts older than their limit (for example, traffic over 15 minutes old) are left out and the task is marked stale. Email and notification text is put inside `state` as data, quoted and clipped; never in the question or the options.
- **Model manager** (`LocalModel.kt` and `local-model.ts`, extended): runner slots for "chat" and "decision", each with its own port.
  - Decision-4B loads on demand and unloads after 10 idle minutes.
  - Before loading, it checks free RAM. If both models won't fit, decisions wait (non-urgent) or use the plain-code fallback.
  - **A call or voice chat always wins:** decisions pause while one is live.
  - Thread count is configurable. Battery and charging state, and phone temperature where Android reports it, are read before background work.
  - No polling of its own: decisions run inside the existing 15-minute check-in and on alerts.
- **Triggers:** add `decision` to `schedule.ts`. A routine can say "run when the decision engine says this situation needs it", with a question and allowed sources. It's checked during check-ins, never more often. Context triggers are a decision trigger with plain-code preconditions (for example, "an event with a place in the next 2 hours").
- **Policy additions** (`policy.ts`): per-kind cooldowns, duplicate keys (idempotency), context freshness, and notification rate limits per category. **A model score never changes consent:** "ask" stays ask, "never" stays never. Payments, purchases, sending, deleting and changing commitments stay non-auto.
- **Modes** (Settings): Disabled / **Advisory** (default) / Assisted / Proactive.
  - **Advisory:** writes suggestions only, as info notifications and the decision log.
  - **Assisted:** may start routines you've marked "allowed for the decision engine" when their action kind is auto.
  - **Proactive:** adds decision and context triggers.
  - All modes go through `policy.check()`.
- **Learning without training** (`decision/feedback.ts`): saves 👍/👎, dismissals, snoozes and corrections per task kind and category (sender domain, calendar type, bill name). Plain rules then:
  - raise the threshold after repeated dismissals,
  - lower notification frequency,
  - stop suggesting a routine after it's rejected 3 times, until reset.
  - All of it can be reviewed, reset and switched off.
- **Decision log** (extended): adds the model, scores, sources used, the options offered, the policy checks applied, and feedback. No email bodies or private reasoning: titles and short descriptions only, as today.

## 4. Where it helps (and where it doesn't)

| Area | Decision-4B decides | Plain code decides |
|---|---|---|
| Email | Kind (bill / appointment / request / FYI / noise); needs attention now; follow-up needed | Dates, amounts, duplicates, sender allowlists |
| Notifications | Interrupt now / later / log only (heartbeat summary, alert routines) | Rate limits, quiet hours |
| Calendar and teaching | Does this lesson, meeting or duty need preparation? Is a commitment mentioned? | Conflicts (time overlap), lead times |
| Money | Is this transaction or email unusual or a bill? | Balances, due dates, duplicate payments (same amount, payee and window), registration and service dates |
| Travel | Does this disruption or warning matter for this trip? | Departure times from TomTom / TfNSW, weather matching |
| Conversations | Commitment or task mentioned; worth remembering; is earlier context relevant? | Duplicate tasks |
| Phone model first | Escalate or not (could replace part of today's regex `classify()`) | Context-size limits |

**It isn't used for** money arithmetic, dates, permissions, anything that sends or pays, or conversation (Qwen or the cloud AI does the talking).

## 5. Stages and files

| Stage | What | Files (main) | Needs an APK? |
|---|---|---|---|
| B | Model slot "decision"; import (picker, and the AIModels folder via a folder grant); load/unload, RAM check, voice priority; `decide()` with scores, rotation and validation; desktop check of Decision-4B on llama.cpp b12800 | `LocalModel.kt`, `MainActivity.kt`, bridge, `local-model.ts`, `decision/decide.ts` | Yes |
| C | `decision` and `context` triggers; policy additions; modes; routine allowlist | `schedule.ts`, `scheduler.ts`, `proactive/policy.ts`, `decision/context.ts` | No |
| D | Email, notifications, calendar, money, travel, conversation and phone-model-first hooks, each behind its own switch | `heartbeat.ts`, `reply-desk.ts`, `payday*.ts`, `journeys.ts`, `calendar-*.ts`, `local-first.ts`, `memory-layers` | No |
| E | Settings section, feedback, decision history, diagnostics, test-a-decision | `ui/src/settings.tsx`, `ui/src/*automations*`, `decision/feedback.ts`, `server.ts` | No |
| F | Regression suite; 60+ DanDroid decision cases comparing Decision-4B, plain-code rules and the Qwen chat model; desktop benchmarks; **phone benchmarks only once Dan runs them** | `engine/test/decision-*.test.mjs`, `docs/decision/` | — |

Each stage is its own PR. Everything is off unless switched on (except Advisory's default, see §7). With Decision Intelligence disabled or the model missing, behaviour is exactly as today, and the tests will check that.

## 6. Risks

1. **RAM.** Two 2.7 GB models on a 12 GB phone may get DanDroid killed by HyperOS. Mitigation: one model at a time unless free RAM allows both, unload when idle, and measure on the phone.
2. **Battery and heat.** Each decision is a 300–700-token prefill on the CPU. Mitigation: no polling of its own, only new items, batching, and skipping background decisions on low battery or when hot.
3. **HyperOS background limits.** DanDroid already runs a foreground service, but HyperOS can still stop it. Check-ins already handle missed runs; decisions follow the same path.
4. **Score honesty.** The scores aren't calibrated, and position bias is real. Mitigation: rotation for close calls, an "unsure" fallback, and labelling them as scores, not confidence.
5. **Wrong decisions.** Advisory first; nothing consequential can run automatically.
6. **Prompt injection from emails.** Text goes only into `state`, clipped and quoted. The options are fixed in code, so the worst case is a wrong choice among safe options.
7. **llama.cpp compatibility.** If the phone build can't load Qwen3.5 or return logprobs, Stage B stops and reports it. No workaround that fakes scores.
8. **Licence.** Apache-2.0, with unresolved training-data terms; fine for personal use.

## 7. Approvals needed from Dan

1. The plan and the order B → C → D → E → F.
2. **Advisory mode on by default** once a Decision model is imported. That's what the spec says. It only suggests and never runs anything. The standing rule is that new things start off, so please confirm.
3. **Download Decision-4B Q4_K_M (2.71 GB) into the cloud test machine**, only to check that it loads and to measure desktop speed and accuracy. Nothing is downloaded to the phone.
4. **AIModels folder access:** a one-time folder grant (recommended; access to that folder only), not Android's "All files access" (broad).
5. **An APK release** for Stage B (the second model slot and folder access).
