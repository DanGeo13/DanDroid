# Markdown memory with history (`features.memory.gbrain`)

**What it does:** keeps `memory-mirror/MEMORY.md` (what DanDroid remembers, as Markdown). It also saves a dated copy in `memory-mirror/history/` whenever that changes. It checks every 10 minutes, or when you tap "Save a version now", and keeps the last 100 copies. Settings → Memory → History shows what changed in each version.

**Limits:**
- There's no Git on the phone. The copies are plain files you can put in Git on a computer.
- The mirror is read-only: editing it doesn't change memory.
- Secret-looking lines are never written (see [the schema](../memory/MEMORY.md.schema.md)).

**Plan name:** GBrain (Markdown-in-Git, with Postgres + pgvector on a desktop). This is the "lightweight adapter" the plan allows.

**Rollback:** switch off. Nothing new is written. Delete `memory-mirror/` to remove the copies.
