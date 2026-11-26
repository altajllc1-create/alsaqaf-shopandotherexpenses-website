# Cutover runbook: legacy app → new schema

Moves production from `public.expenses` to the new model (`app.*` / `api.*`). The legacy tables are left
untouched as a backup, so the old site keeps working until the new UI is deployed.

## Order matters

The new UI needs the new schema. **Migrate the database first, deploy the UI last.**

| # | Step | Who / where | Reversible? |
|---|------|-------------|-------------|
| 1 | Back up the database: Supabase → Database → Backups (or `pg_dump`) | owner | n/a |
| 2 | Apply migrations `supabase/migrations/2026112610*.sql` in order (`supabase db push`, or paste each into the SQL editor) | owner (needs DB password) | Additive; `public.*` untouched. Drop schemas `app`, `api` to undo. |
| 3 | Bootstrap the company and import legacy rows: `select app.import_legacy(app.bootstrap_tenant('ALSAQQAF LOGISTICS LLC', null, false));` | SQL editor | Re-runnable: already-imported rows (by `legacy_id`) are skipped. |
| 4 | Check the import result: `legacy_rows` = `imported`, and `legacy_total × 100` = `new_total_minor` | SQL editor | — |
| 5 | Authentication → Hooks → **Custom Access Token** → Postgres function `app.custom_access_token_hook` | dashboard | toggle off |
| 6 | Authentication → Multi-Factor → **TOTP enabled** (enroll + verify) | dashboard | toggle |
| 7 | Settings → Data API → **Exposed schemas**: add `app` and `api` | dashboard | remove |
| 8 | Merge the PR → Vercel deploys the new UI | GitHub | revert the merge commit |
| 9 | Sign in: password → scan QR (first time) → 6-digit code → dashboard totals match the old site | owner | — |
| 10 | Re-run step 3 to pick up anything entered in the old UI between steps 3 and 8 | SQL editor | — |

Recommended afterwards (separate change): `revoke insert, update, delete on public.expenses from authenticated;`
so the legacy table becomes read-only.

## Deviations from docs/schema.md

- **Legacy import period is not closed.** The schema doc says imported entries go into a closed `import`
  period. Closing a period covering the legacy dates would block backdated expenses in those dates
  (including today's). Imported entries post on their own dates instead, and the owner can close periods
  in Settings → Periods when ready.
- **Payment method `other`** exists for legacy payments; it posts to account 1090 "Legacy payments
  clearing", not to cash/bank, because the old app did not record how bills were paid.
- `api.list_my_sessions`, `api.revoke_session` and `api.assign_role` are owned by `postgres`, not
  `app_commands`, because only the migration owner may read `auth.*`.
- Inviting users still happens in Supabase → Authentication → Invite; `api.assign_role` then adds the
  invited user to the company with a role.
