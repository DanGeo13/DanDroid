# Frollo transaction import

Backend foundation for the free export-email workflow. This does not yet automate Frollo, read email, show transaction screens, adjust savings goals or enable a schedule.

## Authenticated endpoints

- POST /api/payday/transactions/import with JSON { csv: string, commit?: boolean }. Default is a preview with no writes. Set commit to true to persist after validation. Response reports added, updated and unchanged records.
- GET /api/payday/transactions/summary returns counts, date range and classified totals, with pending, excluded and unclassified transfer data separated. Totals cover the entire imported history, not a monthly budget or balance.

CSV limits: 10 MB and 50,000 rows per import. Only AUD is accepted. Fields use standard CSV escaping; BOM and Windows newlines are accepted. Every row is validated before any writes. Account numbers become hashes scoped by provider; raw account numbers and full CSVs are not persisted. Other transaction descriptions and account labels remain personal financial information in the existing local app store.

Records are keyed by provider/account plus Frollo transaction ID. Identical reimports do not add duplicates; changes update the same record. A narrower export does not delete older records. Conflicting duplicate IDs in one file reject the whole import. Pending records without a posted date do not count in settled totals.

A transfer label alone cannot identify own-account movements. All transfer-labelled amounts remain unclassified, rather than being treated as spending or income. No balance or scheduled-payment status is inferred from transaction history.

## Remaining work

1. Phone-side preview/import and transaction review screen.
2. Own-account transfer matching with review for ambiguous matches; spending and income classification, refunds and reversals.
3. Authorised export-email ingestion, sender/attachment verification and processed-message tracking. The mailbox receiving exports must be connected to DanDroid; ChatGPT mailbox access is separate.
4. Test Frollo accessibility on the actual phone, then add export navigation, unlock handoff, completion checks and bounded retries. Do not schedule unattended exports until tested.
5. Bill change detection and reviewable savings recalculation, with alerts under existing notification rules.

Tests use fictional bank accounts and transactions. Never commit real exports or generated ledgers to GitHub.
