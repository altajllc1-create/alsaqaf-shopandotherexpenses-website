# ADR 0019 — The payments website signs in with a password only

- Status: Superseded by ADR 0020 (owner decision 2026-12-02)
- Date: 2026-12-02
- Amends: ADR 0015 (mandatory TOTP) and ADR 0018 (setup links), for the payments website only

## Context
The owner asked to remove the authenticator code from the payments website for everyone, keeping it on the
Shop & Expenses and Drivers & Fleet websites. All three share one Supabase login on one origin.

## Decision
- `app.current_tenant_id()` accepts an `aal1` token only when the PostgREST request targets schema `pay` and no
  other (`Accept-Profile` / `Content-Profile`, checked by `app.pay_profile_request()`). Every other schema,
  `api.*`, storage and direct requests still need `aal2`. Revocation (`app.access_cutoff`) applies to both.
- The payments website reads only from `pay`: `pay.my_context()` replaces `api.my_context()`, and the view
  `pay.fleet_driver` (id, name, unit, active; fleet RLS still applies) replaces `fleet.driver_list`.
- The website no longer asks for or sets up an authenticator. Setup links only set a password. "Reset
  authenticator" becomes "Reset password" and still removes any factors and ends sessions.
- Passwords stay at 12 characters minimum, one per person; nothing is shared.

## Consequences
- **Accepted risk:** one leaked or guessed password gives full access to that person's payments permissions,
  including adding and removing users for administrators. Payment rows hold amounts and driver names, not SSNs
  or bank details; those stay in Fleet behind `aal2`.
- PostgREST resolves names only in the requested schema, so the relaxation covers objects in `pay` alone.
  A security-definer function added to `pay` later runs with this weaker sign-in; review new `pay` functions
  with that in mind.
- People who also use Expenses or Fleet are asked for their code when they open those websites.
- Turning the code back on means reverting `app.current_tenant_id()` to the 20261130100000 version and
  restoring the code step in `payroll/src`.
