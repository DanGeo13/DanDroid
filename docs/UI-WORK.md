# UI work

Read before changing any screen. The look is in [DESIGN.md](../DESIGN.md) and the navigation rules in
[NAVIGATION_RULES.md](../NAVIGATION_RULES.md).

- Use the Impeccable skill (`.claude/skills/impeccable`) for any UI change. Screens are Operate mode: clear,
  consistent and fast to use beat expression.
- Read `.claude/skills/impeccable/reference/craft-floor.md` before editing UI.
- The Impeccable detector hook is on (`.claude/settings.json`, `.impeccable/config.json`). It checks UI files after
  each edit. Fix what it finds; don't silence it without a reason you can name.
- Every screen goes in the registry (`ui/src/nav/registry.ts`). Use the shared pieces in `ui/src/nav/`
  (`TabHeader`, `ScreenHeader`, `PrimaryNav`, `MoreScreen`) and `SignRow` instead of drawing new ones.
- Run `node --test engine/test/navigation.test.mjs` after any navigation change, and the full suite before a PR.
