# On-phone AI model (Phase 6)

DanDroid can run a free, private AI model **on the phone itself**. Nothing you ask it leaves the phone, and it works offline.

## Using it
Settings → AI → **On-phone AI model**, or ask any bot ("download the fast local model and use it").

1. **Download** a model, on Wi-Fi:

   | Model | Download | Phone memory | Good for |
   |---|---|---|---|
   | Qwen3 1.7B (fast) — recommended | 1.8 GB | 6 GB+ | Quick answers, summaries |
   | Qwen3 4B (smarter) | 2.5 GB | 8 GB+ | Better reasoning and tool use; slower |
   | Gemma 3 4B | 2.5 GB | 8 GB+ | Writing |
   | Qwen3 0.6B (tiny) | 0.6 GB | 4 GB+ | Very fast, basic only |
   | Gemma 4 E4B abliterated (uncensored) | 5.3 GB | 12 GB+ | Answers what cloud models refuse; the Phase 9 coding fallback |
   | Qwen3.5 4B abliterated (uncensored) | 2.7 GB | 8 GB+ | The same, smaller and quicker |
   | Qwen3 0.6B heretic (uncensored, tiny) | 0.6 GB | 4 GB+ | The same, very fast, basic only |

   **Abliterated models** are community builds (huihui-ai, DavidAU; quantised by mradermacher) of the official models with
   their refusal behaviour removed. They answer things Claude or ChatGPT turn down, so they suit the Phase 9 plan's
   "fall back to the phone when a cloud model refuses". Concerns: they're not from Google or Alibaba; they have no
   built-in guardrails, so check what they say; they're a little less accurate than the originals; and what they write
   is your responsibility. Like every model here they run only on the phone, and model files are data, not programs.

   Any other `.gguf` file can be added by pasting a Hugging Face or GitHub link.

   **Already have the file?** Download it on a computer, copy the `.gguf` to the phone (e.g. into Downloads over USB),
   then tap **Load a model file from this phone** and pick it. DanDroid copies it into its own storage (so it needs that
   much free space; delete the original afterwards). Only real GGUF files are accepted. Keep the file's original name and
   it shows up as that model in the list above.
2. **Use this model.** It loads in about 10–60 seconds. Then it's the **"On this phone"** provider: pick it for a bot, or put it in the fallback order.
3. **Stop** it when you don't need it, to free the memory. If it was running, it starts again after DanDroid restarts or updates.

## How it works
- The app includes llama.cpp's `llama-server`. It's built by `scripts/build-llama.sh`, pinned to tag b12800 / commit `47d6192`, MIT licence, as `libllamaserver.so`.
- It runs as a child process listening on **127.0.0.1:8740 only**, so nothing else can reach it. It speaks the OpenAI chat API, so the engine's existing "Local" provider uses it unchanged.
- Model files live in the app's private storage (`files/models`). Downloads:
  - resume if interrupted
  - only come from Hugging Face (and its CDN) or GitHub, over https, including redirects (Dan allowed Hugging Face on 3 Dec 2026)
  - are kept only if the file really is a GGUF model
- If the runner crashes, it restarts up to 3 times, then shows the error.
- Bots manage it with the `local_model` tool: status, download, start, stop and delete.

## Needs
- **An app update (APK 0.18.0).** Older apps show "Update the DanDroid app to get the on-phone model."
- Enough memory: about 1.5× the file size, while the model is running.

## Rollback
Stop the model, or delete the files. Switching a bot back to Claude or ChatGPT never touches the model. Reverting the PR removes the runner. Settings for other providers are unchanged, except that **"Local / custom model" is renamed "On this phone"** once you start a model. To use a PC or Ollama server too, add it as its own endpoint.
