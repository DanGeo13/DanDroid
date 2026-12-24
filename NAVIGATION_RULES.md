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

The bottom bar, Yours groups, the Settings page, Tasks links, universal search, deep links and lit tab all read the registry.
Add a route to `Route`, register one feature with its parent and category, and render it in `main.tsx`.
Keep the stable IDs `home`, `tasks` and `more` for Chat, Tasks and Yours so older links continue to work.

Everything in the registry is plain code and deterministic. An AI may suggest a shortcut, but never decides
categories, routes, visibility or order.

## The fifteen rules

1. **Three taps.** Reach a listed feature in at most three taps from Chat. *Checked.*
2. **Three primary destinations** in fixed order are Chat, Tasks and Yours. *Checked.*
3. **One home per feature.** *Checked for placement.*
   - **Chat** is Main. It starts the day with a card, and shows the helpers it has set to work.
   - **Tasks** is everything that needs Dan or is under way, with Notifications, Reply Desk and Approvals.
   - **Yours** is Your day, Money, Saved and memory, and Goals and routines. Every group is open.
   - **Apps and skills** (top right on every tab) is what DanDroid can reach and what it knows how to do. Connected apps,
     Skills and Tools open from it.
   - **Settings** (top right on every tab) is one page, in four groups, each row showing its current value. No "Advanced".
4. **Progressive disclosure.** Screens show the common thing first; details and rare options sit one tap deeper
   (a section, a "More options" row, a detail screen), never on the first screen. Example: Settings → AI →
   Optional features shows six groups with "Off" or "2 of 5 on"; the switches open on tap.
5. **Shared components.** Use `TabHeader` for the three tabs and `ScreenHeader` for every other screen (nav/header.tsx), `SignRow` for destination
   rows, `PrimaryNav` for the bottom bar and `MoreScreen` for Yours. Don't hand-draw new versions.
   *Checked for the bottom bar.*
6. **Universal search** in Yours finds features, bots and saved links and documents.
   Search words in the registry cover the words Dan would use ("remind", "bills", "text size"). *Checked.*
7. **Canonical destinations.** Each feature has one route, owned by one registry entry. Shortcuts link to it;
   they never copy it. *Checked (no duplicate routes, owners or link prefixes).*
8. **Predictable.** The same tap does the same thing everywhere. Tapping the tab you're on does nothing; the
   bottom bar never changes order; switched-off features disappear rather than break.
9. **State preservation.** Coming back to a screen (Back, or switching tabs) puts it where it was scrolled to.
   Yours and Apps and skills also keep their search text. *Checked.*
10. **Consistent Back.** On-screen Back, the phone gesture and browser Back return one screen at a time.
    Tasks and Yours swap in place. Back from either returns to Chat. Choosing a chat replaces the list.
    Settings and Apps and skills go back to the tab they were opened from. Opening Main always returns to the root, including from notifications. The root has no Back arrow and
    phone Back leaves the app. A talk with Main happens in its chat, and ending it leaves you there. *Checked.*
11. **48dp touch targets.** Every control is at least 3rem (48dp) in both directions. *Checked for navigation
    controls.*
12. **Contextual shortcuts.** A screen may link to related features (Today links to Tracker, Journeys, Weather),
    always through the registry route.
13. **Clear labels.** Sentence case, plain words, no developer terms; every icon has a visible word or an
    accessible name. *Checked (jargon list, aria-labels on icon buttons).*
14. **Minimal friction.** No confirmation for safe navigation; confirm only what's risky (sending, paying,
    deleting), as PRODUCT.md requires.
15. **Visual hierarchy.** One clear title per screen; yellow only for DanDroid and what needs you
    (DESIGN.md); the most urgent thing first.

## Deep links

Notification taps, the Android app and in-app links all go through `parseLink()` in the registry:

| Link | Opens |
|---|---|
| `feature:<id>` | Any registered feature, e.g. `feature:tracker` (`feature:for-you`, its old name, opens Tasks) |
| `settings:<page>` | A settings page by name, e.g. `settings:phone`, `settings:routines-alerts` |
| `briefing:<id>`, `audio:<id>` | Morning Brief (a briefing, or its audio) |
| `call:<id>` | A call |
| `replydesk:<id>`, `payday:<id>`, `journey:<key>` | That item |
| `improve:`, `jobs:`, `weather:`, `places:`, `resources:`, `goals:`, `automations`, `approvals`, `tasks` | That screen |

The navigation test scans `engine/src` and the Android code for every link they send and fails if one doesn't
resolve.

## Automatic checks (`engine/test/navigation.test.mjs`)

Duplicate IDs, routes, owners and link prefixes · unregistered screens and settings pages · unreachable screens
(no parent, missing placement, more than three taps) · broken deep links · wrong tab count or order ·
hand-drawn bottom bar · jargon in labels · icon buttons without an accessible name · navigation touch targets
under 48dp · Yours keeps its state and survives missing storage · hard-coded Back · tabs that don't swap in place
or lose the bottom bar · screens that don't remember their scroll.

`engine/test/settings-switches.test.mjs` keeps Settings → AI → Optional features tidy: every switch in exactly one
plain group (a new one shows under Other, never hidden), and no developer terms in what people read.

## Manual checklist (every release)

These can't be checked by a test. Tick them on the phone before saying a release is ready.

- [ ] Open Main with no Back arrow. Check Chats and bots, switching bots, earlier chats and Speak. Back from another
      bot returns to Main. Back there leaves the app.
- [ ] The day card shows once a day in Main's chat. Start hands a suggestion to Main; Discard removes it.
- [ ] Switch between Tasks and Yours. Check the lit tab, scroll restoration and Back to Chat. The Tasks badge counts
      cards, pending replies and tasks needing attention, not notifications.
- [ ] Open Apps and skills and Settings from each tab. Back returns to that tab.
- [ ] Tap +. Check Camera, Photos, Files, Apps and Skills. Picking an app or skill only starts your message.
- [ ] Search Yours for "remind", "bills", a bot and a saved link. Check search survives a return.
- [ ] **Notification taps:** a Morning Brief, Reply Desk and a "phone permission" notification each open the right
      screen.
- [ ] **Share sheet:** sharing a link from another app to DanDroid asks which bot and opens that chat with it.
- [ ] **Text size:** at Huge and 320px, the top bar, bottom bar and Yours rows still fit without overlapping.
- [ ] **Dark mode:** the header, bottom bar and Yours rows read clearly.
- [ ] **TalkBack (spot check):** the bottom bar, top-bar buttons and Yours rows read sensible names.
- [ ] **Tablet or wide window (if available):** the chat list sits beside Main by default.
- [ ] Check the keyboard, composer and bar on a phone, then live updates in remote mode.
