# AI providers

The AI providers a bot can use:

- **Subscription:** ChatGPT, through OpenAI's official program (Codex) on the phone (`engine/src/providers/cli.ts`,
  `subscriptions.ts`), in ChatGPT mode: it answers and uses DanDroid's tools over MCP, but its own shell and
  file editing are off (`CHATGPT_MODE`). Smart model choice sets its thinking effort per request
  (`model-router.ts`). It keeps its own conversation (session id). Claude Code was removed in 0.17.87: bots and
  settings that used it move to ChatGPT on start-up; don't add it back.
- **API-key / OpenAI-compatible endpoints** (OpenRouter etc.), in `providers/openai.ts` and `providers/anthropic.ts`.

The on-phone model was removed in 0.17.90; bots that used it move to ChatGPT with smart model choice on start-up (`engine/src/migrate-local-ai.ts`). Don't add it back.
