# Pinned core memory (`features.memory.lettaCoreBlock`)

**What it does:** a small block sent with every message, with four parts:
- about you
- active projects
- open loops
- recent decisions

Each part holds at most 600 characters. You edit it in Settings → Memory. Bots edit it with `core_memory_update` (replace a part, add a line, or remove lines).

**Cap:**
- With layered memory on, the pinned block and the saved notes share one hard cap of 500 tokens.
- Alone, the pinned block is still capped at 500 tokens and is added before your usual notes.

**Plan name:** Letta "core memory". The concept only; Letta itself isn't used.

**Rollback:** switch off. The block is no longer sent and the tool disappears. `mem-core.json` can be deleted.
