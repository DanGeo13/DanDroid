# AI providers

The AI providers a bot can use:

- **Subscription:** ChatGPT, through OpenAI's official program (Codex) on the phone (`engine/src/providers/cli.ts`,
  `subscriptions.ts`), in ChatGPT mode: it answers and uses DanDroid's tools over MCP, but its own shell and
  file editing are off (`CHATGPT_MODE`). In **Settings → AI brain**, choose a model and thinking effort for
  Quick, Everyday, Hard and Deep. **Fill in for me** suggests choices from the plan list supplied by the
  ChatGPT program. Review them before saving. Smart bots use simple rules to pick a slot and can try once
  more with a stronger model if an answer looks incomplete and no action was taken. **Why this model?**
  explains the choice. ChatGPT keeps its own conversation (session id). Claude Code was removed in 0.17.87: bots and
  settings that used it move to ChatGPT on start-up; don't add it back.
- **API-key / OpenAI-compatible endpoints** (OpenRouter etc.), in `providers/openai.ts` and `providers/anthropic.ts`.

The on-phone model was removed in 0.17.90; bots that used it move to ChatGPT with smart model choice on start-up (`engine/src/migrate-local-ai.ts`). Don't add it back.

## The last check before an AI (`engine/src/ai-guard.ts`)

Everything sent to an AI passes one plain-code check that replaces passwords, one-time codes, PINs, cookies, sign-in keys,
private keys and DanDroid's own saved keys with a short note. The rest of the text is untouched, and so is what's kept on the phone.
It sits at every way out: both API-key providers, ChatGPT's program (message, instructions, attached text files) and
the tool results ChatGPT reads. A new way out must use it too. If the AI tries to save, send or type the hidden note, the
action is refused, so the note can't replace the real thing.

It can't see: pictures and screenshots, PDFs and other files that aren't text, a password nothing marks as one ("try
Gumtree42"), all but the first word of an unquoted password made of several words, or what an older ChatGPT conversation
already holds. Test: `engine/test/ai-guard.test.mjs`.

## Free AI first (`engine/src/free-ai.ts`)

Groq and OpenRouter have free models. When either is switched on with a key, everyday requests go there first, so the
ChatGPT allowance lasts. On by default; Settings → AI → **Free AI first**, or ask Main (`free_ai_first`). It only applies
where ChatGPT with smart model choice would answer: a bot given its own AI or model keeps it.

- **What goes to a free model:** writing and explaining, simple lookups, the weather, your day, your tasks. Plain code
  decides from the words, not an AI. Emails, messages, files, money, settings, actions, routines and hard work go to
  ChatGPT. So does asking the same thing again within five minutes, or naming ChatGPT.
- **Small packets:** a short prompt, only the few read-only tools it needs, and clipped results. A full ChatGPT-style
  request is about 12,000 tokens, more than a free minute allows.
- **Limits** are read from each reply's headers, with 10% kept back. A full model isn't asked again until it has room.
  Groq's 10 requests a minute aren't in its headers, so they're counted here. On 23 Dec 2026 the official pages said:
  [Groq](https://console.groq.com/docs/rate-limits), for each model, 10 requests a minute, 100 a day, 8,000 tokens a
  minute and 200,000 a day. [OpenRouter](https://openrouter.ai/docs/api-reference/limits), for the whole account, 20 a
  minute and 50 a day (1,000 once 10 credits have ever been bought; the app asks the account which applies).
- **Time:** 6 s for voice, 15 s in chat, 45 s in the background. Slow, refused, unsure or weak answers are dropped
  unseen, and ChatGPT answers.
- **Privacy:** Groq gets the request and a little memory. OpenRouter only gets requests that say nothing personal, with
  no memory, tools or history, and is told to use only companies that don't collect the data (`data_collection: deny`).
  Groq says it doesn't keep requests by default, except up to 30 days for faults and abuse, in the United States; Dan can
  turn that off in Groq's own Data Controls.
- Models come from each service's own live list, never from names in the code. On OpenRouter only models priced at 0
  are used. If a Groq account has billing on, Groq may charge for these requests; DanDroid can't see that.

## When ChatGPT can't be used (`engine/src/free-steps.ts`)

If ChatGPT's allowance has run out, it's signed out, or it fails before starting to answer, free models take over (same
switch). ChatGPT isn't asked again until the time it gave, or for 30 minutes if it gave none.

1. The request is split into at most five small steps, each with its own check. A short one stays as one step.
2. Each step gets only the request, what earlier steps found, and up to five tools.
3. Plain code looks for pages that didn't load and links that no tool returned. A second, different model then compares
   the answer with what was really found. A doubtful step is tried once more.
4. The reply shows each step as **Checked by a second AI**, **Not confirmed** (with the reason) or **Not checked**, with
   the pages used. Steps that couldn't be done are listed.

Every tool that isn't clearly read-only asks first, whatever the bot's approval setting. Emails and messages can go to
Groq here (never OpenRouter), because otherwise they couldn't be worked on at all. Attachments, routines and requests that
ChatGPT had already begun use the other backups as before. A second AI can be wrong too, so the reply says to check
anything important.
