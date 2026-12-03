# Layered memory (`features.memory.eidetic`)

**What it does:** sends a small memory block (at most 500 tokens) with each message, instead of all your notes (up to about 2,500 tokens before). Bots get three new tools:
- `memory_recall`: quick search
- `memory_deep`: deep search across notes, day summaries, their own past chats and connections
- `memory_link`: record connections

`memory_save` gains an optional `kind` (open-loop, decision, project, …) so the most useful notes go in the block first. The clock moves to the end of the instructions so Claude's prompt cache can reuse the rest (with `compress.layerCache` on).

Architecture and layers: [docs/memory/architecture.md](../memory/architecture.md).

**Screen:** Settings → Memory → Layered memory shows the switch, what's sent with every message and its size, search (Search / Deep), and connections.

**Limits:**
- Search matches words (BM25), not meaning. "car" won't find "Corolla" unless the note says car.
- Connections found in notes use simple English patterns.
- Day scenes are the first lines you typed, not an AI summary.

**Plan name:** Eidetic (SQLite, five layers). Rebuilt natively, because SQLite isn't available in the phone's runtime.

**Rollback:** switch off. The old notes go back into every message, the tools disappear, and the instructions are byte-identical to before. `mem-kinds.json` and `mem-scenes.json` can be deleted.
