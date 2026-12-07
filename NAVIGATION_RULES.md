# Navigation rules

How people move around DanDroid. These rules hold for every screen, now and later. Read them before you add or
move a screen. `engine/test/navigation.test.mjs` checks most of them automatically; the rest are in the manual
checklist at the end, which is part of every release.

Design references (ideas only, no code copied; both Apache-2.0): AndroidX Material 3 Adaptive (navigation suite,
list-detail) and the Now in Android sample app (top-level destinations, one place per destination). DanDroid's UI
is Preact in a WebView, not Jetpack Compose, so we follow their patterns, not their libraries.

## The registry is the single source of truth

Every screen is registered once in [`ui/src/nav/registry.ts`](ui/src/nav/registry.ts). For each one it records:
ID, plain name, one-line description, category (and subcategory if needed), pictogram, route (the canonical
screen), search words, parent (where it lives), deep-link prefixes, visibility rule, phone permissions it needs,
whether it can be pinned, and the bots it belongs to.

The bottom bar, the More directory, universal search, deep links and "which tab is lit" all read from the
registry. **To add a screen:** add its route to `Route`, add one `FEATURES` entry, and render it in `main.tsx`.
It then appears in More and in search, and the navigation test checks it.

Everything in the registry is plain code and deterministic. An AI may suggest a shortcut, but never decides
categories, routes, visibility or order.

## The fifteen rules

1. **Three taps.** Any feature is at most three taps from Home (primary tab → More → feature, or tab → screen →
   detail). *Checked.*
2. **At most five primary destinations**, in a fixed order: Home, Today, Talk, Saved, More. *Checked.*
3. **Categories.** Everything else lives in More, grouped as: Needs you, Your day, Money, Bots and talking,
   Automations, Saved and memory, Settings. *Checked (every listed feature is in a category).*
4. **Progressive disclosure.** Screens show the common thing first; details and rare options sit one tap deeper
   (a section, a "More options" row, a detail screen), never on the first screen. Example: Settings → AI →
   Optional features shows six groups with "Off" or "2 of 5 on"; the switches open on tap.
5. **Shared components.** Use `ScreenHeader` (nav/header.tsx) for every screen header, `SignRow` for destination
   rows, `PrimaryNav` for the bottom bar and `MoreScreen` for the directory. Don't hand-draw new versions.
   *Checked for the bottom bar.*
6. **Universal search** (More, or Search in the top bar) finds features, bots and saved links and documents.
   Search words in the registry cover the words Dan would use ("remind", "bills", "text size"). *Checked.*
7. **Canonical destinations.** Each feature has one route, owned by one registry entry. Shortcuts link to it;
   they never copy it. *Checked (no duplicate routes, owners or link prefixes).*
8. **Predictable.** The same tap does the same thing everywhere. Tapping the tab you're on does nothing; the
   bottom bar never changes order; switched-off features disappear rather than break.
9. **State preservation.** Coming back to a screen (Back, or switching tabs) puts it where it was scrolled to.
   More also keeps its search text. *Checked.*
10. **Consistent back.** Back (on screen, the phone's Back gesture, or the browser) always goes to the previous
    screen, never to a hard-coded one; with nothing behind, Home; on Home it leaves the app. Today, Saved and More
    swap in place when you move between them, so Back from any of them goes Home. After a call you return to the
    bot's chat. *Checked.*
11. **48dp touch targets.** Every control is at least 3rem (48dp) in both directions. *Checked for navigation
    controls.*
12. **Contextual shortcuts.** A screen may link to related features (Today links to Tracker, Journeys, Weather),
    always through the registry route.
13. **Clear labels.** Sentence case, plain words, no developer terms; every icon has a visible word or an
    accessible name. *Checked (jargon list, aria-labels on icon buttons).*
14. **Minimal friction.** No confirmation for safe navigation; confirm only what's risky (sending, paying,
    deleting), as PRODUCT.md requires.
15. **Visual hierarchy.** One clear title per screen in the yellow sign band; yellow only for wayfinding
    (DESIGN.md); the most urgent thing first.

## Deep links

Notification taps, the Android app and in-app links all go through `parseLink()` in the registry:

| Link | Opens |
|---|---|
| `feature:<id>` | Any registered feature, e.g. `feature:tracker` |
| `settings:<page>` | A settings page by name, e.g. `settings:phone`, `settings:routines-alerts` |
| `briefing:<id>`, `audio:<id>` | Morning Brief (a briefing, or its audio) |
| `call:<id>` | A call |
| `replydesk:<id>`, `payday:<id>`, `journey:<key>` | That item |
| `improve:`, `jobs:`, `weather:`, `places:`, `resources:`, `goals:`, `automations`, `approvals` | That screen |

The navigation test scans `engine/src` and the Android code for every link they send and fails if one doesn't
resolve.

## Automatic checks (`engine/test/navigation.test.mjs`)

Duplicate IDs, routes, owners and link prefixes · unregistered screens and settings pages · unreachable screens
(no parent, not in More, more than three taps) · broken deep links · more than five primary destinations ·
hand-drawn bottom bar · jargon in labels · icon buttons without an accessible name · navigation touch targets
under 48dp · More keeps its state and survives missing storage · hard-coded Back · tabs that don't swap in place
or lose the bottom bar · screens that don't remember their scroll.

`engine/test/settings-switches.test.mjs` keeps Settings → AI → Optional features tidy: every switch in exactly one
plain group (a new one shows under Other, never hidden), and no developer terms in what people read.

## Manual checklist (every release)

These can't be checked by a test. Tick them on the phone before saying a release is ready.

- [ ] **Back:** from three screens deep, the phone's Back gesture returns one screen at a time, then leaves the app
      from Home.
- [ ] **Tabs:** each bottom-bar tab opens its screen; the right tab is lit on every screen.
- [ ] **Search:** Search in the top bar opens More with the keyboard up; "remind", "bills" and a bot name find the
      right things; a saved link opens.
- [ ] **Pin:** pinning a feature in More puts it under Pinned and it's still there after closing and reopening the app.
- [ ] **Notification taps:** a Morning Brief, Reply Desk and a "phone permission" notification each open the right
      screen.
- [ ] **Share sheet:** sharing a link from another app to DanDroid asks which bot and opens that chat with it.
- [ ] **Text size:** at Extra large, the top bar, bottom bar and More rows still fit without overlapping.
- [ ] **Dark mode:** the top band, bottom bar and More rows read clearly.
- [ ] **TalkBack (spot check):** the bottom bar, top-bar buttons and More rows read sensible names.
- [ ] **Tablet or wide window (if available):** the list and the open screen sit side by side.
