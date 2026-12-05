# Architecture Decision Records

Each ADR records one decision: the context, the choice, and what it costs us.
ADRs are immutable once accepted; a change of mind is a new ADR that supersedes the old one.

| #    | Title                                                        | Status   |
|------|--------------------------------------------------------------|----------|
| 0001 | [Record architecture decisions](0001-record-decisions.md)     | Accepted |
| 0002 | [Product scope: trucking fleet shop & expenses](0002-product-scope.md) | Accepted |
| 0003 | [Supabase instead of a custom Fastify API](0003-supabase-platform.md) | Accepted |
| 0004 | [Event-driven core: state + event in one transaction](0004-event-driven-core.md) | Accepted |
| 0005 | [Commands are Postgres functions; tables are read-only to clients](0005-commands-as-db-functions.md) | Accepted |
| 0006 | [Tenancy and row isolation via JWT claims + RLS](0006-tenancy-rls.md) | Accepted |
| 0007 | [Money as integer minor units](0007-money.md)                 | Accepted |
| 0008 | [Audit trail is the hash-chained event log](0008-audit-hash-chain.md) | Accepted |
| 0009 | [Double-entry ledger, immutable postings, period locks](0009-ledger.md) | Accepted |
| 0010 | [Event delivery: Postgres consumer offsets, Node worker](0010-event-delivery.md) | Accepted |
| 0011 | [Migrations are plain SQL via Supabase CLI (no ORM)](0011-migrations.md) | Accepted |
| 0012 | [Lean 4 as specification and test oracle](0012-lean-oracle.md) | Accepted |
| 0013 | [Monorepo layout: pnpm workspaces + Turborepo](0013-monorepo.md) | Accepted |
| 0014 | [Bilingual Arabic/English with RTL via logical CSS](0014-i18n-rtl.md) | Accepted |
| 0015 | [Authentication: Supabase Auth with mandatory TOTP (AAL2)](0015-auth.md) | Accepted |
| 0016 | [Self-approval is a tenant setting (allowed for now)](0016-self-approval-setting.md) | Accepted |
| 0017 | [Expense approvals are optional and off for now](0017-optional-approvals.md) | Accepted |
| 0018 | [Payments users: internal identities, setup links, per-person permissions](0018-payroll-users.md) | Accepted |
| 0019 | [The payments website signs in with a password only](0019-payments-password-only.md) | Superseded by 0020 |
| 0020 | [No authenticator code on any website](0020-password-only-everywhere.md) | Accepted |
| 0021 | [Historical payments are imported through a review queue](0021-historical-payment-import.md) | Accepted |
| 0022 | [Year-End Tax Center: 1099-NEC preparation with encrypted TINs](0022-tax-center-1099.md) | Accepted |

## Deviations from the original build prompt

The original prompt (kept in `docs/build-prompt.md`) described a retail POS. The owner confirmed on
2026-11-25 that the business is a trucking company. Deviations are recorded in ADRs 0002, 0003,
0005, 0010 and 0011; everything else in the prompt (TDD, Lean, ASVS L2, RLS, immutable ledger,
hash-chained audit, bilingual RTL) still applies.
