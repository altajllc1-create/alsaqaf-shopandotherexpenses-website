-- Weekly driver payments (replaces the weekly payments Google Sheet).
-- Schema `pay`, tenant-scoped like `fleet`. Companies hold drivers; each week has its own sheet of
-- payment lines. Formulas are stored per week (copied from the defaults when the week is created) so
-- changing a formula later never rewrites a closed week's numbers.
--
-- Records are protected: weeks and lines that hold any numbers can't be deleted, and drivers or
-- companies that appear on any week can only be archived.

create schema pay;
grant usage on schema pay to authenticated;

-- ---------------------------------------------------------------- permissions
insert into app.permission (key, description) values
  ('payroll.read',     'View weekly driver payment sheets and history'),
  ('payroll.manage',   'Create weeks, enter payments, and manage payroll companies and drivers'),
  ('payroll.settings', 'Change payroll formulas, the default percentage and the week start day');

insert into app.role_permission (role_id, permission_key)
select r.id, k.key
  from app.role r
  join (values
    ('owner',      array['payroll.read', 'payroll.manage', 'payroll.settings']),
    ('manager',    array['payroll.read', 'payroll.manage', 'payroll.settings']),
    ('accountant', array['payroll.read', 'payroll.manage']),
    ('auditor',    array['payroll.read'])) p(role_key, keys) on p.role_key = r.key
  cross join lateral unnest(p.keys) as k(key)
 where r.tenant_id is null
on conflict do nothing;

create type pay.payment_status as enum ('not_paid', 'partial', 'paid');

-- ---------------------------------------------------------------- settings (one row per company account)
create table pay.settings (
  tenant_id uuid primary key default app.current_tenant_id() references app.tenant,
  default_pct numeric(6,3) not null default 12 check (default_pct between 0 and 100),
  week_start_dow int not null default 0 check (week_start_dow between 0 and 6),  -- 0 = Sunday
  formulas jsonb not null default '{
    "pct_amount": "load_pay * pct / 100",
    "driver_payment": "",
    "total": "load_pay - pct_amount - fuel - deduction - tolls + credit",
    "net": "total - driver_payment",
    "owed": "driver_payment - paid"
  }'::jsonb check (jsonb_typeof(formulas) = 'object'),
  hidden_columns text[] not null default '{}',
  updated_at timestamptz not null default now()
);

-- ---------------------------------------------------------------- companies and drivers
create table pay.company (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null default app.current_tenant_id() references app.tenant,
  name text not null check (btrim(name) <> ''),
  default_pct numeric(6,3) check (default_pct between 0 and 100),  -- null → settings.default_pct
  sort int not null default 0,
  active boolean not null default true,
  created_at timestamptz not null default now()
);
create unique index company_name_uq on pay.company (tenant_id, lower(btrim(name)));

create table pay.driver (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null default app.current_tenant_id() references app.tenant,
  company_id uuid not null references pay.company,
  name text not null check (btrim(name) <> ''),
  truck_number text,
  fleet_driver_id uuid references fleet.driver on delete set null,  -- link to Driver Information
  sort int not null default 0,
  active boolean not null default true,
  created_at timestamptz not null default now()
);
create index pay_driver_company_idx on pay.driver (company_id);

-- ---------------------------------------------------------------- weeks and lines
create table pay.week (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null default app.current_tenant_id() references app.tenant,
  week_start date not null,
  week_end date generated always as (week_start + 6) stored,
  formulas jsonb not null check (jsonb_typeof(formulas) = 'object'),
  created_at timestamptz not null default now(),
  created_by uuid default auth.uid()
);
create unique index week_start_uq on pay.week (tenant_id, week_start);

create table pay.line (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null default app.current_tenant_id() references app.tenant,
  week_id uuid not null references pay.week on delete cascade,
  company_id uuid not null references pay.company,
  driver_id uuid not null references pay.driver,
  driver_name text not null,      -- copied from the driver so old weeks keep the name/truck they had
  truck_number text,
  sort int not null default 0,
  blocks numeric(10,2),
  load_pay numeric(12,2),
  pct numeric(6,3) not null default 12 check (pct between 0 and 100),
  fuel numeric(12,2),
  deduction numeric(12,2),
  tolls numeric(12,2),
  credit numeric(12,2),
  driver_payment numeric(12,2),
  paid_amount numeric(12,2),
  paid_date date,
  status pay.payment_status not null default 'not_paid',
  notes text,
  updated_at timestamptz not null default now(),
  updated_by uuid default auth.uid()
);
create unique index line_week_driver_uq on pay.line (week_id, driver_id);
create index line_driver_idx on pay.line (driver_id);

-- ---------------------------------------------------------------- helpers
create function pay.line_is_empty(l pay.line) returns boolean
language sql immutable
set search_path = ''
as $$
  select coalesce(l.blocks, 0) = 0 and coalesce(l.load_pay, 0) = 0 and coalesce(l.fuel, 0) = 0
     and coalesce(l.deduction, 0) = 0 and coalesce(l.tolls, 0) = 0 and coalesce(l.credit, 0) = 0
     and coalesce(l.driver_payment, 0) = 0 and coalesce(l.paid_amount, 0) = 0
     and l.paid_date is null and l.status = 'not_paid' and nullif(btrim(l.notes), '') is null;
$$;

create function pay.pct_for(p_company uuid) returns numeric
language sql stable
set search_path = ''
as $$
  select coalesce(c.default_pct, (select s.default_pct from pay.settings s where s.tenant_id = c.tenant_id), 12)
    from pay.company c where c.id = p_company;
$$;

create function pay.line_touch() returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.updated_at := now();
  new.updated_by := auth.uid();
  return new;
end $$;
create trigger line_touch before update on pay.line for each row execute function pay.line_touch();

create function pay.settings_touch() returns trigger
language plpgsql
set search_path = ''
as $$ begin new.updated_at := now(); return new; end $$;
create trigger settings_touch before update on pay.settings for each row execute function pay.settings_touch();

-- Lines must point at a driver and company of the same account and week.
create function pay.line_guard() returns trigger
language plpgsql security definer
set search_path = ''
as $$
begin
  if not exists (select 1 from pay.week w where w.id = new.week_id and w.tenant_id = new.tenant_id)
     or not exists (select 1 from pay.driver d where d.id = new.driver_id and d.tenant_id = new.tenant_id)
     or not exists (select 1 from pay.company c where c.id = new.company_id and c.tenant_id = new.tenant_id) then
    raise exception 'that week, driver or company belongs to another account' using errcode = '23503';
  end if;
  return new;
end $$;
create trigger line_guard before insert or update of week_id, driver_id, company_id, tenant_id on pay.line
  for each row execute function pay.line_guard();

create function pay.driver_guard() returns trigger
language plpgsql security definer
set search_path = ''
as $$
begin
  if not exists (select 1 from pay.company c where c.id = new.company_id and c.tenant_id = new.tenant_id) then
    raise exception 'that company belongs to another account' using errcode = '23503';
  end if;
  if new.fleet_driver_id is not null
     and not exists (select 1 from fleet.driver f where f.id = new.fleet_driver_id and f.tenant_id = new.tenant_id) then
    raise exception 'that driver belongs to another account' using errcode = '23503';
  end if;
  return new;
end $$;
create trigger driver_guard before insert or update on pay.driver for each row execute function pay.driver_guard();

-- Payment records are never removed by accident: a line (or a whole week) can only be deleted while
-- it holds no numbers, payment or notes.
create function pay.line_protect() returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if not pay.line_is_empty(old) then
    raise exception 'This payment line has numbers or a payment recorded, so it can''t be deleted. Clear it first.'
      using errcode = '23001';
  end if;
  return old;
end $$;
create trigger line_protect before delete on pay.line for each row execute function pay.line_protect();

create function pay.week_protect() returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if exists (select 1 from pay.line l where l.week_id = old.id and not pay.line_is_empty(l)) then
    raise exception 'This week has payment records, so it can''t be deleted.' using errcode = '23001';
  end if;
  return old;
end $$;
create trigger week_protect before delete on pay.week for each row execute function pay.week_protect();

-- Driver changes carry into the current and future weeks (week_end >= today); past weeks keep what
-- they had. New drivers join those weeks; archived drivers leave them if their line is still empty.
create function pay.driver_sync() returns trigger
language plpgsql security definer
set search_path = ''
as $$
begin
  if tg_op = 'INSERT' then
    if new.active and exists (select 1 from pay.company c where c.id = new.company_id and c.active) then
      insert into pay.line (tenant_id, week_id, company_id, driver_id, driver_name, truck_number, sort, pct)
      select new.tenant_id, w.id, new.company_id, new.id, new.name, new.truck_number, new.sort, pay.pct_for(new.company_id)
        from pay.week w where w.tenant_id = new.tenant_id and w.week_end >= current_date
      on conflict do nothing;
    end if;
    return new;
  end if;

  if new.active then
    update pay.line l
       set driver_name = new.name, truck_number = new.truck_number, company_id = new.company_id, sort = new.sort
      from pay.week w
     where l.week_id = w.id and l.driver_id = new.id and w.week_end >= current_date
       and (l.driver_name, l.truck_number, l.company_id, l.sort)
           is distinct from (new.name, new.truck_number, new.company_id, new.sort);
    if not old.active then
      insert into pay.line (tenant_id, week_id, company_id, driver_id, driver_name, truck_number, sort, pct)
      select new.tenant_id, w.id, new.company_id, new.id, new.name, new.truck_number, new.sort, pay.pct_for(new.company_id)
        from pay.week w where w.tenant_id = new.tenant_id and w.week_end >= current_date
      on conflict do nothing;
    end if;
  elsif old.active then
    delete from pay.line l
     using pay.week w
     where l.week_id = w.id and l.driver_id = new.id and w.week_end >= current_date and pay.line_is_empty(l);
  end if;
  return new;
end $$;
create trigger driver_sync after insert or update on pay.driver for each row execute function pay.driver_sync();

-- ---------------------------------------------------------------- seeding
create function pay.seed(p_tenant uuid) returns void
language sql security definer
set search_path = ''
as $$
  insert into pay.settings (tenant_id) values (p_tenant) on conflict do nothing;
  insert into pay.company (tenant_id, name, sort)
  select p_tenant, 'ALSAQQAF LOGISTICS LLC', 10
   where not exists (select 1 from pay.company where tenant_id = p_tenant);
$$;
revoke all on function pay.seed(uuid) from public, anon, authenticated;
select pay.seed(id) from app.tenant;

create function pay.tenant_seed() returns trigger
language plpgsql security definer
set search_path = ''
as $$ begin perform pay.seed(new.id); return new; end $$;
create trigger tenant_pay_seed after insert on app.tenant for each row execute function pay.tenant_seed();

-- ---------------------------------------------------------------- actions
-- Opens the week that starts on p_start, creating it (with every active driver, numbers blank) if
-- it doesn't exist yet. Returns the week id.
create function pay.open_week(p_start date) returns uuid
language plpgsql security definer
set search_path = ''
as $$
declare t uuid := app.current_tenant_id(); wid uuid;
begin
  if t is null or not app.has_permission('payroll.manage') then
    raise exception 'missing permission payroll.manage' using errcode = '42501';
  end if;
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

-- Saves new default formulas and applies them to the chosen weeks:
-- 'new' (weeks created from now on), 'current' (also weeks ending today or later), 'all'.
create function pay.save_formulas(p_formulas jsonb, p_scope text) returns void
language plpgsql security definer
set search_path = ''
as $$
declare t uuid := app.current_tenant_id();
begin
  if t is null or not app.has_permission('payroll.settings') then
    raise exception 'missing permission payroll.settings' using errcode = '42501';
  end if;
  if jsonb_typeof(p_formulas) <> 'object' or p_scope not in ('new', 'current', 'all') then
    raise exception 'invalid formulas or scope' using errcode = '22023';
  end if;
  insert into pay.settings (tenant_id, formulas) values (t, p_formulas)
  on conflict (tenant_id) do update set formulas = excluded.formulas;
  if p_scope = 'all' then
    update pay.week set formulas = p_formulas where tenant_id = t;
  elsif p_scope = 'current' then
    update pay.week set formulas = p_formulas where tenant_id = t and week_end >= current_date;
  end if;
end $$;

-- Removes a driver: their empty lines go, and if they still appear on any week with numbers they are
-- archived (kept for history) instead of deleted. Returns 'deleted' or 'archived'.
create function pay.remove_driver(p_driver uuid) returns text
language plpgsql
set search_path = ''
as $$
begin
  if not app.has_permission('payroll.manage') then
    raise exception 'missing permission payroll.manage' using errcode = '42501';
  end if;
  delete from pay.line l where l.driver_id = p_driver and pay.line_is_empty(l);
  if exists (select 1 from pay.line where driver_id = p_driver) then
    update pay.driver set active = false where id = p_driver;
    return 'archived';
  end if;
  delete from pay.driver where id = p_driver;
  return 'deleted';
end $$;

-- Same for a company: archived if any of its drivers has payment history, otherwise deleted.
create function pay.remove_company(p_company uuid) returns text
language plpgsql
set search_path = ''
as $$
declare d uuid; kept boolean := false;
begin
  if not app.has_permission('payroll.manage') then
    raise exception 'missing permission payroll.manage' using errcode = '42501';
  end if;
  for d in select id from pay.driver where company_id = p_company loop
    if pay.remove_driver(d) = 'archived' then kept := true; end if;
  end loop;
  if kept or exists (select 1 from pay.line where company_id = p_company) then
    update pay.company set active = false where id = p_company;
    return 'archived';
  end if;
  delete from pay.company where id = p_company;
  return 'deleted';
end $$;

-- ---------------------------------------------------------------- RLS and grants
alter table pay.settings enable row level security;
alter table pay.company enable row level security;
alter table pay.driver enable row level security;
alter table pay.week enable row level security;
alter table pay.line enable row level security;
alter table pay.settings force row level security;
alter table pay.company force row level security;
alter table pay.driver force row level security;
alter table pay.week force row level security;
alter table pay.line force row level security;

do $$
declare tbl text;
begin
  foreach tbl in array array['company', 'driver', 'week', 'line'] loop
    execute format($f$create policy %1$s_read on pay.%1$s for select to authenticated
                      using (tenant_id = app.current_tenant_id() and app.has_permission('payroll.read'))$f$, tbl);
    execute format($f$create policy %1$s_insert on pay.%1$s for insert to authenticated
                      with check (tenant_id = app.current_tenant_id() and app.has_permission('payroll.manage'))$f$, tbl);
    execute format($f$create policy %1$s_update on pay.%1$s for update to authenticated
                      using (tenant_id = app.current_tenant_id() and app.has_permission('payroll.manage'))
                      with check (tenant_id = app.current_tenant_id() and app.has_permission('payroll.manage'))$f$, tbl);
    execute format($f$create policy %1$s_delete on pay.%1$s for delete to authenticated
                      using (tenant_id = app.current_tenant_id() and app.has_permission('payroll.manage'))$f$, tbl);
  end loop;
end $$;

create policy settings_read on pay.settings for select to authenticated
  using (tenant_id = app.current_tenant_id() and app.has_permission('payroll.read'));
create policy settings_write on pay.settings for update to authenticated
  using (tenant_id = app.current_tenant_id() and app.has_permission('payroll.settings'))
  with check (tenant_id = app.current_tenant_id() and app.has_permission('payroll.settings'));

grant select, update on pay.settings to authenticated;
grant select, insert, update, delete on pay.company, pay.driver, pay.line to authenticated;
grant select, delete on pay.week to authenticated;  -- weeks are created only through pay.open_week
-- Week formulas change only through pay.save_formulas; week dates never change.
revoke all on function pay.open_week(date), pay.save_formulas(jsonb, text), pay.remove_driver(uuid),
  pay.remove_company(uuid) from public, anon;
grant execute on function pay.open_week(date), pay.save_formulas(jsonb, text), pay.remove_driver(uuid),
  pay.remove_company(uuid) to authenticated;
grant execute on function pay.line_is_empty(pay.line), pay.pct_for(uuid) to authenticated;
revoke all on function pay.line_touch(), pay.settings_touch(), pay.line_guard(), pay.driver_guard(),
  pay.line_protect(), pay.week_protect(), pay.driver_sync(), pay.tenant_seed() from public, anon, authenticated;
