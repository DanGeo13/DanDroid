# Shell output filters (`features.shell.snip`, `features.shell.rtk`): not built

The plan asked for snip / rtk to filter shell-command output before the AI sees it. DanDroid has **no shell-command tool** on the phone: bots act through DanDroid's own tools and connected apps. The subscription programs run their own shell, but that output stays inside those programs.

Both flags are listed and can't be turned on. If a shell tool is added later, this is where its output filter goes, with a no-op fallback when neither binary is present.
