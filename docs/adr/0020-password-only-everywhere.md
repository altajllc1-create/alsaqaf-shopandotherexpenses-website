# ADR 0020 — No authenticator code on any website

- Status: Accepted (owner decision 2026-12-02)
- Date: 2026-12-02
- Supersedes: ADR 0019; amends ADR 0015 (mandatory TOTP)

## Context
After ADR 0019 removed the code from the payments website, the owner asked to remove it from Shop & Expenses
and Drivers & Fleet too, having been told this puts expenses, the ledger and full driver SSNs behind a password.

## Decision
- `app.current_tenant_id()` accepts `aal1` or `aal2` for every schema. Tokens without an assurance level are
  still refused, and membership and `app.access_cutoff` (immediate revocation) still apply.
- `app.pay_profile_request()` (ADR 0019) is dropped.
- None of the three websites asks for or sets up an authenticator. Existing factors stay in Supabase Auth but
  aren't asked for.

## Consequences
- **Accepted risk:** one leaked or guessed password gives that person's full access, including driver SSNs
  for people with `driver.ssn`, posting expenses, and managing users.
- ASVS L2 V2.2 / V4 multi-factor requirements are not met.
- Turning the code back on: restore the aal2 check (20261130100000 version of `app.current_tenant_id()`) and
  the code step in `legacy/`, `drivers/` and `payroll/`.
