# Phase 4 results — UI

## Acceptance checks

| Plan requirement | Result | Where it's tested |
|---|---|---|
| Approvals inbox: swipe to approve / reject / edit | One list of bot requests, bot questions and automation steps. Swipe right / left (with gestures on) or buttons; Edit opens a panel for automation steps, then approves with your changes. | `phase4-ui.test.mjs` (in a browser: edit sheet, swipe) |
| Automations panel: CRUD + schedule view | New / Edit / Delete routines in a panel, Delete workflows, and a 7-day schedule. | `phase4-ui.test.mjs` |
| Memory browser: core block, deep search, edit MEMORY.md | Layered memory (core block, quick and deep search, connections, history), plus editing the notes MEMORY.md is built from, facts with Forget, and a preview and download. | `phase4-ui.test.mjs` |
| Usage dashboard: ledger + savings per middleware | Savings per token-saving setting (with on/off), plus by who, AI service, model and day, and the latest calls. | `phase4-ui.test.mjs` |
| Mobile components: sheets, pull-to-refresh, tab bars | Native `Sheet`, `SwipeRow`, `PullToRefresh`, `TabBar` in `ui/src/mobile.tsx`. | `phase4-ui.test.mjs` |
| Bundle impact < 150 KB gzipped, lazy-load per route | **+13 KB gzipped in total; +4 KB at startup.** Each screen is its own file, downloaded on first open (checked in the browser test). | `phase4-ui.test.mjs` |
| Flags off = unchanged | No bar, no new screens, nothing downloaded; existing screens as before. | `phase4-ui.test.mjs` |

## Bundle size (gzipped)

| | Before Phase 4 | After |
|---|---|---|
| Loaded at startup (app.js + shared chunks) | 97,335 B (one file) | ~101,400 B |
| Approvals / Automations / Memory / Usage | — | 1,840 / 3,805 / 1,457 / 1,916 B, each on first open |
| All JavaScript | 97,335 B | ~110,400 B |
| CSS | 9,674 B | ~10,300 B |

The build now uses esbuild code splitting (`engine/build.mjs`: `dist/ui/app.js` plus `dist/ui/chunks/`). If a screen file can't be downloaded (for example, right after an update), the app reloads once, then shows a message.

## Library evaluation

| Plan library | Decision | Why |
|---|---|---|
| preact-nebula-ui | Not added; same screens built natively | About 56 KB more, and it's styled with Tailwind, which DanDroid doesn't use. Its look wouldn't match the rest of the app. |
| pant | Not added; gestures built natively (~2 KB) | Unmaintained since 2022 and needs SCSS. |

No new dependencies.

## Also fixed

- **Phase 3 bug:** `DELETE /api/memory/links` (Remove a connection) was caught by the older `DELETE /api/memory/:id` route, so removing a connection did nothing. The route order is fixed and an end-to-end test was added (`memory-layers-e2e.test.mjs`).

## Full suite

- Engine and UI type-check clean.
- `npm test` on the phone-like runtime: **323 tests: 321 pass, 0 fail, 2 skipped.**
- New tests: `phase4-ui.test.mjs` (3: engine routes; bundle size and lazy loading; the screens in a real browser, including flags off, the edit panel and a swipe). The browser test is skipped where Playwright isn't installed.
- Every new screen was also opened in a browser at phone width (400 px): no errors, no sideways scrolling.

## Known limits

- The schedule shows routines with a set time and scheduled workflows. Routines that run "upon alert" have no time, so they aren't listed.
- The Usage screen only counts API-key calls; Claude and ChatGPT subscriptions don't report tokens.
- Workflows are still edited on the Goals screen (their editor is the step-by-step builder there).
