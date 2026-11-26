# ADR 0013 — Monorepo layout: pnpm workspaces + Turborepo

- Status: Accepted
- Date: 2026-11-25

## Decision
```
apps/web               React 18 + TS strict + Vite (the management app)
apps/worker            Node 22 event consumer + scheduled jobs
packages/domain        pure TS domain logic (money, tax, state machines, permissions)
packages/contracts     Zod schemas for command inputs/outputs + generated DB types
packages/ui            shared UI primitives (Tailwind + shadcn/ui, logical properties only)
packages/verification  Lean 4 Lake project + vector exporter
supabase/              config, migrations, rollbacks, seed, pgTAP tests
tests/integration      Vitest tests against local Supabase (RLS, commands, concurrency)
tests/e2e              Playwright
legacy/                the original single-file app, kept for reference until data is migrated
docs/                  ADRs, schema, verification, security, runbook
```
Node 22 LTS, pnpm via Corepack, lockfile committed, `engines` pinned.

## Consequences
- The existing app moves to `legacy/` on the rebuild branch; `main` keeps the old app until the new
  one reaches feature parity and data migration is rehearsed.
