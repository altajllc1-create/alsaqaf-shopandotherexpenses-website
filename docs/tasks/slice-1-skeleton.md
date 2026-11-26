# Slice 1 — Skeleton

Goal: monorepo, CI, local Supabase, health checks, auth with mandatory TOTP, and the RLS proof test.

## Task 1.1 — Tenant isolation is enforced by the database

Test: `tests/integration/src/rls.cross-tenant.test.ts`

**AC-1.1.a — cross-tenant reads return nothing**
- Given tenant A with branch "A-Yard" and tenant B with branch "B-Yard", and user `alice` who is an
  active member of A only, signed in with MFA (`aal2`)
- When alice selects from `app.branch`
- Then she sees exactly "A-Yard" and never "B-Yard"

**AC-1.1.b — direct writes are impossible, even to her own tenant**
- Given alice as above
- When she tries to INSERT, UPDATE or DELETE `app.branch` directly (bypassing command functions)
- Then Postgres rejects the statement with `permission denied` (SQLSTATE 42501)

**AC-1.1.c — a password-only session sees nothing**
- Given alice signed in without MFA (`aal1`)
- When she selects from `app.branch`
- Then she sees no rows

**AC-1.1.d — forged tenant claims do not help**
- Given alice's token carries `tenant_id` = B but she has no membership in B
- When she selects from `app.branch`
- Then she sees no rows

**AC-1.1.e — RLS is on and forced on every table in `app`**
- Given the migrated database
- When we inspect `pg_class` for every table in schema `app`
- Then each has `relrowsecurity = true` and `relforcerowsecurity = true`, and there is at least one
  table

### Red run (captured)

See the bottom of this file once the local database is available.
