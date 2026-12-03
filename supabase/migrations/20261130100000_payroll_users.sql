-- Payroll users: many people behind one company email, each with their own login and authenticator.
--
-- Supabase Auth requires a unique email per account, so every person gets an internal identity
-- (<user id>@users.alsaqqaf.invalid, a reserved domain that can never receive mail). The shared company
-- email is only contact information on the profile. Passwords and authenticator secrets stay inside
-- Supabase Auth; nothing here stores or returns them.
--
-- Payment amounts, formulas, companies, drivers and weeks are not changed by this migration. See ADR 0018.

-- ---------------------------------------------------------------- permissions
-- payroll.manage is split so each ability can be given separately. It stays in the catalogue (existing
-- roles keep it) but the database now checks the specific permissions below.
insert into app.permission (key, description) values
  ('payroll.history',        'View previous weeks'),
  ('payroll.edit',           'Enter and edit payments, and start weeks'),
  ('payroll.notes',          'Add and edit notes'),
  ('payroll.companies',      'Manage payroll companies and drivers'),
  ('payroll.pct',            'Change company and driver percentages'),
  ('payroll.history_manage', 'Edit previous weeks and delete payment records'),
  ('payroll.users',          'Manage payroll users'),
  ('payroll.audit',          'View the payroll audit log');

-- Everyone who could already do something keeps being able to do it.
insert into app.role_permission (role_id, permission_key)
select rp.role_id, k from app.role_permission rp
 cross join unnest(array['payroll.edit', 'payroll.notes', 'payroll.companies', 'payroll.pct', 'payroll.history_manage']) k
 where rp.permission_key = 'payroll.manage'
on conflict do nothing;
insert into app.role_permission (role_id, permission_key)
select role_id, 'payroll.history' from app.role_permission where permission_key = 'payroll.read'
on conflict do nothing;
insert into app.role_permission (role_id, permission_key)
select r.id, k from app.role r cross join unnest(array['payroll.users', 'payroll.audit']) k
 where r.key = 'owner' and r.tenant_id is null
on conflict do nothing;

create function pay.level_permissions(p_level text) returns text[]
language sql immutable
set search_path = ''
as $$
  select case p_level
    when 'administrator' then array['payroll.read', 'payroll.history', 'payroll.edit', 'payroll.notes', 'payroll.companies',
      'payroll.pct', 'payroll.history_manage', 'payroll.settings', 'payroll.users', 'payroll.audit']
    when 'manager' then array['payroll.read', 'payroll.history', 'payroll.edit', 'payroll.notes']
    when 'viewer' then array['payroll.read', 'payroll.history']
  end
$$;
revoke all on function pay.level_permissions(text) from public, anon, authenticated;

-- ---------------------------------------------------------------- user accounts
create table pay.user_account (
  user_id uuid primary key,             -- no FK: the row outlives a removed login, for the audit log
  tenant_id uuid not null references app.tenant,
  username text check (username ~ '^[a-z0-9][a-z0-9._-]{2,30}$'),  -- null: signs in with their own email
  display_name text not null check (length(btrim(display_name)) between 1 and 100),
  contact_email text check (length(contact_email) <= 200),         -- may be shared by many people
  level text not null check (level in ('administrator', 'manager', 'viewer', 'member')),
  role_id uuid references app.role on delete set null,             -- this person's own permission set
  status text not null default 'active' check (status in ('active', 'disabled', 'removed')),
  needs_setup boolean not null default false,  -- waiting for the person to use their setup link
  invite_hash text unique,                     -- SHA-256 of the one-time link; the link itself is never stored
  invite_expires_at timestamptz,
  last_login_at timestamptz,
  last_session uuid,
  created_at timestamptz not null default now(),
  created_by uuid,
  removed_at timestamptz,
  removed_by uuid
);
create unique index user_account_username_uq on pay.user_account (username) where status <> 'removed';
create index user_account_tenant_idx on pay.user_account (tenant_id);
alter table pay.user_account enable row level security;
alter table pay.user_account force row level security;
-- No client policy or grant: reached only through the functions below.
revoke all on pay.user_account from public, anon, authenticated;

-- Tokens issued before this moment are refused, so revoking someone takes effect immediately instead
-- of when their access token expires.
create table app.access_cutoff (
  user_id uuid primary key references auth.users on delete cascade,
  not_before timestamptz not null
);
alter table app.access_cutoff enable row level security;
alter table app.access_cutoff force row level security;
revoke all on app.access_cutoff from public, anon, authenticated;

-- Same as before, plus the cutoff check. With no cutoff row (every existing user) nothing changes.
create or replace function app.current_tenant_id() returns uuid
language plpgsql stable security definer
set search_path = ''
as $$
declare
  c jsonb := nullif(current_setting('request.jwt.claims', true), '')::jsonb;
  t uuid;
begin
  if c is null or c ->> 'aal' is distinct from 'aal2' then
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

create function app.revoke_access(p_user uuid) returns void
language plpgsql security definer
set search_path = ''
as $$
begin
  insert into app.access_cutoff (user_id, not_before)
  select p_user, date_trunc('second', clock_timestamp()) + interval '1 second'
   where exists (select 1 from auth.users where id = p_user)
  on conflict (user_id) do update set not_before = excluded.not_before;
  delete from auth.sessions where user_id = p_user;
end $$;
revoke all on function app.revoke_access(uuid) from public, anon, authenticated;

-- ---------------------------------------------------------------- audit trail (ADRs 0004, 0008)
-- Every payroll change is an event in the hash-chained app.domain_event.
create function pay.person_name(p_user uuid) returns text
language sql stable security definer
set search_path = ''
as $$
  select case when p_user is null then 'System' else coalesce(
    (select a.display_name || coalesce(' (' || a.username || ')', '') from pay.user_account a where a.user_id = p_user),
    (select u.email::text from auth.users u where u.id = p_user), 'Unknown user') end
$$;

create function pay.audit(p_tenant uuid, p_stream text, p_id uuid, p_event text, p_label text, p_changes jsonb default '{}',
                          p_before jsonb default null, p_after jsonb default null, p_blank boolean default false)
returns void
language plpgsql security definer
set search_path = ''
as $$
begin
  -- The names are copied into the event so it stays readable after someone is removed.
  perform app.append_event(p_tenant, p_stream, p_id, p_event,
    jsonb_build_object('actor_name', pay.person_name(app.current_user_id()), 'label', p_label, 'changes', coalesce(p_changes, '{}'::jsonb))
      || case when p_blank then '{"blank": true}'::jsonb else '{}'::jsonb end,
    p_before, p_after);
end $$;
revoke all on function pay.person_name(uuid), pay.audit(uuid, text, uuid, text, text, jsonb, jsonb, jsonb, boolean) from public, anon, authenticated;

create function pay.audit_row() returns trigger
language plpgsql security definer
set search_path = ''
as $$
declare
  o jsonb := case when tg_op = 'INSERT' then '{}'::jsonb else to_jsonb(old) end;
  n jsonb := case when tg_op = 'DELETE' then '{}'::jsonb else to_jsonb(new) end;
  r jsonb := case when tg_op = 'DELETE' then to_jsonb(old) else to_jsonb(new) end;
  skip text[] := array['id', 'tenant_id', 'created_at', 'created_by', 'updated_at', 'updated_by', 'week_end'];
  diff jsonb; lbl text; wk text; blank boolean := false;
begin
  -- Opening a week creates many blank rows. They are events too, marked so the Audit Log screen can skip them.
  if tg_op = 'INSERT' and tg_table_name = 'line' then
    blank := pay.line_is_empty(jsonb_populate_record(null::pay.line, n));
  elsif tg_op = 'INSERT' and tg_table_name = 'company_receipt' then
    blank := pay.receipt_is_empty(jsonb_populate_record(null::pay.company_receipt, n));
  end if;

  select jsonb_object_agg(k, jsonb_build_array(o -> k, n -> k)) into diff
    from (select jsonb_object_keys(o || n) k) s
   where k <> all (skip) and (o -> k) is distinct from (n -> k)
     and not (tg_op <> 'UPDATE' and coalesce(o -> k, n -> k) = 'null'::jsonb);
  if tg_op = 'UPDATE' and diff is null then return null; end if;

  if r ? 'week_id' then
    select to_char(w.week_start, 'Mon FMDD, YYYY') into wk from pay.week w where w.id = (r ->> 'week_id')::uuid;
  end if;
  lbl := case tg_table_name
    when 'line' then (r ->> 'driver_name') || coalesce(' · truck ' || (r ->> 'truck_number'), '')
    when 'company_receipt' then (select c.name from pay.company c where c.id = (r ->> 'company_id')::uuid)
    when 'week' then 'Week of ' || to_char((r ->> 'week_start')::date, 'Mon FMDD, YYYY')
    when 'settings' then 'Settings'
    else r ->> 'name' end;
  if wk is not null then lbl := lbl || ' · week of ' || wk; end if;

  perform pay.audit((r ->> 'tenant_id')::uuid, 'payroll_' || tg_table_name, coalesce(r ->> 'id', r ->> 'tenant_id')::uuid,
    'Payroll' || case tg_table_name when 'line' then 'Line' when 'company_receipt' then 'Receipt' else initcap(tg_table_name) end
              || case tg_op when 'INSERT' then 'Added' when 'UPDATE' then 'Edited' else 'Deleted' end,
    lbl, diff, nullif(o, '{}'::jsonb), nullif(n, '{}'::jsonb), blank);
  return null;
end $$;
revoke all on function pay.audit_row() from public, anon, authenticated;

do $$
declare tbl text;
begin
  foreach tbl in array array['company', 'driver', 'week', 'line', 'company_receipt', 'settings'] loop
    execute format('create trigger zz_audit after insert or update or delete on pay.%I for each row execute function pay.audit_row()', tbl);
  end loop;
end $$;

-- ---------------------------------------------------------------- who may change what
-- "Previous" weeks are those that ended more than 7 days ago, so last week can still be entered and paid.
create function pay.week_is_open(p_week_end date) returns boolean
language sql stable
set search_path = ''
as $$ select p_week_end >= current_date - 7 $$;

create function pay.need(p_permission text) returns void
language plpgsql stable
set search_path = ''
as $$
begin
  if not app.has_permission(p_permission) then
    raise exception 'missing permission %', p_permission using errcode = '42501';
  end if;
end $$;
revoke all on function pay.week_is_open(date), pay.need(text) from public, anon;
grant execute on function pay.week_is_open(date), pay.need(text) to authenticated;

-- Column-level rules for direct client edits. These run as the caller on purpose: inside pay.open_week,
-- pay.driver_sync and migrations the role is not `authenticated`, and those do their own checks.
create function pay.line_permissions() returns trigger
language plpgsql
set search_path = ''
as $$
declare is_open boolean;
begin
  if current_user <> 'authenticated' then return new; end if;
  select pay.week_is_open(w.week_end) into is_open from pay.week w where w.id = new.week_id;
  if not coalesce(is_open, false) then perform pay.need('payroll.history_manage'); end if;

  if tg_op = 'INSERT' then
    perform pay.need('payroll.companies');
    if new.pct is distinct from pay.pct_for(new.company_id) then perform pay.need('payroll.pct'); end if;
    if not pay.line_is_empty(new) then perform pay.need('payroll.edit'); end if;
    if nullif(btrim(new.notes), '') is not null then perform pay.need('payroll.notes'); end if;
    return new;
  end if;

  if old.week_id <> new.week_id then perform pay.need('payroll.history_manage'); end if;
  if (old.tenant_id, old.week_id, old.company_id, old.driver_id, old.driver_name, old.truck_number, old.sort)
     is distinct from (new.tenant_id, new.week_id, new.company_id, new.driver_id, new.driver_name, new.truck_number, new.sort) then
    perform pay.need('payroll.companies');
  end if;
  if old.pct is distinct from new.pct then perform pay.need('payroll.pct'); end if;
  if old.notes is distinct from new.notes then perform pay.need('payroll.notes'); end if;
  if (old.blocks, old.load_pay, old.fuel, old.deduction, old.tolls, old.credit, old.driver_payment, old.paid_amount, old.paid_date, old.status)
     is distinct from (new.blocks, new.load_pay, new.fuel, new.deduction, new.tolls, new.credit, new.driver_payment, new.paid_amount, new.paid_date, new.status) then
    perform pay.need('payroll.edit');
  end if;
  return new;
end $$;
create trigger line_permissions before insert or update on pay.line for each row execute function pay.line_permissions();

create function pay.receipt_permissions() returns trigger
language plpgsql
set search_path = ''
as $$
declare is_open boolean;
begin
  if current_user <> 'authenticated' then return new; end if;
  if tg_op = 'INSERT' and pay.receipt_is_empty(new) then return new; end if;
  select pay.week_is_open(w.week_end) into is_open from pay.week w where w.id = new.week_id;
  if not coalesce(is_open, false) then perform pay.need('payroll.history_manage'); end if;
  if tg_op = 'INSERT' then
    perform pay.need('payroll.edit');
    if nullif(btrim(new.notes), '') is not null then perform pay.need('payroll.notes'); end if;
    return new;
  end if;
  if (old.tenant_id, old.week_id, old.company_id) is distinct from (new.tenant_id, new.week_id, new.company_id) then
    perform pay.need('payroll.history_manage');
  end if;
  if old.notes is distinct from new.notes then perform pay.need('payroll.notes'); end if;
  if (old.amount, old.received_date, old.status) is distinct from (new.amount, new.received_date, new.status) then
    perform pay.need('payroll.edit');
  end if;
  return new;
end $$;
create trigger receipt_permissions before insert or update on pay.company_receipt for each row execute function pay.receipt_permissions();

create function pay.company_permissions() returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if current_user <> 'authenticated' then return new; end if;
  if tg_op = 'INSERT' then
    if new.default_pct is not null then perform pay.need('payroll.pct'); end if;
    return new;
  end if;
  if old.default_pct is distinct from new.default_pct then perform pay.need('payroll.pct'); end if;
  if (to_jsonb(old) - 'default_pct') is distinct from (to_jsonb(new) - 'default_pct') then
    perform pay.need('payroll.companies');
  end if;
  return new;
end $$;
create trigger company_permissions before insert or update on pay.company for each row execute function pay.company_permissions();

create function pay.settings_permissions() returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if current_user = 'authenticated' and old.default_pct is distinct from new.default_pct then
    perform pay.need('payroll.pct');
  end if;
  return new;
end $$;
create trigger settings_permissions before update on pay.settings for each row execute function pay.settings_permissions();
revoke all on function pay.line_permissions(), pay.receipt_permissions(), pay.company_permissions(), pay.settings_permissions()
  from public, anon, authenticated;

-- ---------------------------------------------------------------- row policies
drop policy week_read on pay.week;
drop policy week_insert on pay.week;
drop policy week_update on pay.week;
drop policy week_delete on pay.week;
drop policy line_read on pay.line;
drop policy line_insert on pay.line;
drop policy line_update on pay.line;
drop policy line_delete on pay.line;
drop policy company_receipt_read on pay.company_receipt;
drop policy company_receipt_insert on pay.company_receipt;
drop policy company_receipt_update on pay.company_receipt;
drop policy company_receipt_delete on pay.company_receipt;
drop policy company_insert on pay.company;
drop policy company_update on pay.company;
drop policy company_delete on pay.company;
drop policy driver_insert on pay.driver;
drop policy driver_update on pay.driver;
drop policy driver_delete on pay.driver;

create policy week_read on pay.week for select to authenticated
  using (tenant_id = (select app.current_tenant_id()) and (select app.has_permission('payroll.read'))
         and ((select app.has_permission('payroll.history')) or pay.week_is_open(week_end)));
-- Weeks are created only by pay.open_week and changed only by pay.save_formulas.
create policy week_delete on pay.week for delete to authenticated
  using (tenant_id = (select app.current_tenant_id()) and (select app.has_permission('payroll.history_manage')));

create policy line_read on pay.line for select to authenticated
  using (tenant_id = (select app.current_tenant_id()) and (select app.has_permission('payroll.read'))
         and ((select app.has_permission('payroll.history')) or exists (select 1 from pay.week w where w.id = line.week_id)));
create policy line_insert on pay.line for insert to authenticated
  with check (tenant_id = (select app.current_tenant_id()) and (select app.has_permission('payroll.companies')));
create policy line_update on pay.line for update to authenticated
  using (tenant_id = (select app.current_tenant_id())
         and ((select app.has_permission('payroll.edit')) or (select app.has_permission('payroll.notes'))
              or (select app.has_permission('payroll.pct')) or (select app.has_permission('payroll.companies'))))
  with check (tenant_id = (select app.current_tenant_id()));  -- which columns: pay.line_permissions
create policy line_delete on pay.line for delete to authenticated
  using (tenant_id = (select app.current_tenant_id())
         and ((select app.has_permission('payroll.history_manage'))
              or ((select app.has_permission('payroll.companies')) and pay.line_is_empty(line))));

create policy company_receipt_read on pay.company_receipt for select to authenticated
  using (tenant_id = (select app.current_tenant_id()) and (select app.has_permission('payroll.read'))
         and ((select app.has_permission('payroll.history')) or exists (select 1 from pay.week w where w.id = company_receipt.week_id)));
create policy company_receipt_insert on pay.company_receipt for insert to authenticated
  with check (tenant_id = (select app.current_tenant_id()) and (select app.has_permission('payroll.edit')));
create policy company_receipt_update on pay.company_receipt for update to authenticated
  using (tenant_id = (select app.current_tenant_id())
         and ((select app.has_permission('payroll.edit')) or (select app.has_permission('payroll.notes'))))
  with check (tenant_id = (select app.current_tenant_id()));  -- which columns: pay.receipt_permissions
create policy company_receipt_delete on pay.company_receipt for delete to authenticated
  using (tenant_id = (select app.current_tenant_id())
         and ((select app.has_permission('payroll.history_manage'))
              or ((select app.has_permission('payroll.companies')) and pay.receipt_is_empty(company_receipt))));

create policy company_insert on pay.company for insert to authenticated
  with check (tenant_id = (select app.current_tenant_id()) and (select app.has_permission('payroll.companies')));
create policy company_update on pay.company for update to authenticated
  using (tenant_id = (select app.current_tenant_id())
         and ((select app.has_permission('payroll.companies')) or (select app.has_permission('payroll.pct'))))
  with check (tenant_id = (select app.current_tenant_id()));  -- which columns: pay.company_permissions
create policy company_delete on pay.company for delete to authenticated
  using (tenant_id = (select app.current_tenant_id()) and (select app.has_permission('payroll.companies')));

create policy driver_insert on pay.driver for insert to authenticated
  with check (tenant_id = (select app.current_tenant_id()) and (select app.has_permission('payroll.companies')));
create policy driver_update on pay.driver for update to authenticated
  using (tenant_id = (select app.current_tenant_id()) and (select app.has_permission('payroll.companies')))
  with check (tenant_id = (select app.current_tenant_id()) and (select app.has_permission('payroll.companies')));
create policy driver_delete on pay.driver for delete to authenticated
  using (tenant_id = (select app.current_tenant_id()) and (select app.has_permission('payroll.companies')));

-- Same actions as before, checking the specific permission.
create or replace function pay.open_week(p_start date) returns uuid
language plpgsql security definer
set search_path = ''
as $$
declare t uuid := app.current_tenant_id(); wid uuid;
begin
  if t is null then
    raise exception 'missing permission payroll.edit' using errcode = '42501';
  end if;
  perform pay.need('payroll.edit');
  if not pay.week_is_open(p_start + 6) then perform pay.need('payroll.history_manage'); end if;
  select id into wid from pay.week where tenant_id = t and week_start = p_start;
  if wid is not null then return wid; end if;

  insert into pay.settings (tenant_id) values (t) on conflict do nothing;
  insert into pay.week (tenant_id, week_start, formulas)
  values (t, p_start, (select formulas from pay.settings where tenant_id = t))
  returning id into wid;

  insert into pay.line (tenant_id, week_id, company_id, driver_id, driver_name, truck_number, sort, pct)
  select t, wid, d.company_id, d.id, d.name, d.truck_number, d.sort, pay.pct_for(d.company_id)
    from pay.driver d join pay.company c on c.id = d.company_id
   where d.tenant_id = t and d.active and c.active;
  return wid;
end $$;

create or replace function pay.remove_driver(p_driver uuid) returns text
language plpgsql
set search_path = ''
as $$
begin
  perform pay.need('payroll.companies');
  -- Hidden weeks would make this look like a driver without history.
  perform pay.need('payroll.history');
  delete from pay.line l where l.driver_id = p_driver and pay.line_is_empty(l);
  if exists (select 1 from pay.line where driver_id = p_driver) then
    update pay.driver set active = false where id = p_driver;
    return 'archived';
  end if;
  delete from pay.driver where id = p_driver;
  return 'deleted';
end $$;

create or replace function pay.remove_company(p_company uuid) returns text
language plpgsql
set search_path = ''
as $$
declare d uuid; kept boolean := false;
begin
  perform pay.need('payroll.companies');
  perform pay.need('payroll.history');
  for d in select id from pay.driver where company_id = p_company loop
    if pay.remove_driver(d) = 'archived' then kept := true; end if;
  end loop;
  delete from pay.company_receipt r where r.company_id = p_company and pay.receipt_is_empty(r);
  if kept or exists (select 1 from pay.line where company_id = p_company)
     or exists (select 1 from pay.company_receipt where company_id = p_company) then
    update pay.company set active = false where id = p_company;
    return 'archived';
  end if;
  delete from pay.company where id = p_company;
  return 'deleted';
end $$;

-- ---------------------------------------------------------------- user management
-- Commands act as the signed-in caller (from the token) and check permissions here; they never take an actor
-- or company id (ADR 0005). They are owned by postgres, like api.assign_role, because they read auth.*.
-- The payroll-users Edge Function forwards the caller's own token and adds only the Auth admin steps.

create function pay.permissions_of(p_tenant uuid, p_user uuid) returns text[]
language sql stable security definer
set search_path = ''
as $$
  select coalesce(array_agg(distinct rp.permission_key order by rp.permission_key), '{}')
    from app.membership m
    join app.user_role ur on ur.tenant_id = m.tenant_id and ur.user_id = m.user_id
    join app.role_permission rp on rp.role_id = ur.role_id
   where m.tenant_id = p_tenant and m.user_id = p_user
$$;

-- Returns the signed-in administrator's id, or raises. Called with the caller's own token.
create function pay.actor_tenant() returns uuid
language plpgsql stable security definer
set search_path = ''
as $$
begin
  perform pay.need('payroll.users');
  return app.current_tenant_id();
end $$;

-- Nobody can manage themselves, or someone who can do more than they can.
create function pay.can_manage(p_tenant uuid, p_actor uuid, p_user uuid) returns boolean
language sql stable security definer
set search_path = ''
as $$
  select p_actor <> p_user
     and pay.permissions_of(p_tenant, p_user) <@ pay.permissions_of(p_tenant, p_actor)
$$;

-- The target's account row (created for people who sign in with their own email), locked, if the caller may manage them.
create function pay.managed_account(p_user uuid) returns pay.user_account
language plpgsql security definer
set search_path = ''
as $$
declare t uuid := pay.actor_tenant(); me uuid := app.current_user_id(); a pay.user_account;
begin
  insert into pay.user_account (user_id, tenant_id, display_name, contact_email, level, status)
  select m.user_id, t, coalesce(nullif(btrim(p.display_name), ''), u.email, 'User'), u.email, 'member',
         case when m.status = 'active' then 'active' else 'disabled' end
    from app.membership m join auth.users u on u.id = m.user_id
    left join app.user_profile p on p.user_id = m.user_id
   where m.tenant_id = t and m.user_id = p_user
  on conflict do nothing;
  select * into a from pay.user_account where user_id = p_user and tenant_id = t and status <> 'removed' for update;
  if a.user_id is null then raise exception 'That user was not found.' using errcode = 'P0002'; end if;
  if me = p_user then raise exception 'You can''t change your own access. Ask another administrator.' using errcode = '22023'; end if;
  if not pay.can_manage(t, me, p_user) then
    raise exception 'This person has more access than you, so you can''t manage their account.' using errcode = '42501';
  end if;
  return a;
end $$;

-- The permissions to store for a level and an optional custom list; refuses anything the caller lacks.
create function pay.checked_permissions(p_level text, p_permissions text[]) returns text[]
language plpgsql stable security definer
set search_path = ''
as $$
declare t uuid := pay.actor_tenant(); keys text[];
begin
  if p_level not in ('administrator', 'manager', 'viewer') then
    raise exception 'Choose a permission level.' using errcode = '22023';
  end if;
  keys := array(select distinct k from unnest(coalesce(p_permissions, pay.level_permissions(p_level)) || array['payroll.read']) k order by k);
  if not keys <@ pay.level_permissions('administrator') then
    raise exception 'Unknown permission.' using errcode = '22023';
  end if;
  if not keys <@ pay.permissions_of(t, app.current_user_id()) then
    raise exception 'You can''t give someone access that you don''t have yourself.' using errcode = '42501';
  end if;
  return keys;
end $$;

-- Validates a new user before the login is created.
create function pay.user_check_create(p_username text, p_name text, p_level text, p_permissions text[]) returns void
language plpgsql security definer
set search_path = ''
as $$
begin
  perform pay.checked_permissions(p_level, p_permissions);
  if p_username is null or p_username !~ '^[a-z0-9][a-z0-9._-]{2,30}$' then
    raise exception 'The user ID needs 3 to 31 characters: letters, numbers, dots, dashes or underscores.' using errcode = '22023';
  end if;
  if coalesce(length(btrim(p_name)), 0) not between 1 and 100 then
    raise exception 'Enter the person''s name.' using errcode = '22023';
  end if;
  if exists (select 1 from pay.user_account where username = p_username and status <> 'removed') then
    raise exception 'That user ID is already taken.' using errcode = '23505';
  end if;
end $$;

create function pay.user_register(p_user uuid, p_username text, p_name text, p_email text,
                                  p_level text, p_permissions text[], p_invite_hash text, p_expires timestamptz) returns void
language plpgsql security definer
set search_path = ''
as $$
declare t uuid := pay.actor_tenant(); me uuid := app.current_user_id(); keys text[]; rid uuid;
begin
  perform pay.user_check_create(p_username, p_name, p_level, p_permissions);
  keys := pay.checked_permissions(p_level, p_permissions);
  -- Only a login made for this user ID: nobody else's account can be pulled in or have its access changed.
  if not exists (select 1 from auth.users u where u.id = p_user and u.email = p_username || '@users.alsaqqaf.invalid')
     or p_invite_hash !~ '^[0-9a-f]{64}$' or p_expires > now() + interval '73 hours' then
    raise exception 'That login can''t be used.' using errcode = '22023';
  end if;
  if exists (select 1 from app.membership where user_id = p_user) then
    raise exception 'That login already belongs to someone.' using errcode = '23505';
  end if;
  insert into app.role (tenant_id, key, name_en, name_ar)
  values (t, 'payroll_user:' || p_user, 'Payments user', 'مستخدم المدفوعات') returning id into rid;
  insert into app.role_permission (role_id, permission_key) select rid, unnest(keys);
  insert into app.membership (tenant_id, user_id, status, created_by) values (t, p_user, 'disabled', me);
  insert into app.user_role (tenant_id, user_id, role_id, created_by) values (t, p_user, rid, me);
  insert into pay.user_account (user_id, tenant_id, username, display_name, contact_email, level, role_id,
                                needs_setup, invite_hash, invite_expires_at, created_by)
  values (p_user, t, p_username, btrim(p_name), nullif(btrim(p_email), ''), p_level, rid, true, p_invite_hash, p_expires, me);
  perform pay.audit(t, 'payroll_user', p_user, 'PayrollUserAdded', pay.person_name(p_user),
    jsonb_build_object('level', jsonb_build_array(null, p_level), 'permissions', jsonb_build_array(null, to_jsonb(keys))));
end $$;

create function pay.user_update(p_user uuid, p_name text, p_email text, p_level text, p_permissions text[]) returns void
language plpgsql security definer
set search_path = ''
as $$
declare a pay.user_account := pay.managed_account(p_user); keys text[]; before text[]; diff jsonb := '{}';
begin
  if a.level = 'member' then
    raise exception 'This person''s access comes from the expenses website, so it can''t be changed here.' using errcode = '22023';
  end if;
  if coalesce(length(btrim(p_name)), 0) not between 1 and 100 then
    raise exception 'Enter the person''s name.' using errcode = '22023';
  end if;
  keys := pay.checked_permissions(p_level, p_permissions);
  before := pay.permissions_of(a.tenant_id, p_user);
  delete from app.role_permission where role_id = a.role_id and permission_key <> all (keys);
  insert into app.role_permission (role_id, permission_key) select a.role_id, unnest(keys) on conflict do nothing;
  update pay.user_account set display_name = btrim(p_name), contact_email = nullif(btrim(p_email), ''), level = p_level where user_id = p_user;
  if a.display_name <> btrim(p_name) then diff := diff || jsonb_build_object('name', jsonb_build_array(a.display_name, btrim(p_name))); end if;
  if a.contact_email is distinct from nullif(btrim(p_email), '') then diff := diff || jsonb_build_object('email', jsonb_build_array(a.contact_email, nullif(btrim(p_email), ''))); end if;
  if a.level <> p_level then diff := diff || jsonb_build_object('level', jsonb_build_array(a.level, p_level)); end if;
  if not (before <@ keys and keys <@ before) then diff := diff || jsonb_build_object('permissions', jsonb_build_array(to_jsonb(before), to_jsonb(keys))); end if;
  if diff <> '{}' then perform pay.audit(a.tenant_id, 'payroll_user', p_user, 'PayrollUserChanged', pay.person_name(p_user), diff); end if;
end $$;

create function pay.user_set_enabled(p_user uuid, p_enabled boolean) returns void
language plpgsql security definer
set search_path = ''
as $$
declare a pay.user_account := pay.managed_account(p_user);
begin
  if p_enabled then
    update pay.user_account set status = 'active' where user_id = p_user;
    update app.membership set status = 'active' where tenant_id = a.tenant_id and user_id = p_user and not a.needs_setup;
  else
    update pay.user_account set status = 'disabled', invite_hash = null, invite_expires_at = null where user_id = p_user;
    update app.membership set status = 'disabled' where tenant_id = a.tenant_id and user_id = p_user;
    perform app.revoke_access(p_user);
  end if;
  perform pay.audit(a.tenant_id, 'payroll_user', p_user, case when p_enabled then 'PayrollUserEnabled' else 'PayrollUserDisabled' end, pay.person_name(p_user));
end $$;

create function pay.user_remove(p_user uuid) returns void
language plpgsql security definer
set search_path = ''
as $$
declare a pay.user_account := pay.managed_account(p_user);
begin
  if a.level = 'member' then
    raise exception 'This person also uses the expenses website. Disable them here instead.' using errcode = '22023';
  end if;
  perform app.revoke_access(p_user);
  perform pay.audit(a.tenant_id, 'payroll_user', p_user, 'PayrollUserRemoved', pay.person_name(p_user));
  delete from app.membership where tenant_id = a.tenant_id and user_id = p_user;  -- takes user_role with it
  delete from app.role where id = a.role_id;
  update pay.user_account set status = 'removed', removed_at = now(), removed_by = app.current_user_id(), needs_setup = false,
         invite_hash = null, invite_expires_at = null where user_id = p_user;
end $$;

-- A fresh one-time link. p_reset also cuts all current access until the link is used (new phone, lost phone).
create function pay.user_new_link(p_user uuid, p_reset boolean, p_invite_hash text, p_expires timestamptz) returns void
language plpgsql security definer
set search_path = ''
as $$
declare a pay.user_account := pay.managed_account(p_user);
begin
  if p_invite_hash !~ '^[0-9a-f]{64}$' or p_expires > now() + interval '73 hours' then
    raise exception 'Invalid link.' using errcode = '22023';
  end if;
  if a.status = 'disabled' then raise exception 'Enable this person first.' using errcode = '22023'; end if;
  if not p_reset and not a.needs_setup then
    raise exception 'This person has already used their link. Reset their authenticator instead.' using errcode = '22023';
  end if;
  update pay.user_account set needs_setup = true, invite_hash = p_invite_hash, invite_expires_at = p_expires where user_id = p_user;
  update app.membership set status = 'disabled' where tenant_id = a.tenant_id and user_id = p_user;
  perform app.revoke_access(p_user);
  perform pay.audit(a.tenant_id, 'payroll_user', p_user, case when p_reset then 'PayrollAuthenticatorReset' else 'PayrollSetupLinkCreated' end, pay.person_name(p_user));
end $$;

-- What the setup page shows. Null when the link is wrong, used or expired.
create function pay.invite_lookup(p_hash text) returns jsonb
language sql stable security definer
set search_path = ''
as $$
  select jsonb_build_object('user_id', a.user_id, 'name', a.display_name, 'login', coalesce(a.username, u.email), 'email', u.email)
    from pay.user_account a join auth.users u on u.id = a.user_id
   where a.invite_hash = p_hash and a.invite_expires_at > now() and a.status = 'active' and a.needs_setup
$$;

-- Uses up the link (once) and returns whose it was.
create function pay.invite_consume(p_hash text) returns uuid
language sql security definer
set search_path = ''
as $$
  update pay.user_account set invite_hash = null
   where invite_hash = p_hash and invite_expires_at > now() and status = 'active' and needs_setup
  returning user_id
$$;

-- After the password is set: the account works (still nothing is readable before the authenticator step).
create function pay.invite_finish(p_user uuid) returns void
language plpgsql security definer
set search_path = ''
as $$
declare a pay.user_account;
begin
  update pay.user_account set needs_setup = false, invite_expires_at = null
   where user_id = p_user and status = 'active' and needs_setup returning * into a;
  if a.user_id is null then raise exception 'This setup link is no longer valid.' using errcode = 'P0002'; end if;
  update app.membership set status = 'active' where tenant_id = a.tenant_id and user_id = p_user;
  perform pay.audit(a.tenant_id, 'payroll_user', p_user, 'PayrollSetupLinkUsed', pay.person_name(p_user));
end $$;

-- If setting the password failed (for example too weak), the same link can be tried again.
create function pay.invite_restore(p_user uuid, p_hash text) returns void
language sql security definer
set search_path = ''
as $$
  update pay.user_account set invite_hash = p_hash where user_id = p_user and needs_setup and invite_hash is null and status = 'active'
$$;

do $$
declare f record;
begin
  for f in select p.oid::regprocedure as sig from pg_proc p join pg_namespace n on n.oid = p.pronamespace
            where n.nspname = 'pay' and p.proname in ('permissions_of', 'actor_tenant', 'can_manage', 'managed_account', 'checked_permissions',
              'user_check_create', 'user_register', 'user_update', 'user_set_enabled', 'user_remove', 'user_new_link',
              'invite_lookup', 'invite_consume', 'invite_finish', 'invite_restore') loop
    execute format('revoke all on function %s from public, anon, authenticated', f.sig);
  end loop;
end $$;
grant usage on schema pay to service_role;
-- As the signed-in administrator:
grant execute on function
  pay.user_check_create(text, text, text, text[]),
  pay.user_register(uuid, text, text, text, text, text[], text, timestamptz),
  pay.user_update(uuid, text, text, text, text[]),
  pay.user_set_enabled(uuid, boolean),
  pay.user_remove(uuid),
  pay.user_new_link(uuid, boolean, text, timestamptz)
  to authenticated;
-- Before anyone is signed in (the holder of a setup link), through the Edge Function only:
grant execute on function pay.invite_lookup(text), pay.invite_consume(text), pay.invite_finish(uuid), pay.invite_restore(uuid, text)
  to service_role;

-- ---------------------------------------------------------------- for the signed-in person
-- Name to show, and the login record (once per session, only after the authenticator step).
create function pay.my_account() returns jsonb
language plpgsql security definer
set search_path = ''
as $$
declare
  t uuid := app.current_tenant_id(); u uuid := app.current_user_id(); a pay.user_account;
  s uuid := nullif(nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'session_id', '')::uuid;
begin
  if t is null or not app.has_permission('payroll.read') then return null; end if;
  insert into pay.user_account (user_id, tenant_id, display_name, contact_email, level)
  select u, t, coalesce(nullif(btrim(p.display_name), ''), x.email, 'User'), x.email, 'member'
    from auth.users x left join app.user_profile p on p.user_id = x.id where x.id = u
  on conflict do nothing;
  select * into a from pay.user_account where user_id = u for update;
  if a.last_session is distinct from s or a.last_login_at is null then
    update pay.user_account set last_login_at = now(), last_session = s where user_id = u;
    perform pay.audit(t, 'payroll_user', u, 'PayrollSignedIn', pay.person_name(u));
  end if;
  return jsonb_build_object('user_id', u, 'name', a.display_name, 'username', a.username, 'level', a.level);
end $$;

-- The User Management list. Says whether an authenticator is set up; never anything about its secret.
create function pay.list_users() returns jsonb
language plpgsql stable security definer
set search_path = ''
as $$
declare t uuid := app.current_tenant_id(); me uuid := app.current_user_id();
begin
  perform pay.need('payroll.users');
  return (
    select coalesce(jsonb_agg(x order by x ->> 'level' <> 'member', lower(x ->> 'name')), '[]'::jsonb) from (
      select jsonb_build_object(
        'user_id', m.user_id,
        'username', a.username,
        'name', coalesce(a.display_name, nullif(btrim(p.display_name), ''), u.email),
        'email', coalesce(a.contact_email, u.email),
        'level', coalesce(a.level, 'member'),
        'roles', (select coalesce(jsonb_agg(r.name_en order by r.name_en), '[]') from app.user_role ur join app.role r on r.id = ur.role_id
                   where ur.tenant_id = t and ur.user_id = m.user_id and r.tenant_id is null),
        'permissions', to_jsonb(pay.permissions_of(t, m.user_id)),
        'authenticator', exists (select 1 from auth.mfa_factors f where f.user_id = m.user_id and f.status = 'verified'),
        'status', case
          when coalesce(a.status, case when m.status = 'active' then 'active' else 'disabled' end) = 'disabled' then 'disabled'
          when a.needs_setup and (a.invite_hash is null or a.invite_expires_at <= now()) then 'link_expired'
          when a.needs_setup then 'invited'
          when not exists (select 1 from auth.mfa_factors f where f.user_id = m.user_id and f.status = 'verified') then 'needs_authenticator'
          else 'active' end,
        'invite_expires_at', case when a.needs_setup then a.invite_expires_at end,
        'last_login_at', coalesce(a.last_login_at, case when a.user_id is null then u.last_sign_in_at end),
        'created_at', coalesce(a.created_at, m.created_at),
        'is_me', m.user_id = me,
        'can_manage', pay.can_manage(t, me, m.user_id)) x
      from app.membership m
      join auth.users u on u.id = m.user_id
      left join pay.user_account a on a.user_id = m.user_id
      left join app.user_profile p on p.user_id = m.user_id
      where m.tenant_id = t and 'payroll.read' = any (pay.permissions_of(t, m.user_id))) s);
end $$;
revoke all on function pay.my_account(), pay.list_users() from public, anon;
grant execute on function pay.my_account(), pay.list_users() to authenticated;

-- The Audit Log screen: payroll events from the chain, newest first.
create function pay.audit_events(p_before bigint default null, p_streams text[] default null, p_limit int default 100) returns jsonb
language plpgsql stable security definer
set search_path = ''
as $$
declare t uuid := app.current_tenant_id();
begin
  perform pay.need('payroll.audit');
  return (select coalesce(jsonb_agg(to_jsonb(x) order by x.seq desc), '[]'::jsonb) from (
    select e.seq, e.occurred_at as at, e.actor_id, e.event_type, e.stream_type, e.stream_id,
           coalesce(e.payload ->> 'actor_name', 'System') as actor_name, e.payload ->> 'label' as label, e.payload -> 'changes' as changes
      from app.domain_event e
     where e.tenant_id = t and e.stream_type like 'payroll\_%' and not (e.payload ? 'blank')
       and (p_before is null or e.seq < p_before) and (p_streams is null or e.stream_type = any (p_streams))
     order by e.seq desc limit least(greatest(p_limit, 1), 200)) x);
end $$;
revoke all on function pay.audit_events(bigint, text[], int) from public, anon;
grant execute on function pay.audit_events(bigint, text[], int) to authenticated;

-- ---------------------------------------------------------------- expenses data stays with expenses users
-- These were readable by any active member; payments-only people have no business with them.
create function app.uses_expenses() returns boolean
language sql stable
set search_path = ''
as $$
  select app.has_permission('expense.read_all') or app.has_permission('expense.read_own')
      or app.has_permission('expense.create') or app.has_permission('report.read')
$$;
revoke all on function app.uses_expenses() from public, anon;
grant execute on function app.uses_expenses() to authenticated, app_commands, app_worker;
alter policy vendor_read on app.vendor using (tenant_id = (select app.current_tenant_id()) and (select app.uses_expenses()));
alter policy account_read on app.account using (tenant_id = (select app.current_tenant_id()) and (select app.uses_expenses()));
alter policy category_read on app.expense_category using (tenant_id = (select app.current_tenant_id()) and (select app.uses_expenses()));
alter policy tax_rate_read on app.tax_rate using (tenant_id = (select app.current_tenant_id()) and (select app.uses_expenses()));
alter policy pma_read on app.payment_method_account using (tenant_id = (select app.current_tenant_id()) and (select app.uses_expenses()));
alter policy period_read on app.period using (tenant_id = (select app.current_tenant_id()) and (select app.uses_expenses()));
