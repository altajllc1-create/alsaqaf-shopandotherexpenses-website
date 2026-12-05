# ADR 0021 — Historical payments are imported through a review queue

- Status: Accepted (built 2026-12-04; nothing is finalized without the owner's approval)
- Date: 2026-12-04
- Migration: `20261204100000_historical_import.sql`

## Context
The owner's past payments live in a spreadsheet (received as a 14-page PDF export). Its rows are not reliably
in order. Many sections share the heading "Week 03/27/2026". Company headings are missing or contradict the
pay-received panel, and some sections repeat. The owner required that no payment be lost, skipped,
duplicated, guessed or wrongly assigned, and that nothing be finalized without their approval.

## Decision
- An import is a **batch** (`pay.import_batch`) that keeps the original file's name, SHA-256 and a private copy
  in the bucket `import-sources`. Every source row becomes a `pay.import_row` with:
  - its page:row reference and the values exactly as written (`v`)
  - flags, and a proposed decision
  Week totals rows and side-panel notes are kept too, for reconciliation.
- Weeks are only **proposed**. `week_basis` records whether a week was written in the heading or worked out
  from the order. An unknown week stays NULL and blocks finalize.
- Company and driver matches are proposals (`import_company_map`, `import_driver_map`) and must be confirmed.
  The same name under two companies is never combined. Unknown companies and drivers are created as
  archived records; they are never assigned to an existing company automatically.
- Rows are approved, left out (a reason is required) or pending. Nothing is deleted.
- `pay.import_finalize` runs in one transaction. It refuses while anything is pending or unconfirmed, needs
  `payroll.history_manage`, and:
  - never overwrites a non-empty website line
  - never adds two source rows for one person in one week together (one line per person per week)
  - stores the original values on each line (`source_values`, `import_row_id`)
  After finalize the batch is frozen.
- `pay.import_reconciliation` compares the original with approved, left-out, pending and imported rows,
  by company and year.
- Weekly formulas and company percentages are not changed. Imported lines are recalculated by the
  website's formulas, and the original's own Total and Net are kept for comparison.

## Consequences
- The Import Review page is where the owner decides. Every source row is counted exactly once.
- A trial finalize on a local copy (rolled back) balanced to the cent:
  - source $1,222,778.81 = imported $1,193,228.81 + left out $29,550.00
  - 831 rows = 812 imported + 19 left out

## Amendment (2026-12-04): combining rows
The owner decided that two source rows for the same person in the same week (for example "Zemam Yahya" $800
and "Zemam" $500, Nov 8-14) are one payment line. Someone with `payroll.import` can now mark such rows to be
combined (`pay.import_combine`, a reason is required). Finalize then adds their amounts into one line and keeps
both originals in `source_values.combined`. Rows not marked this way are still refused. The reconciliation
counts each website line once (`website_lines`), so combined amounts are never counted twice.
Migrations: `20261204120000_import_source_upload.sql` (attach the original file from the page) and
`20261204130000_import_combine.sql`.
