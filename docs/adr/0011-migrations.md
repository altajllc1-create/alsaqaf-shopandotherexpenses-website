# ADR 0011 — Migrations are plain SQL via Supabase CLI (no ORM)

- Status: Accepted
- Date: 2026-11-25
- Deviates from: build prompt §2 (Drizzle Kit or Prisma)

## Context
Most of the schema is policies, grants, triggers and PL/pgSQL functions, which ORMs model poorly.
Supabase CLI already provides versioned SQL migrations, a local stack and `supabase test db` (pgTAP).

## Decision
- Migrations live in `supabase/migrations/<timestamp>_<name>.sql`, one per logical change, reviewed
  as SQL. Each has a matching `supabase/rollbacks/<timestamp>_<name>.down.sql`; CI applies up → down →
  up on a fresh database to prove reversibility.
- Read access from TS uses `@supabase/supabase-js` with generated types; the worker uses `pg` with
  parameterized queries in small repository modules. No ORM.

## Consequences
- What runs in production is exactly what was reviewed.
- Down migrations for destructive changes may be lossy; that is documented per migration.
