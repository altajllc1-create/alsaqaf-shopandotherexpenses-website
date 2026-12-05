# ADR 0022 — Year-End Tax Center: 1099-NEC preparation with encrypted TINs

- Status: Accepted (built 2026-12-04)
- Date: 2026-12-04
- Migration: `20261204110000_tax_center.sql`

## Context
The owner pays every driver through one company of their own (the payer). Trucking companies such as Movado
and Adani are customers, not payers. They need yearly totals, W-9 tracking and 1099-NEC forms, with
SSNs/EINs protected, and a clear line between *preparing* and *filing* a form.

## Decision
- **Permissions:**
  - `payroll.tax` covers profiles, W-9s, payments and preparing forms.
  - `payroll.tax_reveal` shows a full TIN, with a required reason that is audited.
  - `payroll.tax_finalize` covers finalizing and recording delivery and filing.
  - The administrator level gets all of them.
- **TIN encryption:**
  - TINs are encrypted with pgcrypto using a key kept in Supabase Vault (`pay_tin_key`). They are stored in
    `pay.tax_secret`, which has no grants or policies.
  - Tables hold only `tin_last4`, and only the server can set it.
  - A finalized form keeps its own copy of the TIN it was issued with.
- **W-9s** are kept in the private bucket `tax-documents`. Access needs `payroll.tax`. Finalized form PDFs
  can't be deleted.
- **Rules live in data**, not code: `pay.tax_rule` per year holds the threshold, due dates, e-file count,
  excluded methods and exempt classifications. Seeded values:
  - 2025: $600, due 2026-02-02
  - 2026: $2,000 (OBBBA), due 2027-02-01

  Source: IRS Instructions for Forms 1099-MISC and 1099-NEC. The owner adds each new year from the page.
- **Reportable payments** come from `pay.tax_payments`:
  - Lines and adjustments of contractors (not employees or "not reportable" profiles), totalled per payer.
  - Card and payment-app payments are excluded (1099-K). Corporations are excluded.
  - Tax year = Date Paid, else the week's pay day, else the week end (flagged).
- **Form workflow:** draft → reviewed → finalized (or void).
  - Finalized forms are frozen except delivery, filing, PDF and notes fields. A correction is a new form
    linked by `corrected_of`.
  - Filing is recorded only with the service, confirmation ID and date. The site never says a form was
    filed on its own.
  - Copy A is not produced: it must be e-filed (IRIS/FIRE or a service) or filed on the official red form.
- Every tax change is written to the hash-chained audit log (stream `payroll_tax`).
