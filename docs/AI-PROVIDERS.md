# AI providers

The AI providers a bot can use:

- **Subscription:** ChatGPT, through OpenAI's official program (Codex) on the phone (`engine/src/providers/cli.ts`,
  `subscriptions.ts`), in ChatGPT mode: it answers and uses DanDroid's tools over MCP, but its own shell and
  file editing are off (`CHATGPT_MODE`). Smart model choice sets its thinking effort per request
  (`model-router.ts`). It keeps its own conversation (session id). Claude Code was removed in 0.17.87: bots and
  settings that used it move to ChatGPT on start-up; don't add it back.
- **API-key / OpenAI-compatible endpoints** (OpenRouter etc.), in `providers/openai.ts` and `providers/anthropic.ts`.
- **The on-phone model:** the "local" provider, which calls llama-server at `http://127.0.0.1:8740-8760/v1`.
  "Phone model first" (`local-first.ts`, off by default since 0.17.86) lets it answer simple messages first. It escalates
  everything else by replying `ESCALATE`.
