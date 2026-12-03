# ADR 0017 — Expense approvals are optional and off for now

- Status: Accepted (owner decision 2026-12-01)
- Date: 2026-12-01
- Amends: ADR 0016 (its self-approval check applies to the simple screens only while approvals are enforced)

## Context
The simplified expenses screens save, approve and post an expense in one step (`api.save_expense`). An audit
on 2026-12-01 showed this skips `expense.approve` and `forbid_self_approval`: a driver can book an expense,
and an accountant can book and pay one alone. The owner chose to delay enforcement.

## Decision
- `app.tenant.enforce_approvals boolean not null default false`, changed through
  `api.update_tenant_settings` (`settings.manage`; emits `TenantSettingChanged`).
- Off: saving works as before. The `ExpenseSaved` event carries `"self_approved": true`.
- On: saving, editing or restoring needs `expense.approve`, and is refused while `forbid_self_approval` is true.
- `api.approve_expense` is unchanged and always enforces both rules.

## Consequences
- Accepted risk while off: anyone with `expense.create` can post to the ledger, and anyone who also has
  `payment.record` can mark their own expense paid. Segregation of duties (theorem R5) is not effective for
  the simple screens.
- Turn it on before giving drivers, clerks or accountants a login. There is no approval screen yet, so with it
  on, people without `expense.approve` cannot save expenses. Building that screen is a later change.
