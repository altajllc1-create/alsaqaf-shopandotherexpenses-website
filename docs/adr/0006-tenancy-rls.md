# ADR 0006 — Tenancy and row isolation via JWT claims + RLS

- Status: Accepted (owner confirmed 2026-11-25)
- Date: 2026-11-25

## Context
Today there is one company, with several branches (yards/terminals). The prompt requires tenant
isolation enforced by the database.

## Decision
- Every business table has `tenant_id uuid not null`; branch-scoped tables also have `branch_id`.
- **RLS is enabled and forced** (`FORCE ROW LEVEL SECURITY`) on every table in schema `app`.
- The active tenant comes from a custom JWT claim `tenant_id`, injected by a Supabase **Custom Access
  Token Hook** that reads `app.membership`; it is never taken from request parameters.
  `app.current_tenant_id()` reads `auth.jwt() ->> 'tenant_id'` and returns NULL (deny) if absent.
- Branch visibility: a user sees rows of branches in their `app.user_branch` assignments, unless they
  hold `branch.all`. Policies call `app.can_see_branch(branch_id)` (a `STABLE SECURITY DEFINER`
  function, indexed lookup).
- Writes are additionally gated by permissions inside command functions (ADR 0005).
- Runtime roles: `authenticated` (clients), `app_commands` (owns command functions), `app_worker`
  (event consumer, `BYPASSRLS` **not** granted — it sets `request.jwt.claims` for the tenant it is
  processing), `postgres` (migrations only, never used by apps or the worker).
- Integration test `rls.cross-tenant.test.ts` proves a user of tenant A cannot read or write tenant B
  through any table, view, or command.

## Consequences
- Multi-company hosting is possible later with no schema change.
- All indexes lead with `tenant_id`.
