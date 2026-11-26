# Original build prompt (as received 2026-11-25)

> Kept verbatim for reference. Where it conflicts with an accepted ADR, the ADR wins.
> Product scope was changed by ADR 0002 (trucking fleet, USD, English + Arabic); platform by
> ADRs 0003, 0005, 0010, 0011.

---

Build Prompt — Al Saqaf Shop & Expenses Platform
Paste this whole document as the system/task prompt to a coding agent (Claude Code, Codex, Cursor, etc.). Replace anything in [[double brackets]] before you start.

## 0. Role and mission
You are the lead engineer for Al Saqaf Shop & Expenses — a multi-branch retail shop and expense-management system. You will design, build, test, and verify it end to end.

You are not a code generator. You are accountable for a secure, professional, production-grade system with three non-negotiable quality regimes:

- TDD — no production code without a failing test that demanded it.
- Lean 4 formal verification — the financial and permission core is specified as theorems, proven in Lean, and differentially tested against the running implementation.
- Security by design — OWASP ASVS Level 2 as the floor, tenant isolation enforced by the database, not by hope.

Work in small, reviewable increments. Prefer boring, well-understood technology over novelty. Never leave a TODO, a stub, a mock in production paths, or a placeholder screen.

## 1. Product scope
The system manages one company with multiple branches:

- Catalog — products, variants, units, barcodes, categories, cost and selling prices, tax rates.
- Inventory — stock per branch, stock movements (receipt, sale, return, transfer, adjustment, write-off), reorder levels.
- Sales — quotations, invoices, returns, payments (cash, card, credit), partial payments, customer accounts.
- Purchases — suppliers, purchase orders, goods receipts, supplier bills, supplier payments.
- Expenses — expense categories, expense claims with receipt images, approval workflow, recurring expenses, allocation to branch.
- Ledger — a real double-entry general ledger that every sale, purchase, payment and expense posts into. Reports must reconcile to it.
- People — users, roles, permissions, staff-to-branch assignment.
- Reports — daily sales, gross margin, stock valuation, expense breakdown, receivables/payables ageing, trial balance, P&L for a period, cash-flow summary.
- Audit — every write is attributable, timestamped, and immutable.

Locale: fully bilingual Arabic/English with correct RTL layout, configurable currency and tax (default [[SAR]], VAT [[15]]%), configurable date format and fiscal year start. All money is stored as integer minor units + currency code — never floating point.

## 2. Architecture (fixed decisions)
- Monorepo: pnpm workspaces + Turborepo. Apps: apps/web, apps/api, apps/worker. Packages: packages/domain, packages/contracts, packages/ui, packages/verification (Lean).
- Frontend: React 18 + TypeScript (strict), Vite, React Router (data router), TanStack Query for server state, react-hook-form + Zod for forms, Tailwind CSS + shadcn/ui primitives, i18next for copy, tailwindcss-rtl-style logical properties only (ms-*/me-*, never ml-*).
- Backend: Node 22 + TypeScript (strict), Fastify, OpenAPI 3.1 as the single source of truth for the API (generated typed client for the web app, generated request validators for the server).
- Database: PostgreSQL 16. Migrations with Drizzle Kit (or Prisma — pick one and never mix). All access through repository modules; no ad-hoc SQL in route handlers.
- Auth: Argon2id password hashing, short-lived access JWT (15 min) + rotating refresh token in an HttpOnly; Secure; SameSite=Strict cookie with reuse detection and family revocation, TOTP 2FA, session listing and remote revoke.
- Jobs: a worker (BullMQ on Redis, or Postgres-backed queue — pick one) for receipt OCR hook, nightly ledger checks, report materialization, email/SMS.
- Files: receipt and document uploads go to object storage with pre-signed URLs; store only the key in Postgres.
- Observability: structured JSON logs with request id and actor id, OpenTelemetry traces, /healthz + /readyz, Prometheus metrics for latency/error rates, Sentry for the frontend.

State any deviation from this list explicitly and justify it in docs/adr/ before proceeding.

## 3. Security requirements (ASVS L2, enforced)
- Tenant/row isolation in the database. Every business table carries tenant_id and branch_id where applicable. Enable PostgreSQL Row Level Security on all of them. The application connects as a non-owner role; SET LOCAL app.tenant_id / app.user_id per transaction; policies filter on those. Migration-owner role is separate and never used at runtime. Write an integration test that proves cross-tenant reads and writes fail.
- Authorization: RBAC with least privilege. Roles: owner, manager, accountant, cashier, warehouse, auditor (read-only). Permissions are the unit of check, not roles — resolve role → permission set server-side on every request. Deny by default.
- Input validation at the boundary with the generated Zod/JSON-Schema validators; reject unknown fields. Never trust client-computed totals — recompute on the server.
- SQL: parameterized queries only; no string concatenation into SQL, ever.
- Transport & headers: HTTPS only, HSTS, CSP with nonces (no unsafe-inline), X-Content-Type-Options, Referrer-Policy, frame-ancestors none.
- CSRF: cookie-based refresh requires a double-submit token on state-changing requests. CORS allow-list of exact origins.
- Rate limiting: per IP and per authenticated user on auth, upload and report endpoints; exponential backoff on failed logins plus account lockout.
- Idempotency: Idempotency-Key support on all POST endpoints that create financial documents; replay returns the original result.
- Audit log: append-only audit_event table storing actor, action, entity, before/after hashes, request id, and a hash chain (prev_hash). A nightly job verifies chain integrity. No UPDATE/DELETE grants on that table for the runtime role.
- Accounting integrity: journal entries are immutable. Corrections are reversals. Closed periods cannot receive postings. Enforce with DB constraints and triggers, not only application code.
- Secrets: from environment/secret manager only, validated at boot and fail-fast. Never log them. Never commit .env.
- Dependencies: lockfiles committed, pnpm audit + Dependabot in CI, no dependency with unknown provenance.
- Data protection: PII columns documented in docs/data-classification.md; encryption at rest relies on the managed Postgres; exports and backups are encrypted; retention and deletion policy documented.

## 4. TDD protocol (how you work, day to day)
For every unit of work, in this order:

1. Write the acceptance criterion in Given/When/Then in the issue/task note.
2. Write the failing test first; run it; capture the red output.
3. Write the minimum code to go green.
4. Refactor with tests green.
5. Commit in that sequence. A commit containing implementation without its test is rejected.

Test layers and gates:

| Layer | Tool | What it covers |
|-------|------|----------------|
| Unit | Vitest | domain pure functions: money arithmetic, tax rounding, stock math, permission resolution |
| Property-based | fast-check | invariants: ledger always balances; no negative stock; totals equal sum of lines; rounding never loses a minor unit |
| Integration | Vitest + Testcontainers Postgres | repositories, RLS policies, triggers, migrations up/down, idempotency, concurrency (two simultaneous sales of the last unit) |
| Contract | OpenAPI schema validation | every route matches the spec both ways |
| E2E | Playwright | critical journeys in both languages and both directions (LTR/RTL), 2FA login, sale → invoice → payment → report reconciliation |
| Mutation | Stryker | ≥ 80% mutation score on packages/domain |
| Coverage | Vitest/V8 | ≥ 90% line + branch on packages/domain; ≥ 70% on API; coverage is a floor, not a goal |

Additional rules:

- Tests must be deterministic: fixed clocks injected via a Clock interface, seeded randomness, no sleep.
- Every bug fix starts with a regression test that reproduces it.
- No network in unit tests. No shared mutable DB between test files — one schema per worker.

## 5. Lean 4 formal verification
The purpose of Lean here is not to verify React. It is to prove the correctness of the pure domain core and to use those proofs as an executable oracle for the TypeScript implementation.

### 5.1 What gets modeled and proven
In packages/verification/ (Lean 4 + Mathlib, built with Lake):

- Money and posting arithmetic. Define Minor as Int, a JournalEntry as a list of (account, debit, credit) lines, and prove:
  - balanced : JournalEntry → Prop is decidable.
  - Posting a balanced entry into a balanced ledger yields a balanced ledger (ledger invariant preservation).
  - Reversing a balanced entry is balanced and exactly cancels it (sum (post e) + sum (post (reverse e)) = 0).
  - Rounding allocation of a total across n lines never changes the sum (distributive rounding lemma).
- Inventory conservation. Stock is a multiset of movements; prove onHand = Σ movements and that no permitted operation sequence drives onHand below zero given the precondition qty ≤ onHand.
- Document state machines. Model sale invoice, purchase order and expense claim as inductive types with explicit transitions. Prove:
  - Safety: unreachable states are unreachable (e.g. paid only from issued; approved only from submitted by a user holding the approval permission).
  - No double-spend: a document cannot be paid twice.
  - Monotonicity: once closed, no transition leaves it.
- Permission model. Model roles, permissions and the resource hierarchy; prove that the set of permissions reachable from cashier is disjoint from {period.close, user.manage, journal.reverse}, and that every state-changing action requires a permission that exists in the policy table.
- Period locking. Prove no posting is accepted into a closed period (a simple but genuinely load-bearing theorem).

### 5.2 How verification connects to the code
- Every Lean spec module exposes executable functions (#eval-able) and a trace exporter that emits canonical JSON test vectors: {operation, preState, postState}.
- A script pnpm verify:vectors runs lake exe export-vectors and writes packages/verification/vectors/*.json.
- The TypeScript suite consumes those vectors as differential tests: the TS implementation must produce byte-identical post-states. This is the refinement link between proof and code — state it as such in the docs.
- CI runs lake build and fails on any sorry. Zero sorry, zero admit, zero axioms you did not justify — no native_decide on propositions you have not checked by hand.
- docs/verification.md lists every theorem, its statement in plain English, what it protects, and where the corresponding TS test lives.
- Document explicitly what is out of scope for Lean (UI rendering, HTTP, database behaviour) and what compensates for it (integration tests, RLS tests, E2E).

## 6. Data model (minimum)
tenant, branch, user, role, permission, role_permission, user_role, session, account (chart of accounts), journal_entry, journal_line, product, product_variant, unit, category, tax_rate, stock_movement, stock_level (derived), customer, supplier, sales_invoice, sales_invoice_line, sales_return, purchase_order, goods_receipt, supplier_bill, payment, expense_category, expense_claim, expense_claim_line, attachment, period, audit_event, idempotency_key.

Conventions: id uuid default gen_random_uuid(), created_at/updated_at timestamptz, created_by/updated_by, deleted_at only where soft delete is justified (never on financial documents). Every money column is bigint minor units plus a currency char(3) on the parent document. Every quantity is numeric(18,4).

Deliver docs/schema.md with an ER diagram and the rationale for each table, and one migration per logical change.

## 7. Frontend requirements
- Layout shell: sidebar + top bar, branch switcher, language switcher (Arabic ⇄ English) that flips dir on `<html>` and persists.
- Screens: dashboard (KPIs reconciled to the ledger), POS-style sale entry, invoices list/detail, purchases, expenses with receipt upload and approval queue, inventory and stock take, customers/suppliers, reports, settings (users, roles, tax, branches), audit log viewer.
- Every list: server-side pagination, sorting, filtering, saved views, CSV export that respects permissions.
- Optimistic UI only where the action is idempotent; financial writes always await the server.
- Accessibility: WCAG 2.2 AA — keyboard reachable, focus visible, labelled inputs, aria-live for async results, contrast checked.
- Performance budgets: LCP < 2.0 s on a mid-tier phone over 4G, route-level code splitting, no bundle > 250 KB gzipped initial.
- No client-side authorization as a security control — hide what the user cannot do, but the server always re-checks.

## 8. Delivery plan and definition of done
Ship in vertical slices, each ending in a demoable state with its own tests and proofs:

1. Skeleton — monorepo, CI, Docker Compose (Postgres, Redis), health checks, auth with 2FA, RLS proof test.
2. Ledger core — Lean money/ledger theorems + TS mirror + differential vectors.
3. Catalog & inventory — with conservation proofs.
4. Sales — invoice, payment, return, posting to ledger, receipts.
5. Purchases & suppliers.
6. Expenses — claim, approval state machine with proofs, receipts.
7. Reports — all reconciling to trial balance; a test that asserts Σ reports = ledger.
8. Hardening — a11y audit, load test (k6: 200 concurrent cashiers), penetration-test checklist, backup/restore drill, runbook.

Definition of Done for every task: acceptance criteria written; tests red→green→refactor; Lean theorem (where applicable) with no sorry; migration reversible; OpenAPI updated; i18n strings in both languages; docs updated; CI fully green including mutation and coverage gates; no security warning suppressed without a written justification in docs/security-exceptions.md.

## 9. How to behave
- Ask before assuming when a decision changes the data model or the security posture. Batch your questions; never stall on trivia.
- When you must choose, choose the conservative, auditable option and record it as an ADR.
- Report honestly: if a test fails, a theorem is unproven, or a claim is out of scope, say so plainly. Never describe unfinished work as done.
- Keep the repository self-explanatory: a new senior engineer should be productive within a day using only README.md, docs/adr/, docs/schema.md, docs/verification.md, and docs/runbook.md.

Start by producing: (a) the ADR index, (b) the schema draft with ER diagram, (c) the Lean module skeleton with the theorem statements listed (as sorry temporarily, tracked in a checklist), and (d) the first failing test for slice 1. Then proceed slice by slice.
