# Navigation framework: final report (7 Dec 2026)

Four pull requests, in the order Dan chose:

1. [#114](https://github.com/DanGeo13/DanDroid/pull/114): registry, search, More tab, docs and checks.
2. [#115](https://github.com/DanGeo13/DanDroid/pull/115): Back and state.
3. [#116](https://github.com/DanGeo13/DanDroid/pull/116): Settings switches.
4. This PR: labels, states, layouts and polish.

The text-size fix that came first was [#113](https://github.com/DanGeo13/DanDroid/pull/113).

Rules: [NAVIGATION_RULES.md](../../NAVIGATION_RULES.md). Design: [DESIGN.md](../../DESIGN.md).

## Before and after

| | Before | After |
|---|---|---|
| Home | ![](before-home.png) | ![](after-home.png) |
| More / search | (didn't exist) | ![](after-more.png) ![](after-search.png) |
| Settings → AI switches | One list of about 20 switches with developer terms | ![](after-optional-features.png) |
| First run | Ended "You're set" with no AI | ![](after-first-run.png) |
| Automations | No New button; Guard rails first | ![](after-automations.png) |
| Tablet / wide window | — | ![](after-tablet.png) |

| Area | Before | After |
|---|---|---|
| Bottom bar | Home, Today, Journeys, Talk, Saved; only on Home | Home, Today, Talk, Saved, More; also on Today, Saved and More |
| Top bar | 5 unlabelled icons | Labelled Search and Notifications |
| Finding a feature | Guess an icon or a settings tab | More: search features, bots and saved things; categories; pinned; recent |
| Screens list | Hand-written in several places | One registry (`ui/src/nav/registry.ts`) that everything reads |
| Back | 8 screens jumped to Home or Goals | Always the previous screen; tabs swap in place |
| Coming back | Screens started at the top | Same scroll position; More keeps its search |
| Notification links | `settings:phone` opened nothing | Every link the engine and Android app send resolves (tested) |
| Screen headers | 4 copies | One `ScreenHeader` |
| Labels | "Resources", "Jobs", "Once a Week", raw bot instructions | "Saved", "Work list", "Certain days" / "On weekdays at…", "Your main personal assistant" |
| Reminders | "Runs by AI" with no warning | Says it needs an AI set up |
| Location banner | Emoji pin | Drawn pictogram |

## Framework pieces

- **Registry** (`ui/src/nav/registry.ts`). For every feature it records:
  - ID, name, description, category;
  - pictogram, route, search words, parent;
  - deep links, visibility, permissions it needs;
  - pinning and bots.

  It's plain code; no AI decides anything.
- **Shared components** (`ui/src/nav/`): `PrimaryNav` (bottom bar), `ScreenHeader`, `MoreScreen` (search, pinned, recent, categories). Rows use `SignRow`.
- **Deep links**: `parseLink()` handles `feature:<id>`, `settings:<page>` and every older link.
- **Back and state**: one history stack in `main.tsx`; scroll is remembered per screen.
- **Settings groups**: `ui/src/feature-groups.ts`.
- **Plain bot descriptions**: `ui/src/bot-about.ts`.
- **Docs**: PRODUCT.md, DESIGN.md, NAVIGATION_RULES.md and CLAUDE.md (read first, use the Impeccable skill). The Impeccable detector hook is on for Claude Code.

## The fifteen rules

| # | Rule | Status |
|---|---|---|
| 1 | Three taps | Checked by test (all listed features ≤ 3) |
| 2 | ≤ 5 primary destinations | Checked (exactly 5, fixed order) |
| 3 | Categories | Checked (7 plain categories in More) |
| 4 | Progressive disclosure | Settings switches open by group; More starts with search and categories |
| 5 | Shared components | Bottom bar checked; headers share one component |
| 6 | Universal search | Features, bots and saved links/documents; checked for common words |
| 7 | Canonical destinations | Checked (no duplicate routes, owners or links) |
| 8 | Predictable | Fixed bar order; tapping the current tab does nothing; switched-off features disappear |
| 9 | State preservation | Checked (scroll on Back and tab switches; More search) |
| 10 | Consistent back | Checked (no hard-coded Back) |
| 11 | 48dp targets | Checked for navigation controls |
| 12 | Contextual shortcuts | Today links to its screens through registry routes; bot-specific shortcuts not built (see below) |
| 13 | Clear labels | Checked (jargon list, accessible names, screen titles, switch wording, bot descriptions) |
| 14 | Minimal friction | No new confirmations; risky actions still need approval |
| 15 | Visual hierarchy | Sign-band titles; yellow only for wayfinding; detector found nothing blocking |

## Regression results

| Stage | Tests | Passed | Skipped | Failed |
|---|---|---|---|---|
| Before (main after #113) | 433 | 431 | 2 | 0 |
| #114 | 443 | 441 | 2 | 0 |
| #115 | 446 | 444 | 2 | 0 |
| #116 | 450 | 448 | 2 | 0 |
| This PR | 454 | 452 | 2 | 0 |

- **New checks:** navigation (13), labels (4), settings switches (4).
- **Updated checks:**
  - two older tests rewritten for the new bottom bar;
  - three reminder-wording expectations changed;
  - the startup size limit raised from 110 KB to 115 KB, because the registry adds about 4.7 KB.
- **Type checks:** pass for the engine and the UI.
- **Impeccable detector:** run over every UI file. It found 0 blocking problems and 15 advisory notes, all on older lines.
- **Browser checks** (phone 360 and 390 px, tablet 820 and 1024 px, light and dark, 130% text):
  - tabs, Back paths and search;
  - pinning, which survives a reload;
  - deep links;
  - the first-run tour;
  - Settings groups;
  - Automations.

  No page errors.
- **NO BREAK:** no screen, setting, link, AI model, voice, finance, transport, routine, notification, bot, saved content, preference, sharing or data path was removed. Switch names and stored settings are unchanged.

## Unresolved

1. **Not tested on the phone.** Use the manual checklist in NAVIGATION_RULES.md. #114 is released (0.17.60); #115, #116 and this PR go out in the next release.
2. **PRODUCT.md says the platform is "web".** The Impeccable context flags this as out of date (it's an Android app). Left for Dan to decide.
3. **Suggested questions in chat** fill the message box rather than sending, so you can edit first. Changing this is a behaviour choice for Dan.
4. **Sign-in order:** the tour mentions free AI options, but Settings → AI lists the paid sign-ins first.
5. **Search depth:** More finds every Settings *page* by name and common words, but not individual switches or fields inside a page.
6. **Long descriptions:** some switch descriptions inside the groups are still several lines long.
7. **Bot shortcuts (rule 12):** the registry records which bots a feature belongs to (e.g. Reply Desk → Inbox), but bot chats don't show those shortcuts yet. DanDroid has no separate "projects", so there's no project directory.
8. **Share sheet:** sharing into DanDroid still works as before ("Send to which bot?"). It isn't driven by the registry.
9. **Checks are source-level:** the automatic checks read the code; they don't drive a real device. TalkBack and a real tablet haven't been tried.
10. **Detector advisories:** 15 older off-scale font sizes, radii and colours in `app.css` and `settings.tsx`.
11. **Hook coverage:** the detector hook is wired for Claude Code only (Codex and other tools would need their own setup).
