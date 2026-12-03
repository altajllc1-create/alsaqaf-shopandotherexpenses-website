# ADR 0016 — Self-approval is a tenant setting (allowed for now)

- Status: Accepted (owner decision 2026-11-26); amended by ADR 0017
- Date: 2026-11-26

## Context
Segregation of duties says the person who submits an expense should not approve it. Today the owner
is the only user, so enforcing that would block every expense.

## Decision
- `app.tenant.forbid_self_approval boolean not null default true` — the safe default for any new
  tenant.
- Al Saqaf's tenant is seeded with `false`, per the owner's decision.
- `api.approve_expense` reads the setting inside the transaction. When it is `false` and the approver
  is the submitter, approval is allowed and the `ExpenseApproved` event carries
  `"self_approved": true`, so it is visible in the audit log and filterable in reports.
- Changing the setting needs `settings.manage` and emits `TenantSettingChanged` (before/after).
- The Lean model already parameterises this (`Policy.forbidSelfApproval`, theorem E4). Vectors are
  generated for both values.
- Role-level segregation is unaffected: except for the owner, no role holds both `expense.approve`
  and `payment.record` (theorem R5).

## Consequences
- The owner can work alone now. Turning the setting on when a second approver joins needs no code
  change.
- Settings → Company shows a reminder while the setting is off and more than one user holds
  `expense.approve`.
