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
