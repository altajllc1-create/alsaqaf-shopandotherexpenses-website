-- ADR 0020: no authenticator code on any website (owner decision 2026-12-02). A password-only (aal1) session
-- is accepted for every schema, not only `pay` (ADR 0019). Membership and revocation checks are unchanged.
create or replace function app.current_tenant_id() returns uuid
language plpgsql stable security definer
set search_path = ''
as $$
declare
  c jsonb := nullif(current_setting('request.jwt.claims', true), '')::jsonb;
  t uuid;
begin
  if c is null or coalesce(c ->> 'aal', '') not in ('aal1', 'aal2') then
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

drop function app.pay_profile_request();
