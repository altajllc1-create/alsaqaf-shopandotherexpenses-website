# Schema (draft v0.1 — 2026-11-25)

Status: **implemented** in `supabase/migrations/2026112610*` (see docs/runbook-cutover.md for deviations). Each logical change will become one SQL
migration (ADR 0011).

## Conventions

- All business tables live in schema `app`; command functions in schema `api` (ADR 0005).
- `id uuid primary key default gen_random_uuid()` unless stated.
- `tenant_id uuid not null` on every business table; branch-scoped tables add `branch_id`.
  Every index and unique constraint leads with `tenant_id`. RLS enabled **and forced** everywhere.
- `created_at timestamptz not null default now()`, `created_by uuid not null`; mutable reference
  tables add `updated_at`, `updated_by`. **No soft delete on financial documents**: they are voided by
  reversal. Reference data (units, vendors, categories) is deactivated with `is_active = false`.
- Money: `bigint` minor units, named `*_minor`; currency `char(3)` on the parent document (ADR 0007).
- Quantities: `numeric(18,4)`. Tax rates: integer **basis points** (`825` = 8.25%).
- Status columns are Postgres enums; legal transitions are enforced by command functions and
  double-checked by a `BEFORE UPDATE` trigger that consults `app.allowed_transition`.

## ER diagram

```mermaid
erDiagram
    tenant ||--o{ branch : has
    tenant ||--o{ membership : has
    membership }o--|| user_profile : "for user"
    tenant ||--o{ role : defines
    role ||--o{ role_permission : grants
    permission ||--o{ role_permission : "granted by"
    membership ||--o{ user_role : has
    role ||--o{ user_role : "assigned via"
    membership ||--o{ user_branch : "works at"
    branch ||--o{ user_branch : staffs

    branch ||--o{ unit : "home of"
    tenant ||--o{ vendor : has
    tenant ||--o{ expense_category : has
    expense_category }o--|| account : "posts to"
    tenant ||--o{ tax_rate : has

    branch ||--o{ expense : records
    vendor |o--o{ expense : bills
    unit |o--o{ expense : "for unit"
    expense ||--|{ expense_line : contains
    expense_line }o--|| expense_category : "categorised as"
    expense_line }o--o| tax_rate : taxed
    expense_line }o--o| unit : "for unit"
    expense ||--o{ attachment : "receipts"
    tenant ||--o{ recurring_expense : schedules

    vendor ||--o{ payment : receives
    payment ||--|{ payment_allocation : "allocated by"
    expense ||--o{ payment_allocation : "settled by"

    tenant ||--o{ account : "chart of accounts"
    tenant ||--o{ period : "fiscal periods"
    journal_entry ||--|{ journal_line : contains
    journal_line }o--|| account : "posts to"
    journal_entry |o--o| journal_entry : reverses
    domain_event ||--o{ journal_entry : "caused"

    tenant ||--o{ domain_event : "event log"
    tenant ||--|| event_chain_head : "chain head"
    domain_event ||--o{ event_consumer : "consumed by (by seq)"
    tenant ||--o{ idempotency_key : stores
```

## Tables

### Identity, tenancy and access

| Table | Key columns | Rationale |
|-------|-------------|-----------|
| `tenant` | `name`, `legal_name`, `base_currency char(3)` (default `USD`), `default_locale` (`en`/`ar`), `time_zone`, `fiscal_year_start_month smallint`, `tax_rounding` (`half_up`/`half_even`), `forbid_self_approval boolean` (default `true`; Al Saqaf seeded `false`, ADR 0016) | One row per company; holds locale and accounting settings. |
| `branch` | `tenant_id`, `code`, `name_en`, `name_ar`, `address`, `is_active` | Yards/terminals. Branch-scoped visibility (ADR 0006). |
| `user_profile` | `user_id` PK → `auth.users`, `display_name`, `locale` | App-level user data; credentials stay in `auth.*`. |
| `membership` | PK (`tenant_id`, `user_id`), `status` (`active`/`disabled`) | Which tenants a user belongs to. The access-token hook only issues `tenant_id` for active memberships. |
| `permission` | `key` PK (e.g. `expense.approve`), `description` | Global catalogue. Permissions are the unit of check. |
| `role` | `tenant_id` (NULL = system role), `key`, `name_en`, `name_ar` | System roles: owner, manager, accountant, shop_clerk, driver, auditor. |
| `role_permission` | PK (`role_id`, `permission_key`) | Role → permission mapping; resolved server-side on every call. |
| `user_role` | PK (`tenant_id`, `user_id`, `role_id`) | Role assignment. |
| `user_branch` | PK (`tenant_id`, `user_id`, `branch_id`) | Which branches a user may see/act in (unless `branch.all`). |

### Fleet and vendors

| Table | Key columns | Rationale |
|-------|-------------|-----------|
| `unit` | `tenant_id`, `branch_id`, `unit_number` (unique per tenant), `kind` (`tractor`/`trailer`/`other`), `vin`, `plate`, `plate_state`, `make`, `model`, `model_year`, `status` (`active`/`out_of_service`/`retired`) | Replaces the free-text "Unit / Truck #". Enables cost-per-unit reports. |
| `vendor` | `tenant_id`, `name`, `kind` (`repair_shop`/`parts`/`towing`/`roadside`/`other`), `phone`, `email`, `tax_id`, `payment_terms_days`, `is_active` | Who we pay; needed for payables ageing. |

### Expenses and payments

| Table | Key columns | Rationale |
|-------|-------------|-----------|
| `expense_category` | `tenant_id`, `key`, `group` (`shop`/`other`), `name_en`, `name_ar`, `expense_account_id`, `is_active` | Keeps the existing Shop/Other split as a *group*, with finer categories (repairs, parts, labor, tires, PM, towing, roadside, recovery, …) each mapped to a GL account. |
| `tax_rate` | `tenant_id`, `name`, `rate_bp int`, `is_active` | Sales tax charged by vendors, recorded per line. |
| `expense` | `tenant_id`, `branch_id`, `number` (per-tenant sequence, `EXP-000123`), `status` (`draft`/`submitted`/`approved`/`rejected`/`partially_paid`/`paid`/`voided`), `expense_date`, `vendor_id`, `unit_id`, `currency`, `subtotal_minor`, `tax_minor`, `total_minor`, `paid_minor`, `description`, `submitted_*`, `approved_*`, `rejected_*` + `rejection_reason`, `voided_*` + `void_reason`, `version`, `legacy_id` | The financial document. Checks: `total = subtotal + tax`, `0 ≤ paid ≤ total`, `paid = total ⇔ status = paid`. Totals are always recomputed from lines by the server. |
| `expense_line` | `tenant_id`, `expense_id`, `line_no`, `category_id`, `unit_id`, `description`, `quantity numeric(18,4)`, `unit_price_minor`, `tax_rate_id`, `net_minor`, `tax_minor`, `total_minor` | Lets one bill cover parts + labor + tax, or several units. Immutable once the expense is submitted. |
| `attachment` | `tenant_id`, `expense_id`, `storage_key`, `content_type`, `byte_size`, `sha256`, `uploaded_by`, `uploaded_at` | Receipt photos/PDFs in a private Storage bucket; only the key is stored. Allowed types: JPEG, PNG, HEIC, PDF, ≤ 10 MB. |
| `recurring_expense` | `tenant_id`, `branch_id`, `template jsonb` (validated), `cadence` (`weekly`/`monthly`/`yearly`), `next_run_on`, `is_active` | Insurance, parking, permits. The worker creates draft expenses from it. |
| `payment` | `tenant_id`, `branch_id`, `vendor_id`, `method` (`cash`/`check`/`ach`/`card`), `reference`, `paid_on`, `currency`, `amount_minor` | Money out. Immutable; mistakes are voided by reversal. |
| `payment_allocation` | `tenant_id`, `payment_id`, `expense_id`, `amount_minor > 0` | Supports partial payments and one payment covering several bills. Σ allocations = payment amount (deferred check); Σ allocations per expense = `expense.paid_minor`. |

### Ledger

| Table | Key columns | Rationale |
|-------|-------------|-----------|
| `account` | `tenant_id`, `code`, `name_en`, `name_ar`, `type` (`asset`/`liability`/`equity`/`income`/`expense`), `system_key` (`accounts_payable`, `cash`, `bank`, …), `is_active` | Chart of accounts. |
| `payment_method_account` | PK (`tenant_id`, `method`), `account_id` | Which cash/bank account each payment method credits. |
| `period` | `tenant_id`, `starts_on`, `ends_on`, `status` (`open`/`closed`), `closed_by`, `closed_at` | Exclusion constraint: no overlapping periods. Closed periods reject postings (trigger). |
| `journal_entry` | `tenant_id`, `branch_id`, `posting_date`, `currency`, `source_event_seq`, `memo`, `reverses_entry_id` (unique, nullable) | Immutable. Balanced at commit (deferred constraint trigger). Reversed at most once. |
| `journal_line` | `tenant_id`, `entry_id`, `line_no`, `account_id`, `debit_minor ≥ 0`, `credit_minor ≥ 0` (exactly one > 0), `unit_id`, `vendor_id`, `expense_id` | Dimensions on the line make spend-by-unit/vendor reports pure ledger queries. |

### Events, audit and infrastructure

| Table | Key columns | Rationale |
|-------|-------------|-----------|
| `domain_event` | PK (`tenant_id`, `seq`), `id uuid`, `stream_type`, `stream_id`, `stream_version`, `event_type`, `event_version`, `payload jsonb`, `actor_id`, `request_id`, `occurred_at`, `before_hash`, `after_hash`, `prev_hash`, `hash` | Event log and audit trail in one (ADRs 0004, 0008). Unique (`tenant_id`, `stream_type`, `stream_id`, `stream_version`) gives optimistic concurrency. Append-only. |
| `event_chain_head` | PK `tenant_id`, `last_seq`, `last_hash` | Serializes chain extension per tenant. |
| `event_consumer` | PK (`name`, `tenant_id`), `last_seq`, `updated_at` | Delivery progress (ADR 0010). |
| `event_dead_letter` | `tenant_id`, `consumer`, `seq`, `error`, `attempts`, `failed_at` | Poison events. |
| `idempotency_key` | PK (`tenant_id`, `user_id`, `key`), `command`, `request_hash`, `response jsonb`, `created_at` | Replay returns the stored response; same key with a different request hash is rejected. Purged after 30 days. |
| `rate_limit_bucket` | PK (`tenant_id`, `user_id`, `bucket`), `tokens`, `refilled_at` | Per-user limits on commands, uploads and reports. |
| `currency` | `code char(3)` PK, `minor_unit smallint` | Reference data; seeded with `USD`. |
| `integrity_alert` | `tenant_id`, `kind`, `details jsonb`, `raised_at`, `acknowledged_by` | Written by nightly chain and trial-balance checks. |
| `report_spend_daily` | (`tenant_id`, `branch_id`, `day`, `category_id`, `unit_id`, `vendor_id`), `amount_minor` | Projection maintained by a consumer; checked against the ledger nightly. |

## Legacy data migration

The current Supabase project has `public.expenses` (`id bigint`, `category 'shop'|'other'`,
`expense_date`, `unit_number text`, `amount numeric(12,2)`, `description`, `paid bool`) and
`public.management_users`. Mapping:

| Legacy | New |
|--------|-----|
| `category` | `expense_category` "Shop – uncategorised" / "Other – uncategorised" (group `shop` / `other`) |
| `unit_number` | `unit` (created on first sight, `kind = other`, flagged for review) |
| `amount` | `total_minor = round(amount * 100)`, one line, no tax |
| `paid = true` | approved + a `payment` (method `other`, reference `legacy import`) for the full amount |
| `paid = false` | approved, unpaid |
| `id` | `expense.legacy_id` |
| `management_users` | membership + role `owner` |

Each imported row emits `ExpenseImported` (not `ExpenseApproved`) so the history is honest. The import
posts an opening journal entry per row in an `import` period that is then closed.

## Open questions

1. Do drivers submit their own roadside receipts from a phone? (Assumed **yes**: role `driver` can
   create and submit expenses for their assigned units only, and cannot approve or see others'.)
2. ~~Approval threshold~~ **Decided 2026-11-26: every expense needs approval.** Self-approval is
   allowed for now (ADR 0016).
3. Should payments be recorded per vendor (one cheque covering several bills)? (Assumed **yes**,
   via `payment_allocation`.)
