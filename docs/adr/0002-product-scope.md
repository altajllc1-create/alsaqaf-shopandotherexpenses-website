# ADR 0002 — Product scope: trucking fleet shop & expenses

- Status: Accepted
- Date: 2026-11-25
- Supersedes: the retail-POS scope in `docs/build-prompt.md` §1

## Context
The build prompt described a retail shop (catalog, barcodes, POS, customers, SAR/VAT). The existing
application and the owner's confirmation (2026-11-25) show the business is **ALSAQQAF LOGISTICS LLC**,
a trucking company. "Shop" means the repair shop that maintains the fleet; "other expenses" are
towing, roadside assistance, recovery and similar non-shop costs, tracked per truck/trailer unit.

## Decision
In scope (replacing §1 of the prompt):

| Area | Contents |
|------|----------|
| Fleet | Units (tractors, trailers, other), VIN, plate, status, assignment to a branch (yard/terminal). |
| Vendors | Repair shops, parts suppliers, towing/roadside providers; contact and payment terms. |
| Expenses | Expense documents with lines, category, unit, vendor, receipt attachments, approval workflow (draft → submitted → approved/rejected → paid; void by reversal), recurring expenses. |
| Payments | Full and partial payments against approved expenses; method (cash, check, ACH, card). |
| Ledger | Real double-entry GL; every approval, payment and void posts. Reports reconcile to it. |
| People | Users, roles, permissions, user-to-branch assignment. |
| Reports | Spend by unit / category / vendor / period, unpaid (payables) ageing, cost per unit, trial balance, P&L-style expense statement, cash paid summary. |
| Audit | Every write is attributable, timestamped and immutable (ADR 0008). |

Out of scope for now (possible later slices, each needing its own ADR): retail POS, product catalog,
customer invoicing, parts inventory, work orders/mechanic time tracking, fuel cards, IFTA.

Locale: **US dollars** (`USD`, 2 minor digits), US sales tax recorded per line where a vendor charges
it (no VAT), **fully bilingual English/Arabic with RTL** (ADR 0014). Fiscal year start and date format
are configurable per tenant.

Roles (replacing the retail list): `owner`, `manager`, `accountant`, `shop_clerk`, `driver`,
`auditor` (read-only).

## Consequences
- The data model drops product/stock/customer/sales tables and adds `unit` and `vendor`.
- The Lean inventory-conservation module is out of scope until parts inventory is added.
- Existing data (`expenses` table, numeric dollars, categories `shop`/`other`) must be migrated.
