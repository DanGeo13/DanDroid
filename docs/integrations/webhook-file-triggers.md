# Webhook and new-file triggers (part of `features.proactive.codo`)

Workflows can now start from two more things. Both only work while the guard-rail switch is on, and every step then goes through the guard rails.

## Webhook

- Workflow trigger `{ "type": "webhook", "match": {} }`.
- Goals → (workflow) → `GET /api/goals/:id/hook` gives the address `/api/hooks/<id>` and a secret. `?rotate=1` makes a new secret and the old one stops working.
- The caller sends `POST /api/hooks/<id>` with the secret in the header `x-dandroid-hook` (or `?key=`) and a JSON body. Steps read it as `{{trigger.webhook.<field>}}`.
- Refused with a plain 404 if any of these is true: the switch is off, the workflow is off, it isn't a webhook workflow, or the secret is wrong. A wrong secret looks the same as no workflow.
- At most 30 calls an hour per workflow (429 after that).
- The body is cleaned: at most 20 fields, 3 levels deep, strings cut to 2,000 characters. Nothing in it is ever run as code.
- It's reachable only where DanDroid is reachable: the phone itself, your relay or your own network. Nothing new is opened to the internet.

## New file

- Workflow trigger `{ "type": "file", "match": { "nameHas": ["receipt"], "typeHas": ["pdf"] } }`. Both lists are optional, but at least one is needed. If both are given, both must match.
- Fires when you add or share a file to DanDroid (chat attachments, Files, Share to DanDroid).
- Steps read `{{trigger.fileName}}`, `{{trigger.fileType}}`, `{{trigger.fileId}}`, `{{trigger.size}}`.
- It never scans your phone's storage.

## IMAP: not built

Gmail is already covered through Composio (the `email` trigger). A plain IMAP watcher would mean storing a mail password, which DanDroid never does.

**Code:**
- `handleWebhook`, `hookFor` and `handleFile` in `engine/src/workflow/triggerManager.ts`
- routes in `server.ts`
- trigger types in `workflow/types.ts` and `validator.ts`

The AI only hears about the new triggers when the switch is on (`promptBuilder.ts`), so with it off the authoring prompt is unchanged.

**Rollback:** switch off. Webhooks answer 404, and files no longer start workflows. Delete `wf-hooks.json` to forget the secrets.
