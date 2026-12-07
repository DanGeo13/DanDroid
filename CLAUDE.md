# DanDroid: notes for Claude

Read these before changing anything:

1. [AGENTS.md](AGENTS.md): the project, how to build and test it, the house rules and where work stopped.
2. [PRODUCT.md](PRODUCT.md): who DanDroid is for and what it must always do (approvals, privacy, text size, Back).
3. [DESIGN.md](DESIGN.md): the visual world ("The Terminal Sign"): colours, type, pictograms, components.
4. [NAVIGATION_RULES.md](NAVIGATION_RULES.md): the fifteen navigation rules, the feature registry, deep links and
   the manual release checklist.

## UI work

- Use the Impeccable skill (`.claude/skills/impeccable`) for any UI change. Screens are Operate mode: clear,
  consistent and fast to use beat expression.
- Read `.claude/skills/impeccable/reference/craft-floor.md` before editing UI.
- The Impeccable detector hook is on (`.claude/settings.json`, `.impeccable/config.json`). It checks UI files after
  each edit. Fix what it finds; don't silence it without a reason you can name.
- Every screen goes in the registry (`ui/src/nav/registry.ts`). Use the shared pieces in `ui/src/nav/`
  (`ScreenHeader`, `PrimaryNav`, `MoreScreen`) and `SignRow` instead of drawing new ones.
- Run `node --test engine/test/navigation.test.mjs` after any navigation change, and the full suite before a PR.

## House rules (short version; AGENTS.md has the full list)

- Dan is a beginner: plain language, outcome first, tell him what to do next.
- Never break existing features (the NO BREAK rule). Keep changes small, separate and reversible.
- New switches default off. No paid services, no placeholder controls.
- Never read, store, log or send passwords, codes, cookies or session tokens.
- Dan merges PRs and approves releases.
