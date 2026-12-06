# Screen Helper (Chrome extension)

Press **⌘ ⇧ Y** in Chrome and a side panel opens. **Gemini** looks at the current tab and
answers the questions on it: multiple choice, short answers, and putting things in the right
order. Ask follow-ups underneath. It only sees the visible part of the current Chrome tab.

## Install (once)

1. Download https://github.com/DanGeo13/MausDroid/archive/refs/heads/claude/busy-dirac-feib75.zip and unzip it.
2. In Chrome, go to `chrome://extensions` and turn on **Developer mode** (top right).
3. If an older Screen Helper is there, click **Remove** on it. The new one is called
   **Screen Helper (Gemini)** and its panel says **Gemini v0.7.1** at the top.
4. Click **Load unpacked** and choose the `screen-helper/extension` folder.
5. Pin it: click the puzzle-piece icon in the toolbar, then the pin next to **Screen Helper**.
6. Get a free Gemini API key at https://aistudio.google.com/apikey (it starts with `AIza`).
7. Open the panel, click **API key**, paste it, and click **Save**. The key is stored on this
   computer only, in Chrome's extension storage.

## Use it

- Press **⌘ ⇧ Y** (or click the toolbar icon). It reads the tab straight away.
- Moved to a new question? Click **Look at this tab**.
- **Model** menu: the list comes from your Google account. `gemini-flash-latest` (recommended) is
  fast and always the newest Flash; `gemini-pro-latest` is more careful but slower, with lower free
  limits. "Lite" models are quickest. Your choice is remembered.
- To change the shortcut, go to `chrome://extensions/shortcuts`.

## Change the instructions

Edit `extension/prompt.js`, then click the reload icon on Screen Helper in `chrome://extensions`.
