# DanDroid computer companion

A backup for when a subscription can't run on the phone itself: your
phone's bots use **ChatGPT** (OpenAI's official program, Codex) on your computer — signed in with your own account, no API
keys — while the phone stays in charge (approvals, browser, connected apps). It runs in ChatGPT mode: it answers and uses
the phone's tools, but doesn't run commands or edit files. (Claude Code was removed in 0.17.87.)

1. Install and sign in to the program on your computer once:

   ```bash
   npm install -g @openai/codex
   ```

   then run `codex` once and choose to sign in with your ChatGPT account.
2. Put the computer on your Tailscale network (install Tailscale there).
3. Start the companion (keep the window open, or add it to start-up):

   ```bash
   node companion.mjs
   ```

4. It prints a pairing token. On the phone: **Settings → AI → ChatGPT**
   → **Options** → companion address
   `http://<computer-name>:8790` → paste the token → **Save options**.

The companion only answers requests carrying that token. Work happens in
`~/.mausdroid-companion/work` unless you set `MAUSDROID_WORKDIR`.
