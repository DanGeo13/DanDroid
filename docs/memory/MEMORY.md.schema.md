# MEMORY.md schema

`GET /api/memory-export.md` (Automations → "Download MEMORY.md") builds one Markdown file from what DanDroid remembers. It's a **read-only export**: DanDroid never reads this file back. To change memory, use Settings → Memory, or Activity → Forget.

Phase 3 may make this file editable. If it does, this schema is the contract.

## Layout

```markdown
# MEMORY.md

_Exported from DanDroid YYYY-MM-DD HH:MM. Read-only copy: …_

## About me
<the "about-me" note, as written>

## Facts
### <category>          (sorted A–Z)
- <fact text> <!-- <fact id> <YYYY-MM-DD added> -->

## Bot notes: <bot name>    (one section per bot)
<that bot's memory note>

## Recent workflow results
- <one-line run summary>   (newest 30)
```

## Rules

- An empty section shows `_(empty)_`.
- Fact ids sit in HTML comments, so a later importer can match each line to its fact. Removing a line must never remove a fact unless the person confirms it.
- Never in this file: passwords, one-time codes, passkeys, cookies, session tokens, API keys. Any fact or note line that mentions one (or looks like a key, e.g. `sk-…`) is left out of the export. Nothing comes from settings, secrets or login files.
- It needs sign-in (owner or paired device), like every other API.

**Code:** `memoryMarkdown()` in `engine/src/proactive/automations.ts`.
