# ADR 0007 — Money as integer minor units

- Status: Accepted
- Date: 2026-11-25

## Context
The existing app stores `numeric(12,2)` and sums with JavaScript `Number`, which is binary floating
point. Totals can drift by fractions of a cent and the UI hard-codes USD.

## Decision
- Every money column is `bigint` **minor units** (cents for USD). The currency is a `char(3)` ISO 4217
  code on the parent document; lines inherit it. A check constraint ties allowed currencies to a
  `app.currency` reference table holding the minor-unit exponent.
- In TypeScript, money is `{ amount: bigint; currency: CurrencyCode }` — never `number`. Parsing user
  input converts the decimal string directly to minor units (no float step).
- Tax is computed per line in integer arithmetic with an explicit rounding rule (half-up on the line,
  default; configurable per tenant to half-even). Allocation of a total across lines uses the
  largest-remainder method so Σ parts = total exactly (proved in Lean, ADR 0012).
- Display formatting uses `Intl.NumberFormat` with the active locale (`en-US`, `ar`) and currency.

## Consequences
- No rounding drift; every sum is exact.
- JSON transport sends amounts as **strings** of integers to avoid JS number precision loss.
