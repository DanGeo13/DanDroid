# Screen Helper (Chrome extension)

Press **⌘ ⇧ Y** in Chrome and a side panel opens. AI looks at the current tab and answers the
questions on it: multiple choice, short answers, and putting things in the right order. Ask
follow-ups underneath. It only sees the visible part of the current Chrome tab.

## Works with any of these API keys

Paste a key and the extension recognises the company and picks a model that can read images:

| Key starts with | Company | Model it picks first |
|---|---|---|
| `gsk_` | Groq | `qwen/qwen3.8-27b` |
| `xai-` | Grok (xAI) | newest Grok that reads images |
| `AIza` | Gemini | `gemini-flash-latest` |
| `sk-or-` | OpenRouter | newest Gemini Flash |
| `sk-ant-` | Claude | `claude-opus-5-5` |
| `sk-` | OpenAI | newest GPT |

If a model can't read the screenshot, it switches to one that can and tells you.

## Install (once)

1. Download https://github.com/DanGeo13/MausDroid/archive/refs/heads/claude/busy-dirac-feib75.zip and unzip it.
2. In Chrome, go to `chrome://extensions` and turn on **Developer mode** (top right).
3. Click **Remove** on any older Screen Helper.
4. Click **Load unpacked** and choose the `screen-helper/extension` folder. The panel should say
   **v0.8.0** at the top.
5. Pin it: click the puzzle-piece icon in the toolbar, then the pin next to **Screen Helper**.
6. Open the panel, click **API key**, paste your key, and click **Save**. The key is stored on this
   computer only, in Chrome's extension storage.

## Use it

- Switch to the tab with your questions, then press **⌘ ⇧ Y** (or click the toolbar icon).
- Moved to a new question? Click **Look at this tab**.
- **Model** menu: the list comes from your account. Models marked 👁 can read images. Your choice is
  remembered for each company.
- To change the shortcut, go to `chrome://extensions/shortcuts`.

## Change the instructions

Edit `extension/prompt.js`, then click the reload icon on Screen Helper in `chrome://extensions`.
