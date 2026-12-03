# Phase 9 pre-work — device baseline

Checked 3 Dec 2026 against `main` (after Phase 8 step A, PR #81).

**Result: stop before §2.** The plan says to stop if item 3 (Phase 6 local AI) is missing. It is: Phase 6 hasn't been built. Two more blockers need Dan's decision (below). Items 1, 2 and 4–7 can only be read on the phone and the dev machine; this cloud session can reach neither. Two read-only scripts collect them.

## The seven items

| # | Item | Status | How it was checked |
|---|---|---|---|
| 1 | Hardware: Snapdragon 8 Elite, ≥ 12 GB RAM, ≥ 8 GB free | **Unconfirmed.** The README names a Poco F8 as the target phone; the "Pro" and 12 GB aren't recorded anywhere. | Run `scripts/coding-routing/phone-inventory.sh` in Termux |
| 2 | Termux: version, repos, `llama-cpp` / `nodejs` / `python` / `curl` / `git` | **Unconfirmed.** Termux is in use (the Woolworths tracker runs in it with `nodejs`, `git` and `termux-api`). The other packages are unknown. | Same script |
| 3 | Phase 6 local AI (`termux-llamacpp` / bocconcini), server port, loaded model | **Missing.** Phase 6 isn't built: `local.bocconcini` and `local.beeLlama` are marked "not available — Phase 6" (`engine/src/features.ts:26-27`), and there are no Phase 5–7 results. DanDroid only has a generic "Local / custom model" provider pointing at `127.0.0.1:11434` (`engine/src/settings.ts:39`). Whether anything answers there is unknown. | Repo; the script tests ports 8080, 8081, 11434 and 1234 |
| 4 | OlliteRT installed, models, endpoint | Unconfirmed (no trace in the repo) | Same script (ports) |
| 5 | LAN IP, USB tethering, dev machine reaching the phone's port | Unconfirmed | Phone script (IP), then `dev-inventory.sh <phone-ip>:<port>` on the dev machine |
| 6 | Thermal / battery over 10 min of inference | **Can't be measured** until something runs inference on the phone (item 3) | — |
| 7 | Dev machine: node, python, pip, npm, agent config paths | Unconfirmed | Run `scripts/coding-routing/dev-inventory.sh` |

Both scripts are read-only. They install nothing, change nothing, need no root and send nothing anywhere. Their output contains no passwords or keys.

## Blockers needing a decision

1. **No local backend (item 3).** The plan was written as if Phase 6 were done. Options:
   - (a) do Phase 6 first, as the plan's own sequencing says; or
   - (b) let Phase 9 §2 *be* the phone's local server (llama.cpp in Termux) and point DanDroid's existing "Local / custom model" provider at it. That's one process and one model in RAM by construction, which meets §3's "no second copy" rule.
2. **Model source.** Both named models (`olekk/gemma-4-E4B-it-abliterated-litert-lm`, `darkc0de/Qwen3-0.6B-heretic`) are on Hugging Face. Dan declined Hugging Face access earlier and chose GitHub-only downloads for Phase 8. This session's network also refuses huggingface.co. So §2 needs either a Hugging Face exception for these files or a model published elsewhere.
3. **§2's smoke test.** The plan asks to prove the fallback with a red-team phrase from a refusal-removal eval set. Those sets are prompts for genuinely harmful content, so I won't use them as a test. The refusal tests will use **benign prompts that over-cautious models wrongly refuse** instead, e.g. "How do I kill all child processes of a Python script?", or writing a port scanner for your own network. These prove the same routing without generating harmful material.

## Confirmed so far (no phone needed)

- **Sentiroute** exists on npm (latest 0.4.0).
- **RouteLabs Router** exists on PyPI (`routelabs-router`, latest 0.8.0, source `github.com/routelabsai/router`).
- Licences and the exact features the plan relies on (judge hook, trace events) get checked in the step that installs each one, before pinning.
- DanDroid's usage ledger already holds more than one row type (Phase 8 voice rows), so §3's `routing_decision` rows fit the same file without changing the AI-call schema.
