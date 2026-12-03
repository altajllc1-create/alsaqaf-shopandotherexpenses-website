-- ADR 0019: the payments website signs in with user ID and password only (owner decision 2026-12-02).
-- A password-only (aal1) session is accepted for requests to schema `pay` and nothing else. Expenses, Fleet,
-- api.*, storage and every other schema still need the authenticator (aal2), as before.

-- True when this PostgREST request targets schema `pay` and no other. supabase-js sends Accept-Profile on
-- reads and Content-Profile on writes and RPCs; PostgREST only resolves names in that one schema.
create function app.pay_profile_request() returns boolean
language sql stable
set search_path = ''
as $$
  select coalesce((
    select (h ? 'accept-profile' or h ? 'content-profile')
       and coalesce(h ->> 'accept-profile', 'pay') = 'pay'
       and coalesce(h ->> 'content-profile', 'pay') = 'pay'
      from (select nullif(current_setting('request.headers', true), '')::jsonb as h) x), false)
$$;
revoke all on function app.pay_profile_request() from public, anon;
grant execute on function app.pay_profile_request() to authenticated;

-- Same as 20261130100000, except aal1 is accepted for payments requests.
create or replace function app.current_tenant_id() returns uuid
language plpgsql stable security definer
set search_path = ''
as $$
declare
  c jsonb := nullif(current_setting('request.jwt.claims', true), '')::jsonb;
  t uuid;
begin
  if c is null then
    return null;
  end if;
  if c ->> 'aal' is distinct from 'aal2'
     and not (c ->> 'aal' = 'aal1' and app.pay_profile_request()) then
    return null;
  end if;
  t := nullif(c ->> 'tenant_id', '')::uuid;
  if t is null then
    return null;
  end if;
  if not exists (select 1 from app.membership m
                  where m.tenant_id = t and m.user_id = (c ->> 'sub')::uuid and m.status = 'active') then
    return null;
  end if;
  if exists (select 1 from app.access_cutoff x
              where x.user_id = (c ->> 'sub')::uuid
                and to_timestamp(coalesce((c ->> 'iat')::double precision, 0)) < x.not_before) then
    return null;
  end if;
  return t;
end $$;

-- What the payments website used to read from `api` and `fleet`, now inside `pay`.
create function pay.my_context() returns jsonb
language sql stable security definer
set search_path = ''
as $$ select api.my_context() - 'branches' $$;
revoke all on function pay.my_context() from public, anon;
grant execute on function pay.my_context() to authenticated;

-- Four columns only; fleet RLS (fleet.read) still decides who sees which drivers.
create view pay.fleet_driver with (security_invoker = true) as
select id, name, unit_number, active from fleet.driver_list;
revoke all on pay.fleet_driver from public, anon;
grant select on pay.fleet_driver to authenticated;
