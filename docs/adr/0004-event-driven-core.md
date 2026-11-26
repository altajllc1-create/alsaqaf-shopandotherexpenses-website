# ADR 0004 — Event-driven core: state + event in one transaction

- Status: Accepted (owner confirmed 2026-11-25)
- Date: 2026-11-25

## Context
The owner wants an event-driven system. Options considered:

1. **State + event in one transaction (transactional outbox).** Each command updates current-state
   tables, posts to the ledger, and appends an immutable domain event — atomically. Side effects
   (reports, notifications, OCR, alerts, integrations) consume events asynchronously.
2. **Full event sourcing.** Events are the only source of truth; state is a projection.
3. **Async services.** Separate services communicate only through events; the ledger lags.

## Decision
Option 1.

- Every command function appends exactly one or more rows to `app.domain_event` in the same
  transaction as its state change. No state change without an event; no event without a state change.
- Events are **facts in past tense** (`ExpenseSubmitted`, `ExpenseApproved`, `PaymentRecorded`,
  `ExpenseVoided`, `UnitRegistered`, …), versioned (`event_version`) and carry the full payload
  needed to understand them without joining current state.
- Each event belongs to a **stream** (`stream_type`, `stream_id`) with a gap-free `stream_version`;
  a unique constraint gives optimistic concurrency (two concurrent approvals of the same expense: one
  wins, the other gets a conflict).
- **Ledger postings are synchronous** (inside the command), so the books are never out of balance and
  reports reconcile at every instant. This is the conservative choice for a money system.
- Asynchronous consumers (ADR 0010) handle: report materialization, notifications, receipt OCR,
  recurring-expense generation, nightly integrity checks, outbound integrations.
- The event log also serves as the audit trail (ADR 0008).

## Consequences
- We get a complete, replayable history without making every read depend on projections.
- Current-state tables can in principle be rebuilt from events; a test (`events rebuild state`) asserts
  that folding a stream's events reproduces the row, which keeps the two honest.
- Consumers must be idempotent (at-least-once delivery).
- Upgrading to full event sourcing later is possible because events are already complete facts.
