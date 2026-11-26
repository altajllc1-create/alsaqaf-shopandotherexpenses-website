# UI ↔ schema map (draft v0.1, 2026-11-26)

How every screen, field and button maps to the data model in `docs/schema.md`.

**Reads** come from tables and views filtered by RLS. **Writes** go only through `api.*` command
functions (ADR 0005). Each write appends a domain event (ADR 0004) and is checked against a
permission (ADR 0006).

Status: **reviewed.** Items marked ⚠️ change how the current app behaves; the owner approved all
of them on 2026-11-26 (§4).

---

## 1. Current app → new schema

### 1.1 Dashboard (four totals)

| Current UI | Today's source | New source | Notes |
|---|---|---|---|
| TOTAL EXPENSES | Σ `expenses.amount` (browser, float) | Σ `journal_line.debit_minor − credit_minor` on expense accounts | Computed in SQL from the ledger; exact cents. |
| TOTAL SHOP EXPENSES | Σ where `category='shop'` | same, filtered to accounts of categories with `group = 'shop'` | |
| TOTAL OTHER EXPENSES | Σ where `category='other'` | same, `group = 'other'` | |
| TOTAL UNPAID | Σ where `paid = false` | balance of the **Accounts Payable** account (= Σ `expense.total_minor − paid_minor` for approved / partially paid) | A nightly check asserts the two agree. |

The current dashboard shows all-time totals only. The new one keeps that default and adds a
period picker (this month / quarter / year / custom).

### 1.2 Shop Expenses / Other Expenses lists

| Current UI | New source | Notes |
|---|---|---|
| Two menu items: "Shop Expenses", "Other Expenses" | One **Expenses** screen with tabs **Shop / Other / All**, filtering on `expense_category.group` | Same two views the owner uses today, plus All. |
| Date | `expense.expense_date` | |
| Unit | `unit.unit_number` via `expense.unit_id` | Picked from the fleet list instead of free text, which makes cost-per-truck reports possible. |
| Description | `expense.description` | |
| Amount | `expense.total_minor` (+ `currency`) | Shown with `Intl.NumberFormat` in English or Arabic. |
| Status: Paid / Unpaid | `expense.status`: Draft · Submitted · Approved · Rejected · Partly paid · Paid · Voided | ⚠️ Seven states instead of two. "Unpaid" = Approved + Partly paid. |
| Search box (description / unit / date) | Server-side search on `expense.description`, `expense.number`, `unit.unit_number`, `vendor.name` | Paginated; no longer loads every row into the browser. |
| Section total | Σ `total_minor` for the current filter, computed in SQL | |
| ✏️ Edit | `api.update_expense_draft` — **only while `status = draft`** | ⚠️ Submitted or approved expenses can't be edited. Fix a mistake by voiding and re-entering, so history stays honest. |
| 🗑️ Delete | `api.void_expense(id, reason)` | ⚠️ **No permanent delete.** Voiding needs a reason, keeps the record, and reverses its ledger entry. |

### 1.3 Add / Edit expense window

| Current field | New field(s) | Notes |
|---|---|---|
| EXPENSE CATEGORY (Shop / Other) | `expense_line.category_id` from `expense_category` (e.g. Repairs, Parts, Labor, Tires, PM, Towing, Roadside, Recovery), grouped under Shop / Other | Finer categories, each mapped to a ledger account. |
| DATE | `expense.expense_date` | |
| UNIT / TRUCK # | `expense.unit_id` → `unit` (searchable select, with an "add new unit" shortcut for anyone holding `unit.manage`) | Lines can override it when one bill covers several trucks. |
| AMOUNT ($) | `expense_line.quantity × unit_price_minor` (+ tax) → server-computed `subtotal_minor`, `tax_minor`, `total_minor` | Single-amount mode still exists (one line, no tax), so quick entry stays quick. |
| DESCRIPTION | `expense.description` (+ optional per-line description) | |
| ☑ Mark expense as paid | **Removed from the form.** Replaced by a **Record payment** action (§2.4) | ⚠️ Paying is a separate step with its own permission (`payment.record`), method (cash / check / ACH / card) and reference number. |
| — (new) | `expense.vendor_id` → `vendor` | Who was paid; needed for unpaid-by-vendor reports. |
| — (new) | Receipt upload → `attachment` (Supabase Storage, private) | Photo or PDF, up to 10 MB. |
| Save expense | `api.create_expense` → status Draft. Buttons: **Save draft** and **Submit for approval** (`api.submit_expense`) | |

### 1.4 Login

| Current | New | Notes |
|---|---|---|
| Email + password | Email + password, then a **6-digit authenticator code** (TOTP, ADR 0015) | ⚠️ Two-factor login is mandatory; first login walks through scanning a QR code. |
| `management_users` allowlist | `membership` (status active) + `user_role` | Roles replace the single allowlist. |
| "Not authorized" screen | Same screen, shown when there's no active membership | |

---

## 2. New screens

Each row lists what the screen reads, what it writes, the event it produces, and who can use it.

### 2.1 App shell (every page)

| Element | Reads | Writes | Permission |
|---|---|---|---|
| Sidebar menu | `role_permission` for the current user (hides what they can't do; the server still re-checks) | — | — |
| Branch switcher | `user_branch` ⋈ `branch` (all branches if `branch.all`) | stored locally | — |
| Language switcher EN ⇄ عربي | `user_profile.locale` | `api.set_my_locale` → flips `<html dir>` | — |
| User menu → Sessions | `api.list_my_sessions()` | `api.revoke_session(id)` | — |

### 2.2 Expense detail page

| Section | Reads | Actions → command → event | Permission |
|---|---|---|---|
| Header (number, status, vendor, unit, totals) | `expense`, `vendor`, `unit` | — | `expense.read_all` / `read_own` |
| Lines | `expense_line`, `expense_category`, `tax_rate` | edit (draft only) → `api.update_expense_draft` → `ExpenseDraftUpdated` | `expense.create` |
| Receipts | `attachment` + signed URL | upload → `api.add_attachment` → `AttachmentAdded` | `expense.create` |
| Workflow buttons | `expense.status` | Submit → `ExpenseSubmitted` · Approve → `ExpenseApproved` · Reject (reason) → `ExpenseRejected` · Void (reason) → `ExpenseVoided` | `expense.submit` / `expense.approve` / `expense.void` |
| Payments | `payment_allocation` ⋈ `payment` | Record payment → §2.4 | `payment.record` |
| History timeline | `domain_event` where `stream_id = expense.id` | — | `audit.read` (others see a simplified timeline) |
| Ledger postings | `journal_entry` / `journal_line` where `expense_id` | — | `report.read` |

### 2.3 Approval queue

| Element | Reads | Writes | Permission |
|---|---|---|---|
| List of submitted expenses (oldest first) | `expense` where `status = 'submitted'` | — | `expense.approve` |
| Approve / Reject (single or bulk) | — | `api.approve_expense`, `api.reject_expense` | `expense.approve`; while `tenant.forbid_self_approval` is off (current setting) the submitter may approve their own, and the event records it as a self-approval |

### 2.4 Record payment

| Field | Maps to | Notes |
|---|---|---|
| Vendor | `payment.vendor_id` | Lists that vendor's unpaid approved expenses. |
| Method | `payment.method` (cash / check / ACH / card) → ledger account via `payment_method_account` | |
| Reference (check #, ACH id) | `payment.reference` | |
| Date | `payment.paid_on` | Rejected if it falls in a closed period. |
| Allocate to expenses | `payment_allocation` rows (one payment can cover several bills, or part of one) | The server refuses overpayment (Lean theorem E2). |
| Save | `api.record_payment` → `PaymentRecorded` → ledger: Dr Accounts Payable / Cr Cash-Bank | `payment.record` |

### 2.5 Fleet (units) and vendors

| Screen | Reads | Writes → event | Permission |
|---|---|---|---|
| Units list / detail (with cost-to-date) | `unit` + Σ ledger lines by `unit_id` | `api.register_unit` → `UnitRegistered`, `api.update_unit` → `UnitUpdated` | `unit.manage` |
| Vendors list / detail (with unpaid balance) | `vendor` + open expenses | `api.register_vendor` → `VendorRegistered`, `api.update_vendor` → `VendorUpdated` | `vendor.manage` |

### 2.6 Reports

All reports are SQL over `journal_line` (plus `report_spend_daily` for speed), so they reconcile
with the trial balance (ADR 0009).

| Report | Source |
|---|---|
| Spend by unit / category / vendor / branch / period | `journal_line` dimensions (`unit_id`, `vendor_id`, account → category) |
| Unpaid (payables) ageing: 0–30 / 31–60 / 61–90 / 90+ | `expense` approved or partly paid, by `expense_date` + `vendor.payment_terms_days` |
| Cost per unit (per month) | `journal_line.unit_id` |
| Cash paid summary | `payment` by method and period |
| Trial balance | Σ `journal_line` per `account` |
| Expense statement (P&L style) | expense accounts per period |
| CSV export | Same queries; respects RLS and `report.read` |

### 2.7 Settings

| Tab | Reads / writes | Permission |
|---|---|---|
| Users & roles | `membership`, `user_role`, `user_branch`; invite → `api.invite_user`; assign → `api.assign_role` | `user.manage` |
| Branches | `branch` | `settings.manage` |
| Categories & accounts | `expense_category`, `account` | `category.manage` |
| Tax rates | `tax_rate` | `settings.manage` |
| Periods | `period`; close → `api.close_period` → `PeriodClosed` | `period.close` |
| Company | `tenant` (name, currency, time zone, fiscal year start, default language) | `settings.manage` |

### 2.8 Audit log

| Element | Reads | Permission |
|---|---|---|
| Event list (filter by user, type, date, document) | `domain_event` | `audit.read` |
| Chain status badge ("verified last night") | latest `integrity_alert` / nightly job result | `audit.read` |

---

## 3. Who sees what (menu by role)

| Screen | Owner | Manager | Accountant | Shop clerk | Driver | Auditor |
|---|:-:|:-:|:-:|:-:|:-:|:-:|
| Dashboard | ✔ | ✔ | ✔ | ✔ (own branch) | — | ✔ |
| Expenses (enter / submit) | ✔ | ✔ | ✔ | ✔ | ✔ own only | view |
| Approval queue | ✔ | ✔ | — | — | — | — |
| Record payment | ✔ | — | ✔ | — | — | — |
| Fleet / Vendors (edit) | ✔ | ✔ | view | view | — | view |
| Reports | ✔ | ✔ | ✔ | — | — | ✔ |
| Settings | ✔ | — | categories, periods | — | — | — |
| Audit log | ✔ | — | ✔ | — | — | ✔ |

This table is generated from `rolePerms` in `packages/verification/AlSaqaf/Permission.lean`. The UI
only hides items; the database enforces them.

---

## 4. Owner decisions (confirmed 2026-11-26)

| # | Question | Decision |
|---|----------|----------|
| 1 | Permanent delete? | **No.** Mistakes are voided with a reason and stay visible. |
| 2 | Edit after submit? | **No.** Void and re-enter. |
| 3 | "Mark as paid" checkbox? | **Replaced** by a separate Record payment step with method and reference. |
| 4 | Two-factor login? | **Yes**, mandatory for everyone. |
| 5 | Which expenses need approval? | **Every expense.** |
| 6 | Self-approval? | **Allowed for now** (`tenant.forbid_self_approval = false`). Switch it on in Settings → Company once a second approver exists; no code change needed. See ADR 0016. |
