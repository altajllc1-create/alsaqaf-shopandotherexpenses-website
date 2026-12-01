# ADR 0018 — Payments users: internal identities, setup links, per-person permissions

- Status: Accepted (owner request 2026-11-30)
- Date: 2026-12-01
- Amends: ADR 0015 (how people are invited)

## Context
Several people must use the payments website behind one company email. Supabase Auth allows one account per
email. ADR 0015's other rules (no public sign-up, mandatory TOTP, 12-character passwords) still apply.

## Decision
- **Identity.** Each person gets their own Supabase Auth account under an internal address,
  `<user id>@users.alsaqqaf.invalid` (reserved, undeliverable). The company email is contact information only.
  Passwords and authenticator secrets exist only in Supabase Auth; every person has their own factor.
- **Setup links.** An administrator hands over a one-time link (32 random bytes, 72 hours, only its SHA-256 is
  stored). Using it clears existing factors and sets the person's password; TOTP enrolment follows.
- **Reset** removes factors, replaces the password, ends access and issues a new link, so a known password can
  never enrol a new phone.
- **Revocation is immediate.** `app.access_cutoff` makes `app.current_tenant_id()` refuse tokens issued before
  a revocation; sessions are deleted.
- **Permissions.** `payroll.manage` is split into specific permissions. Each person has a private tenant role
  holding exactly theirs. Nobody can manage themselves, manage someone who can do more, or grant what they lack.
  Weeks that ended more than 7 days ago need `payroll.history_manage`.
- **Commands** run with the caller's own token; the actor and company come from the token (ADR 0005). They are
  owned by `postgres`, like `api.assign_role`, because they read `auth.*`. They live in schema `pay`.
- **Edge Function `payroll-users`** holds the service role for Auth admin steps only, after the database has
  accepted the command. The unauthenticated link steps are the only database calls made as the service role.
- **Audit.** Every payroll and user change appends to the hash-chained `app.domain_event` (ADRs 0004, 0008).
- Vendors, accounts, categories, tax rates, payment accounts and periods now need an expenses permission.

## Consequences
- People with `audit.read` (owner, accountant, auditor) also see payroll events; they already held `payroll.read`.
- **Known gaps, unchanged by this ADR:** payment tables are still written directly under RLS and triggers rather
  than through commands (ADR 0005), and payroll amounts are still decimals (ADR 0007). The user commands have no
  idempotency key; a unique user ID makes creation safe to repeat.
- Autosave writes one event per saved edit. Events in one company are appended one at a time.
