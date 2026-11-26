# ADR 0009 — Double-entry ledger, immutable postings, period locks

- Status: Accepted
- Date: 2026-11-25

## Decision
- Chart of accounts in `app.account` (type: asset, liability, equity, income, expense). Each expense
  category maps to an expense account; each payment method maps to a cash/bank account; unpaid
  approved expenses sit in Accounts Payable.
- Postings:

  | Event | Debit | Credit |
  |-------|-------|--------|
  | ExpenseApproved | expense account(s) per line, incl. sales tax | Accounts Payable (vendor) |
  | PaymentRecorded | Accounts Payable | Cash/Bank for the method |
  | ExpenseVoided (approved, unpaid part) | Accounts Payable | expense account(s) — exact reversal |

  Drafts and submissions do not post.
- `app.journal_entry` + `app.journal_line` (debit, credit as non-negative bigint, exactly one > 0).
  A **deferred constraint trigger** checks Σ debit = Σ credit per entry at commit.
- Entries are immutable: no UPDATE/DELETE grants; trigger raises on attempts. Corrections are
  reversing entries that reference the original (`reverses_entry_id`), and an entry can be reversed
  at most once (unique index).
- `app.period` (tenant, start, end, status open/closed). A trigger rejects any journal entry whose
  `posting_date` falls in a closed period. Closing requires `period.close`.
- The worker runs a nightly trial-balance check (Σ all debits = Σ all credits per tenant).

## Consequences
- Reports are queries over journal lines, so they reconcile by construction; a test asserts
  Σ(expense report) = Σ(expense accounts in trial balance) for random data.
