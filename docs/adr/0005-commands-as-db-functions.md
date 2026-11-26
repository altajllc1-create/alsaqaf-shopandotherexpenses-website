# ADR 0005 — Commands are Postgres functions; tables are read-only to clients

- Status: Accepted
- Date: 2026-11-25
- Deviates from: build prompt §2 ("all access through repository modules"; route handlers)

## Context
With Supabase, the browser talks to Postgres through PostgREST. If clients could `INSERT/UPDATE`
tables directly, every invariant (totals = Σ lines, legal state transitions, ledger posting, event
append, idempotency) would depend on RLS alone, and the existing app's hard `DELETE` would remain
possible.

## Decision
- The `authenticated` role gets **SELECT only** (filtered by RLS) on business tables. No INSERT,
  UPDATE or DELETE grants.
- All writes go through **command functions** in schema `api` (e.g. `api.submit_expense(...)`),
  exposed via RPC. Each command, in one transaction:
  1. resolves the actor and tenant from the JWT (`app.current_user_id()`, `app.current_tenant_id()`),
  2. checks a **permission** (not a role) with `app.require_permission('expense.approve', branch_id)`,
  3. checks the idempotency key (`app.idempotency_key`), returning the stored result on replay,
  4. validates input (rejects unknown JSON fields; recomputes all totals server-side),
  5. applies the state change, posts the ledger, appends domain events,
  6. stores and returns the result.
- Command functions are `SECURITY DEFINER`, owned by a dedicated `app_commands` role that owns no
  other objects, with `SET search_path = ''` and fully-qualified names. They never accept a tenant id
  or user id from the caller.
- Only parameterized SQL; dynamic SQL (`EXECUTE`) is banned in command functions (CI grep check).
- The pure decision logic (state transitions, totals, rounding, permission resolution) is mirrored in
  `packages/domain` (TypeScript) for the UI and is tested against the same Lean vectors as the SQL.

## Consequences
- The database is the single enforcement point; a compromised or buggy client cannot break invariants.
- PL/pgSQL is harder to unit-test than TS — compensated by pgTAP, Vitest integration tests per
  command, and differential testing against Lean vectors.
