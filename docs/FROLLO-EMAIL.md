# Frollo export email ingestion (draft)

Builds on the CSV importer. Configuration lives locally, not in the repository. Disabled by default. Uses the existing Composio Gmail connection; no new provider or API subscription is added. Existing provider quotas still apply.

Authenticated API:

- GET /api/payday/transactions/email: setup, processed count, last check and generic error status.
- PUT /api/payday/transactions/email: {accountId, mailbox, sender?, enabled}. The default sender is no-reply@frollo.com.au, confirmed from the export email. Verifies the active connection and Gmail profile against the exact mailbox. Sender must be the original Frollo address on frollo.com.au or frollo.us (including subdomains). Other legitimate sender domains require review before support is added.
- POST /api/payday/transactions/email/check: bounded check now. When enabled, the engine also checks hourly while running. No checks occur without configuration. No messages are sent, marked read, archived or deleted.

Searches original-sender CSV messages from the past 30 days, up to 5 pages of 20. Requires full MIME headers, exact From address, first Gmail Authentication-Results with matching DMARC pass, valid internalDate and one transactions_YYYYMMDD.csv MIME attachment. Imports only validated CSVs. Attachment download supports inline base64url or provider-returned HTTPS storage URLs on selected hosts, with redirects rejected, timeout and size limits. Links in email bodies are never followed.

Records successful message identities only after import. Retrying after an interrupted checkpoint is safe because CSV imports are idempotent. Each transaction stores its source email timestamp, preventing a late older export from overwriting newer imported values. The account ID scopes processed-message identities.

## Still required before rollout

Tracker → Imports provides mailbox connection selection, an email address field, sender, an opt-in hourly switch, Save settings, Check emails now, Refresh status and Stop email checks. Stop works even after the Gmail connection is revoked. Selecting a connection does not enable anything until settings are saved. Unsaved changes disable Check emails now. Verify the Composio MIME/profile/attachment response shapes, and a real message in the intended mailbox. Unsupported responses stop with an error; do not infer success from a successful Gmail connection.

Test on the phone before enabling periodic checks. The hourly timer needs DanDroid's engine to be running; it is not a guaranteed Android wake alarm. Frollo export-screen automation and unlock handoff remain separate, unverified work. This feature consumes export emails; it does not request new exports.

No user mailbox addresses or actual bank exports are committed. Integration tests use fictional mailbox data and a fake provider. No live mailbox configuration or production activation is performed by this PR.

## Mailbox setup diagnostics

The Gmail selector now displays the address returned by the connected account's profile. Profile identity accepts recognised email fields in bounded data/profile/user/response wrappers, and rejects missing or conflicting identities. An actual mismatch names both the connected mailbox and the requested export mailbox. Save feedback appears beside the form actions and scrolls into view, rather than being hidden above the current viewport.

The verified mailbox connection list is exposed at GET /api/payday/transactions/email/connections. Profile failures remain visible per connection. A connection alias is never used as identity.

## Export response compatibility and errors

Search results, full-message responses and attachment results accept bounded response_data/data/response/message envelopes. Email-body strings are never parsed as provider JSON. Sender authentication, exact sender checks, attachment validation and CSV validation remain enforced.

Checks now report the failing step (mailbox verification, search, reading the message, sender authentication, timestamp, locating/downloading the attachment, CSV validation or checkpointing). Only fixed application diagnostics are displayed. Raw connector exceptions are replaced with a generic step-specific message because they can contain credentials, signed download links or private email contents.

Integration tests exercise wrapped responses across the entire import flow, sender rejection, CSV rejection, retry and provider-error redaction. This improves known compatibility gaps; live provider responses must still be verified on the phone.

## Timestamp compatibility (0.17.11)

Export ordering accepts Gmail internalDate/internal_date in milliseconds, connector messageTimestamp/message_timestamp in explicit-zone ISO format, and connector Unix seconds or milliseconds. The full message takes precedence; its matching search result is a fallback. Sender-authored Date headers and the current clock are never substituted. Missing/invalid timestamps still reject the import before any ledger write. Tests cover connector ISO timestamps, metadata fallback and late older exports retaining newer values.
