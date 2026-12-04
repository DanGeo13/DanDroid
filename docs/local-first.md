# Phone model first

Dan asked for this on 4 Dec 2026: the on-phone model is the default AI, and other AIs are used only when they're needed.

**On by default** (Dan approved this exception to "new switches start off"). It only does anything while the on-phone model is set up and running. You'll find it under Settings → AI → On-phone AI model → **Phone model first**.

## Who answers

The phone model answers unless one of these applies:

| Situation | Who answers |
|---|---|
| A big job: coding, research, long writing, or a very long request (the same rule as Smart model choice) | The bot's own AI |
| It has attachments | The bot's own AI |
| It's an automation | The bot's own AI |
| It's a voice call, unless "Also in voice calls" is on (the phone model can be slow to start talking) | The bot's own AI |
| "That's wrong", "are you sure?", "ask Claude", "double-check" | The bot's own AI |
| It's too long for the phone model's context window | The bot's own AI |
| The phone model isn't loaded | The bot's own AI |
| The phone model replies `ESCALATE`, meaning it needs a tool, live information, or isn't confident. The word is held back and never shown. | The bot's own AI |
| The phone model fails, or says nothing within 45 s (10 s in calls) | The bot's own AI |

## Keeping both AIs in the same conversation

- **Phone model:** it gets the bot's personality, the capped core memory, the last few chat messages and the request. It gets **no tools**, so it can't act, only answer.
- **AIs with API keys:** they share DanDroid's chat history, which includes the phone model's turns.
- **Claude or ChatGPT through a subscription:** these keep their own copy of the chat. DanDroid hands them a short summary of the phone model's turns with their next message (at most 8 turns, about 5,000 characters).

## Log

`GET /api/local-first` shows today's counts and the last 15 decisions. The log keeps reasons and timings only, never what was said.

## Rollback

Turn **Phone model first** off. Every bot goes back to its own AI exactly as before.
