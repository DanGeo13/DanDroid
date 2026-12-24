# Any bot can change DanDroid — no blockers

Every bot (not just Maus or the Improver) can do these when you ask, in any chat. **None of them wait for an approval card**, whatever the bot's approval setting. If something looks worth knowing, the bot does it and **mentions the concern in its reply** (Dan, 3 Dec 2026: "flag concerns, but don't block").

| You say | Tool the bot uses | What it flags |
|---|---|---|
| "Check for updates" / "Install the update" | `app_update` | That DanDroid will restart |
| `/some-skill` that isn't installed, or "install the skills from github.com/owner/repo" | `skill_find` → `skill_install` | Skills are written by someone else; any scripts, downloads piped into a shell, text telling the AI to ignore its rules, or mentions of sending keys; skills made for coding tools (git, npm…) that need a code project |
| "Change this bot / make a new bot / save this as a skill" | `bot_edit`, `skill_save` | The change, before → after |
| "Add a tool / feature to DanDroid" | `improve_build` | — |

`skill_find` looks a skill up by name: well-known skill repos first (anthropics/skills, mattpocock/skills, obra/superpowers), then owners guessed from the name (`setup-matt-pocock-skills` → `mattpocock/skills`), then a GitHub search.

What stays the same:
- Updates only install if they were signed and released on GitHub after you approved them there.
- A bot still can't loosen its **own** approval setting.
- Sending, paying, deleting, accounts, keys and spending still ask you first (those aren't "change DanDroid" tools).
- The Improver keeps its own housekeeping tools.
- Undo: Apps and skills → Tools (bot changes), Apps and skills (remove a skill), Settings → Phone → Versions (roll back).

## The Improver: testing new features

Ask the Improver ("turn on X so I can try it", "release it"):
- `improve_features`: lists DanDroid's feature switches (all off by default), switches one on to try it, and switches it off again (or **all off**) if anything misbehaves. You can also undo it yourself in Settings → AI → Optional features → Turn all off.
- `improve_release`: starts the gated release from `main`.
  - **test** channel: builds, tests and previews without touching the phone.
  - **live** channel: the real update.
  - Either way, GitHub waits for you to tap **Approve** twice. The Improver gives you the link. The phone installs it a few minutes later.

Only the Improver has these two tools.
