-- Foundation: schemas, runtime roles, enums, tenancy, access control, RLS helpers.
-- ADRs 0005 (commands), 0006 (tenancy/RLS), 0007 (money), 0015 (auth/AAL2), 0016 (self-approval).

create extension if not exists pgcrypto with schema extensions;
create extension if not exists btree_gist with schema extensions;

create schema if not exists app;
create schema if not exists api;

-- Owner of every SECURITY DEFINER command function; owns nothing else (ADR 0005).
do $$
begin
  if not exists (select 1 from pg_roles where rolname = 'app_commands') then
    create role app_commands nologin bypassrls;
  end if;
  if not exists (select 1 from pg_roles where rolname = 'app_worker') then
    create role app_worker nologin;
  end if;
end $$;

-- The migration owner must be able to hand function ownership to app_commands.
grant app_commands to postgres;

grant usage on schema app to authenticated, app_commands, app_worker, supabase_auth_admin;
grant usage on schema api to authenticated, app_commands;
grant create on schema api to app_commands;  -- required to own the command functions
grant usage on schema extensions to app_commands, app_worker;
revoke all on schema api from anon, public;
revoke all on schema app from anon, public;
alter default privileges in schema api revoke execute on functions from public;
alter default privileges in schema app revoke execute on functions from public;

-- ---------------------------------------------------------------- enums
create type app.locale as enum ('en', 'ar');
create type app.rounding_mode as enum ('half_up', 'half_even');
create type app.membership_status as enum ('active', 'disabled');
create type app.unit_kind as enum ('tractor', 'trailer', 'other');
create type app.unit_status as enum ('active', 'out_of_service', 'retired');
create type app.vendor_kind as enum ('repair_shop', 'parts', 'towing', 'roadside', 'other');
create type app.category_group as enum ('shop', 'other');
create type app.expense_status as enum ('draft', 'submitted', 'approved', 'rejected', 'partially_paid', 'paid', 'voided');
create type app.payment_method as enum ('cash', 'check', 'ach', 'card', 'other');
create type app.account_type as enum ('asset', 'liability', 'equity', 'income', 'expense');
create type app.period_status as enum ('open', 'closed');
create type app.cadence as enum ('weekly', 'monthly', 'yearly');

-- ---------------------------------------------------------------- reference
create table app.currency (
  code char(3) primary key check (code ~ '^[A-Z]{3}$'),
  minor_unit smallint not null check (minor_unit between 0 and 4)
);
insert into app.currency values ('USD', 2);

-- ---------------------------------------------------------------- tenancy
create table app.tenant (
  id uuid primary key default gen_random_uuid(),
  name text not null check (length(name) between 1 and 200),
  legal_name text not null,
  base_currency char(3) not null default 'USD' references app.currency,
  default_locale app.locale not null default 'en',
  time_zone text not null default 'America/Chicago',
  fiscal_year_start_month smallint not null default 1 check (fiscal_year_start_month between 1 and 12),
  tax_rounding app.rounding_mode not null default 'half_up',
  forbid_self_approval boolean not null default true,
  created_at timestamptz not null default now()
);

create table app.branch (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references app.tenant,
  code text not null,
  name_en text not null,
  name_ar text not null,
  address text,
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  created_by uuid not null,
  updated_at timestamptz,
  updated_by uuid,
  unique (tenant_id, code),
  unique (tenant_id, id)
);

create table app.user_profile (
  user_id uuid primary key references auth.users on delete cascade,
  display_name text,
  locale app.locale not null default 'en',
  created_at timestamptz not null default now()
);

create table app.membership (
  tenant_id uuid not null references app.tenant,
  user_id uuid not null references auth.users on delete cascade,
  status app.membership_status not null default 'active',
  created_at timestamptz not null default now(),
  created_by uuid not null,
  primary key (tenant_id, user_id)
);
create index on app.membership (user_id);

create table app.permission (
  key text primary key check (key ~ '^[a-z_]+\.[a-z_]+$'),
  description text not null
);

create table app.role (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid references app.tenant,   -- NULL = system role
  key text not null,
  name_en text not null,
  name_ar text not null,
  created_at timestamptz not null default now()
);
create unique index role_key_uq on app.role (coalesce(tenant_id, '00000000-0000-0000-0000-000000000000'::uuid), key);

create table app.role_permission (
  role_id uuid not null references app.role on delete cascade,
  permission_key text not null references app.permission,
  primary key (role_id, permission_key)
);

create table app.user_role (
  tenant_id uuid not null,
  user_id uuid not null,
  role_id uuid not null references app.role,
  created_at timestamptz not null default now(),
  created_by uuid not null,
  primary key (tenant_id, user_id, role_id),
  foreign key (tenant_id, user_id) references app.membership on delete cascade
);

create table app.user_branch (
  tenant_id uuid not null,
  user_id uuid not null,
  branch_id uuid not null,
  created_at timestamptz not null default now(),
  created_by uuid not null,
  primary key (tenant_id, user_id, branch_id),
  foreign key (tenant_id, user_id) references app.membership on delete cascade,
  foreign key (tenant_id, branch_id) references app.branch (tenant_id, id)
);

-- ---------------------------------------------------------------- permission catalogue + system roles
-- Mirrors packages/verification/AlSaqaf/Permission.lean (rolePerms).
insert into app.permission (key, description) values
  ('expense.create',   'Create and edit draft expenses'),
  ('expense.submit',   'Submit expenses for approval'),
  ('expense.approve',  'Approve or reject submitted expenses'),
  ('expense.void',     'Void expenses'),
  ('payment.record',   'Record payments'),
  ('payment.void',     'Void payments'),
  ('unit.manage',      'Register and edit fleet units'),
  ('vendor.manage',    'Register and edit vendors'),
  ('category.manage',  'Manage expense categories and accounts'),
  ('period.close',     'Close fiscal periods'),
  ('journal.reverse',  'Reverse journal entries'),
  ('user.manage',      'Invite users and assign roles'),
  ('settings.manage',  'Change company settings'),
  ('branch.all',       'See every branch'),
  ('report.read',      'Read reports and ledger'),
  ('audit.read',       'Read the audit log'),
  ('expense.read_own', 'Read own expenses'),
  ('expense.read_all', 'Read all expenses in visible branches');

insert into app.role (key, name_en, name_ar) values
  ('owner', 'Owner', 'المالك'),
  ('manager', 'Manager', 'المدير'),
  ('accountant', 'Accountant', 'المحاسب'),
  ('shop_clerk', 'Shop clerk', 'موظف الورشة'),
  ('driver', 'Driver', 'السائق'),
  ('auditor', 'Auditor', 'المدقق');

insert into app.role_permission (role_id, permission_key)
select r.id, p.key
from app.role r
join (values
  ('owner', array['expense.create','expense.submit','expense.approve','expense.void','payment.record',
                  'payment.void','unit.manage','vendor.manage','category.manage','period.close',
                  'journal.reverse','user.manage','settings.manage','branch.all','report.read',
                  'audit.read','expense.read_all']),
  ('manager', array['expense.create','expense.submit','expense.approve','expense.void','unit.manage',
                    'vendor.manage','report.read','expense.read_all']),
  ('accountant', array['expense.create','expense.submit','payment.record','payment.void',
                       'category.manage','period.close','journal.reverse','branch.all','report.read',
                       'audit.read','expense.read_all']),
  ('shop_clerk', array['expense.create','expense.submit','expense.read_all']),
  ('driver', array['expense.create','expense.submit','expense.read_own']),
  ('auditor', array['branch.all','report.read','audit.read','expense.read_all'])
) as m(role_key, perms) on m.role_key = r.key and r.tenant_id is null
cross join lateral unnest(m.perms) as p(key);

-- ---------------------------------------------------------------- helpers
create function app.current_user_id() returns uuid
language sql stable
set search_path = ''
as $$ select nullif(current_setting('request.jwt.claims', true)::jsonb ->> 'sub', '')::uuid $$;

-- NULL (deny) unless: MFA session (aal2), a tenant claim, and an ACTIVE membership in it.
create function app.current_tenant_id() returns uuid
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
  return t;
end $$;

create function app.has_permission(p text) returns boolean
language sql stable security definer
set search_path = ''
as $$
  select exists (
    select 1
    from app.user_role ur
    join app.role_permission rp on rp.role_id = ur.role_id
    where ur.tenant_id = app.current_tenant_id()
      and ur.user_id = app.current_user_id()
      and rp.permission_key = p)
$$;

create function app.can_see_branch(b uuid) returns boolean
language sql stable security definer
set search_path = ''
as $$
  select app.current_tenant_id() is not null and (
    app.has_permission('branch.all')
    or exists (select 1 from app.user_branch ub
                where ub.tenant_id = app.current_tenant_id()
                  and ub.user_id = app.current_user_id()
                  and ub.branch_id = b))
$$;

-- Raises 42501 unless the caller holds permission p (and, if given, can see branch b).
create function app.require_permission(p text, b uuid default null) returns void
language plpgsql stable security definer
set search_path = ''
as $$
begin
  if app.current_tenant_id() is null then
    raise exception 'not signed in with two-factor authentication to an active company'
      using errcode = '42501';
  end if;
  if not app.has_permission(p) then
    raise exception 'missing permission %', p using errcode = '42501';
  end if;
  if b is not null and not app.can_see_branch(b) then
    raise exception 'no access to this branch' using errcode = '42501';
  end if;
end $$;

grant execute on function app.current_user_id(), app.current_tenant_id(), app.has_permission(text),
  app.can_see_branch(uuid), app.require_permission(text, uuid) to authenticated, app_commands, app_worker;

-- ---------------------------------------------------------------- RLS for this migration's tables
alter table app.currency enable row level security;        alter table app.currency force row level security;
alter table app.tenant enable row level security;          alter table app.tenant force row level security;
alter table app.branch enable row level security;          alter table app.branch force row level security;
alter table app.user_profile enable row level security;    alter table app.user_profile force row level security;
alter table app.membership enable row level security;      alter table app.membership force row level security;
alter table app.permission enable row level security;      alter table app.permission force row level security;
alter table app.role enable row level security;            alter table app.role force row level security;
alter table app.role_permission enable row level security; alter table app.role_permission force row level security;
alter table app.user_role enable row level security;       alter table app.user_role force row level security;
alter table app.user_branch enable row level security;     alter table app.user_branch force row level security;

create policy currency_read on app.currency for select to authenticated using (true);
create policy permission_read on app.permission for select to authenticated using (true);
create policy tenant_read on app.tenant for select to authenticated using (id = app.current_tenant_id());
create policy branch_read on app.branch for select to authenticated using (tenant_id = app.current_tenant_id() and app.can_see_branch(id));
create policy profile_read on app.user_profile for select to authenticated using (
  user_id = app.current_user_id()
  or exists (select 1 from app.membership m where m.user_id = user_profile.user_id and m.tenant_id = app.current_tenant_id()));
create policy membership_read on app.membership for select to authenticated using (
  tenant_id = app.current_tenant_id() and (user_id = app.current_user_id() or app.has_permission('user.manage')));
create policy role_read on app.role for select to authenticated using (
  app.current_tenant_id() is not null and (tenant_id is null or tenant_id = app.current_tenant_id()));
create policy role_permission_read on app.role_permission for select to authenticated using (app.current_tenant_id() is not null);
create policy user_role_read on app.user_role for select to authenticated using (
  tenant_id = app.current_tenant_id() and (user_id = app.current_user_id() or app.has_permission('user.manage')));
create policy user_branch_read on app.user_branch for select to authenticated using (
  tenant_id = app.current_tenant_id() and (user_id = app.current_user_id() or app.has_permission('user.manage')));

grant select on all tables in schema app to authenticated;
