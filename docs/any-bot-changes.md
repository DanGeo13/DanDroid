# Any bot can change DanDroid (with your approval)

Before this, only Maus or the Improver could install skills, edit bots or ask for new features. Other bots said "I can't do that here".

Now **every bot** can do these when you ask, in any chat:

| You say | Tool the bot uses | Approval card? |
|---|---|---|
| "Check for updates" | `app_update` | No (just looks) |
| "Install the update" | `app_update install=true` | **Yes** – installs after the reply, when nothing else is running |
| "Install the skills from github.com/owner/repo" or `/skill-name` that isn't installed | `skill_repo_list` then `skill_install` | **Yes** – always, because skills are instructions written by someone else |
| "Change this bot / make a new bot / save this as a skill" | `bot_edit`, `skill_save` | **Yes** |
| "Add a tool / feature to DanDroid" | `improve_build` (code request) | **Yes** |

Rules that stay the same:
- Every change shows an approval card, even for bots set to "auto".
- Updates only install if they were signed and released on GitHub after you approved them.
- The Improver keeps its own housekeeping tools (withdrawing ideas, routine admin).
- Skills made for coding tools (for example ones that set up a git repo) can be installed, but the bot will say they need a code project to run.
