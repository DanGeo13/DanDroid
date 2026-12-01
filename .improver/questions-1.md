# Questions before I can build the engine release gate

The request needs changes in places I'm not allowed to edit. I've made no changes.

1. The gate lives in `.github/workflows/release.yml` and a new release-gate script (likely under `scripts/`). My rules forbid changing `.github/` and `scripts/`. Can I make an exception for `.github/workflows/release.yml` and one new file, `scripts/release-gate.mjs`?
   Suggested default: yes, for those two paths only. Nothing else in `.github/`, `scripts/` or `android/` changes.

2. If not, should I do only the part that fits my rules? That is the status labels in `engine/src`, the label tests in `engine/test`, and docs. A `docs/RELEASING.md` rewrite also sits outside my allowed paths (`engine/src`, `engine/test`, `ui/src`, `ui/public`).
   Suggested default: no. A label-only change would not give the "no publish without approval" guarantee, so I'd rather wait for question 1.

3. May I write `docs/RELEASING.md` (the rewrite and the "Who can change the update channel" list)?
   Suggested default: yes.

4. Where should `release-gate.test.mjs` go? The request names no folder, and my rules only allow `engine/test`.
   Suggested default: `engine/test/release-gate.test.mjs`, importing the gate logic from `scripts/release-gate.mjs`.
