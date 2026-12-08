# Historical transfer import

This is a history-only utility in **Settings → Data import → Historical transfer
import**. It records past movements, including certificates missing from the legacy
export or the current application. Existing certificates provide optional links.
It does not run the live transfer workflow or alter present ownership.

## File format

Download the blank Excel or CSV template from the utility. For Excel, only the
**Transfers** worksheet is read. The supplied workbook's eight columns stay in
their revised order:

| Column | Heading | Required |
| --- | --- | --- |
| A | legacy_transfer_id | Yes; stable unique ID for each row |
| B | Recipient Name | Optional; retained as supplied, otherwise uses linked shareholder name |
| C | recipient_certificate_id | Yes |
| D | transfer_date | Yes; YYYY-MM-DD or an Excel date |
| E | quantity | Yes; positive, up to two decimal places |
| F | Source Name | Optional; retained as supplied, otherwise uses linked shareholder name |
| G | Source Certificate ID | Yes |
| H | Class | Optional; Common or Preferred; retained even without linked certificates |
| I–K | historical_price_per_share, lookup_certificate_id, lookup_status | Ignored; not imported |
| L | evidence_reference | Optional |
| M | transfer_group_id | Optional |
| N | reason | Optional |

The user confirmed that both source and recipient certificate IDs are needed.
The revised A–H layout contains the source certificate ID at G. The utility
matches headings, not fixed positions, and continues to accept the older layout
with source_certificate_id at I. It never guesses the source certificate
from a name. `Source Name` and the earlier `Sender Name` are both supported.
Names and other text are not used as certificate identifiers.

A supplied Class is authoritative historical evidence, independent of current
certificate classes. It is normalized to Common or Preferred without comparing
it to today's ledger. Blank Class keeps the former behavior: use a linked
certificate's class when determinable, otherwise Unknown. Older worksheets with
`reason` at H remain supported by heading; that text is not treated as Class.

Use one row per source-to-recipient movement. A transfer to several recipients
requires several unique row IDs; an optional group ID can associate the rows.
Several source certificates may link to the same recipient certificate.
Other worksheets, including Transfer_Allocations and lookup sheets, are ignored.
Formulas are not executed. Replace formulas in imported fields with plain values.
The file must be at most 5 MB with at most 5,000 populated transfer rows.

## Review and commit

1. Select one XLSX or UTF-8 CSV file. Confirm the applicable data boundary.
2. Stage and review; this saves a review run, not transfer records.
3. Review warnings and rejected rows, with exact row/field/value explanations.
4. Correct the file and restage, or explicitly accept importing valid rows only.
5. Confirm the commit in the dialog. A selected commit is atomic.

**Blocking row issues:** missing required values, invalid dates or quantities,
identical source/recipient IDs, unsafe/formula/overlong input, or conflicting reuse
of a unique row ID. Required certificate IDs are text identifiers; the referenced
certificates do **not** have to exist in the application.

There are no name, class, share-total, chronology, coverage or movement
cross-reference comparisons. No reason, evidence text, historical price,
allocation worksheet or complete reconciliation is required.
Duplicate protection uses the stable row ID; use the same ID when resubmitting
the same row. Distinct IDs are treated as distinct historical evidence.

**Links are optional:** retain supplied names and certificate IDs even when one
or both certificates are missing. Exact existing certificate IDs can attach the
known side to its shareholder, but names are never used to guess a link or create
shareholders/certificates. Missing sides stay unlinked. A share class that cannot
be established is shown as Unknown rather than invented.

Exact repeat rows are skipped. The same ID with different details is never
overwritten. Corrected rejected rows may be imported in a later batch.
If target records changed after staging, restage to review the updated results.
Reviewed/rejected rows can be downloaded as CSV for correction.

## Where records appear

- **Transfer History:** the original unified list and detail page, with imported
  history labeled alongside application transfers. There is no separate historical section.
- **Shareholder Events/history:** the original transfer history and import audit entry only
  for sides linked through an existing certificate. An unlinked side does not
  appear under a shareholder inferred from its name.
- **Settings → Audit log:** the import entries, categorized as transfers.
- **Reports:** no separate historical-transfer panel; use the unified Transfer History list.

Historical transfer dates and actual import operator/time are displayed separately.
The original `share_transfers` table stores supplied legacy certificate IDs
and nullable links to current certificates and shareholders. The unified history
list labels imported records as Linked, Partially linked or Unlinked.
Fully unlinked records still produce a company-wide audit event, without a fake
shareholder or a fabricated shareholder event.
It does not pretend the import operator performed or approved the old transaction.

## Ledger isolation

All completed transfer records are held in **`share_transfers`**. `record_kind`
distinguishes authoritative `ledger` transactions from `imported` historical evidence.
Imported rows keep their legacy ID, import run, source filename, employee
attribution, optional links, reason, evidence and grouping in that same table.
There is no second historical transfer table.

Live records still require existing linked certificates, distinct existing
shareholders, a known class and a unique recipient certificate. Database checks,
foreign keys and a ledger-only unique index preserve these safeguards while
allowing unlinked or repeated-recipient historical evidence.

The importer writes only `imported` rows in the original table, staging/run
state and audit entries. It does not call the live-transfer execution workflow.
It never changes shareholders, current holdings, certificate quantities/statuses,
certificate counters, historical PDFs, approvals or email queues.
Existing balance and transaction reports remain ledger-based and intentionally
do not count this evidence again. Use the new historical report to report on it.
There is no general history editor or deletion utility in this release.

## Environment and release

Real files may be staged only by the approved Azure-hosted application using its
existing Entra/Admin Console Read / Write access and SharePoint storage.
There is no additional import role. Read Only users can read stored history and
download templates. Existing environment/pause safeguards remain in force.

Original Azure uploads are retained privately in SharePoint and verified by
SHA-256 before commit. File bytes are never stored in PostgreSQL.
Replit development uses synthetic data only.

The Azure release includes the original history-table migrations followed by
the consolidation migration:
`lib/db/migrations/20261202120000_historical_transfers.sql` and
`lib/db/migrations/20261202160000_unlinked_historical_transfers.sql`, followed by
`lib/db/migrations/20261202170000_unified_transfer_history.sql`.
The consolidation preserves original ledger fields, adds conditional safeguards,
moves all historical evidence with the same IDs and timestamps, verifies all
source fields, then drops the retired history-only table. Any collision or
verification failure aborts the migration transaction. No balances or
certificates are recalculated. IT must review and apply pending migrations in order
through the existing Azure release process described
in `docs/azure-schema-migrations.md`, and deploy the updated API and web code.
This build does **not** authorize applying a production migration, deploying,
resetting existing data or importing production records.

The history schema was updated only in Replit development; no attached
records were imported. Older uncommitted review runs must be restaged under
the new rules; existing committed history remains readable.
Regression fixtures run against a private disposable
PostgreSQL cluster, never the application or Azure database:

```sh
pnpm --filter @workspace/db test:history-import
```
