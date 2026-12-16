# DanDroid: start here

DanDroid is a personal-assistant app for Android: a team of AI bots on Dan's phone. This file only points the way.

**Every task:** read [HOUSE_RULES.md](HOUSE_RULES.md) first. Then read only what your task needs below.

## Where to go

| Task | Read |
| --- | --- |
| Building or testing anything | [docs/BUILD.md](docs/BUILD.md) |
| A screen or navigation change | [docs/UI-WORK.md](docs/UI-WORK.md), then [DESIGN.md](DESIGN.md) and [NAVIGATION_RULES.md](NAVIGATION_RULES.md) |
| What DanDroid must always do (approvals, privacy, text size, Back) | [PRODUCT.md](PRODUCT.md) |
| Chat code (`agent.ts`, `shared-context.ts`) | [docs/chat-context.md](docs/chat-context.md) |
| AI providers (ChatGPT, API keys, the phone model) | [docs/AI-PROVIDERS.md](docs/AI-PROVIDERS.md) |
| Bot memory | [docs/memory/architecture.md](docs/memory/architecture.md) |
| Decision Intelligence | [docs/decision/](docs/decision/) |
| A release | [docs/HOW-TO-RELEASE.md](docs/HOW-TO-RELEASE.md), then [docs/RELEASING.md](docs/RELEASING.md) |
| What was done last, and what comes next | [docs/STATUS.md](docs/STATUS.md) |
| Any other area | [docs/README.md](docs/README.md) lists every doc |

## Where things live

| Folder | Holds |
| --- | --- |
| `engine/` | TypeScript that runs inside the app on nodejs-mobile (Node 18): bots, chats, AI providers, tools, routines, memory, voice logic, the HTTP API (`engine/src/server.ts`) and the MCP server. Bundled to `engine/dist/engine.cjs`. |
| `ui/` | Preact screens served by the engine (`ui/src/*.tsx`) |
| `android/` | The Kotlin shell: runs the engine and a WebView, the native bridge (`BridgeServer.kt`), the on-phone model runner (`LocalModel.kt`, llama.cpp `libllamaserver.so`), voice and secrets |
| `relay/`, `tsbridge/`, `companion/`, `screen-helper/`, `termux/` | Supporting pieces you rarely need |
| `docs/` | Guides, plans and reports |
| `version.json` | The engine and app version numbers |

When you finish, update [docs/STATUS.md](docs/STATUS.md) in the same PR.
