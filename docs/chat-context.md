# Shared chat context

Read this before touching chat code.

The core is `engine/src/shared-context.ts`, which `engine/src/agent.ts` uses:

- **Display messages** (`chats/messages-<botId>`) are the single record of a chat.
- **Each AI family** keeps its own memory of the chat:
  - `api`: DanDroid's shared history, `chats/history-<botId>`, used by key AIs and the phone model.
  - `cli:claude` and `cli:chatgpt`: each program's own session.
- **Catching up:** a "seen up to" mark per bot and family (store `chat-sync`) tracks what each AI has seen.
  Before an AI answers, `catchUp()` puts the messages it missed in front of the new message. With no memory of the
  chat at all, it sends the whole conversation so far.
- **Sessions per program:**
  - `bot.cliSession` + `bot.cliSessionSub` belong to the bot's own program.
  - `bot.cliSessions[subId]` holds the other programs' sessions.
  - Helpers: `sessionFor()` / `saveSession()` in `agent.ts`.
- **Phone model:** `phoneHistory()` sizes the history to about half of the model's context.
- **Across bots:**
  - `otherChats()` adds the person's recent chats with the other bots (last 72 h) to the system prompt, after the
    cached part.
  - Tools `chat_search` and `chat_read` read any chat.
  - The setting is `sharedContext.acrossBots` (API `GET/PUT /api/shared-context`), on by default.
- Test: `engine/test/shared-context.test.mjs`. It fails on the old code.

