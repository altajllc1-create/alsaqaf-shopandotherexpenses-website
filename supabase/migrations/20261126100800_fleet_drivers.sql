-- Driver hiring & truck information (replaces the driver and truck Google Sheets).
-- Schema `fleet`, tenant-scoped like `app`: every row belongs to the signed-in company (aal2 + active
-- membership). Simple CRUD through RLS; triggers keep truck assignments consistent.

create schema fleet;
grant usage on schema fleet to authenticated;

-- ---------------------------------------------------------------- permissions
insert into app.permission (key, description) values
  ('fleet.read',     'View drivers, trucks and hiring links'),
  ('fleet.manage',   'Add, edit and delete drivers and trucks; edit hiring links'),
  ('fleet.override', 'Assign a truck that is already assigned to another active driver'),
  ('driver.ssn',     'View and edit driver Social Security numbers');

insert into app.role_permission (role_id, permission_key)
select r.id, k.key
  from app.role r
  join (values
    ('owner',      array['fleet.read', 'fleet.manage', 'fleet.override', 'driver.ssn']),
    ('manager',    array['fleet.read', 'fleet.manage', 'fleet.override']),
    ('accountant', array['fleet.read']),
    ('shop_clerk', array['fleet.read']),
    ('auditor',    array['fleet.read'])) p(role_key, keys) on p.role_key = r.key
  cross join lateral unnest(p.keys) as k(key)
 where r.tenant_id is null
on conflict do nothing;

-- ---------------------------------------------------------------- status types
create type fleet.hiring_status as enum ('complete', 'pending', 'incomplete', 'not_required');
-- Green: complete / valid / ready · Yellow: temporary / pending · Red: expired / incomplete / not_ready
create type fleet.truck_status as enum ('complete', 'valid', 'ready', 'temporary', 'pending', 'expired', 'incomplete', 'not_ready');

create function fleet.touch() returns trigger
language plpgsql
set search_path = ''
as $$ begin new.updated_at := now(); return new; end $$;

-- ---------------------------------------------------------------- trucks
create table fleet.truck (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null default app.current_tenant_id() references app.tenant,
  unit_number text not null check (btrim(unit_number) <> ''),
  vin text,
  year int check (year between 1950 and 2100),
  make text,
  model text,
  plate_number text,
  registration fleet.truck_status not null default 'pending',
  nys_inspection fleet.truck_status not null default 'pending',
  stickers fleet.truck_status not null default 'pending',
  eld fleet.truck_status not null default 'pending',
  insurance fleet.truck_status not null default 'pending',
  inspection_expiration date,
  notes text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create unique index truck_unit_uq on fleet.truck (tenant_id, lower(btrim(unit_number)));
create trigger truck_touch before update on fleet.truck for each row execute function fleet.touch();

-- ---------------------------------------------------------------- drivers
create table fleet.driver (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null default app.current_tenant_id() references app.tenant,
  driver_number text,
  name text not null check (btrim(name) <> ''),
  active boolean not null default true,
  application fleet.hiring_status not null default 'pending',
  drug_test fleet.hiring_status not null default 'pending',
  psp fleet.hiring_status not null default 'pending',
  mvr fleet.hiring_status not null default 'pending',
  clearinghouse fleet.hiring_status not null default 'pending',
  phone text,
  cdl_number text,
  cdl_state text check (cdl_state is null or cdl_state ~ '^[A-Z]{2}$'),
  date_of_birth date,
  cdl_expiration date,
  medical_card_expiration date,
  ssn_last4 text check (ssn_last4 is null or ssn_last4 ~ '^[0-9]{4}$'),  -- set only by the SSN trigger
  truck_id uuid references fleet.truck on delete set null,
  truck_shared boolean not null default false,  -- an authorised override let this driver share a truck
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create unique index driver_number_uq on fleet.driver (tenant_id, lower(btrim(driver_number))) where nullif(btrim(driver_number), '') is not null;
create index driver_truck_idx on fleet.driver (truck_id) where truck_id is not null;
create trigger driver_touch before update on fleet.driver for each row execute function fleet.touch();

-- Assignment rules:
--  * the truck must belong to the same company;
--  * an inactive driver holds no truck (deactivating frees it for reassignment);
--  * one truck → one active driver, unless the assignment is marked shared by someone with fleet.override;
--  * ssn_last4 can only be written by the SSN trigger.
create function fleet.driver_guard() returns trigger
language plpgsql security definer
set search_path = ''
as $$
declare other text;
begin
  if tg_op = 'UPDATE' and new.ssn_last4 is distinct from old.ssn_last4
     and coalesce(current_setting('fleet.ssn_sync', true), '') <> 'on' then
    new.ssn_last4 := old.ssn_last4;
  elsif tg_op = 'INSERT' then
    new.ssn_last4 := null;
  end if;

  if not new.active then
    new.truck_id := null;
  end if;
  if new.truck_id is null then
    new.truck_shared := false;
    return new;
  end if;

  if not exists (select 1 from fleet.truck t where t.id = new.truck_id and t.tenant_id = new.tenant_id) then
    raise exception 'that truck does not belong to this company' using errcode = '23503';
  end if;

  select string_agg(d.name, ', ' order by d.name) into other
    from fleet.driver d
   where d.truck_id = new.truck_id and d.active and d.id <> new.id;

  if other is null then
    new.truck_shared := false;
  elsif not new.truck_shared then
    raise exception 'Unit % is already assigned to %. Remove that assignment first, or tick "Override" to share it.',
      (select unit_number from fleet.truck where id = new.truck_id), other using errcode = '23505';
  elsif (tg_op = 'INSERT' or not old.truck_shared or old.truck_id is distinct from new.truck_id)
        and not app.has_permission('fleet.override') then
    raise exception 'only an authorised user can assign a truck that is already assigned (missing permission fleet.override)'
      using errcode = '42501';
  end if;
  return new;
end $$;
create trigger driver_guard before insert or update on fleet.driver for each row execute function fleet.driver_guard();

-- ---------------------------------------------------------------- SSN (restricted)
-- Full SSNs live in their own table, readable and writable only with driver.ssn. Everyone else sees
-- the masked last four digits on fleet.driver.
create table fleet.driver_ssn (
  driver_id uuid primary key references fleet.driver on delete cascade,
  tenant_id uuid not null default app.current_tenant_id() references app.tenant,
  ssn text not null check (ssn ~ '^[0-9]{3}-[0-9]{2}-[0-9]{4}$'),
  updated_at timestamptz not null default now(),
  updated_by uuid default auth.uid()
);

create function fleet.ssn_sync() returns trigger
language plpgsql security definer
set search_path = ''
as $$
begin
  perform set_config('fleet.ssn_sync', 'on', true);
  update fleet.driver set ssn_last4 = case when tg_op = 'DELETE' then null else right(new.ssn, 4) end
   where id = case when tg_op = 'DELETE' then old.driver_id else new.driver_id end;
  perform set_config('fleet.ssn_sync', '', true);
  if tg_op = 'DELETE' then return old; end if;
  new.updated_at := now();
  new.updated_by := auth.uid();
  return new;
end $$;
create trigger driver_ssn_sync_iu before insert or update on fleet.driver_ssn for each row execute function fleet.ssn_sync();
create trigger driver_ssn_sync_d after delete on fleet.driver_ssn for each row execute function fleet.ssn_sync();

-- ---------------------------------------------------------------- hiring links
create table fleet.hiring_link (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null default app.current_tenant_id() references app.tenant,
  section text not null check (section in ('application', 'screening', 'dot')),
  label text not null check (btrim(label) <> ''),
  url text check (url is null or url ~* '^https?://[^\s]+$'),
  official boolean not null default false,
  sort int not null default 0,
  updated_at timestamptz not null default now()
);
create unique index hiring_link_uq on fleet.hiring_link (tenant_id, section, lower(label));
create trigger hiring_link_touch before update on fleet.hiring_link for each row execute function fleet.touch();

create function fleet.seed_links(p_tenant uuid) returns void
language sql security definer
set search_path = ''
as $$
  insert into fleet.hiring_link (tenant_id, section, label, url, official, sort) values
    (p_tenant, 'application', 'Driver Application', null, false, 10),
    (p_tenant, 'screening', 'Drug Test', null, false, 10),
    (p_tenant, 'screening', 'PSP Report', 'https://www.psp.fmcsa.dot.gov/', true, 20),
    (p_tenant, 'screening', 'MVR Report', null, false, 30),
    (p_tenant, 'screening', 'Background Check', null, false, 40),
    (p_tenant, 'screening', 'Employment Verification', null, false, 50),
    (p_tenant, 'dot', 'FMCSA Clearinghouse', 'https://clearinghouse.fmcsa.dot.gov/', true, 10),
    (p_tenant, 'dot', 'CDL Verification', null, false, 20),
    (p_tenant, 'dot', 'Medical Card Verification', 'https://nationalregistry.fmcsa.dot.gov/', true, 30),
    (p_tenant, 'dot', 'FMCSA', 'https://www.fmcsa.dot.gov/', true, 40)
  on conflict do nothing;
$$;
revoke all on function fleet.seed_links(uuid) from public, anon, authenticated;

select fleet.seed_links(id) from app.tenant;

create function fleet.tenant_seed() returns trigger
language plpgsql security definer
set search_path = ''
as $$ begin perform fleet.seed_links(new.id); return new; end $$;
create trigger tenant_fleet_seed after insert on app.tenant for each row execute function fleet.tenant_seed();

-- ---------------------------------------------------------------- read models
create view fleet.driver_list with (security_invoker = true) as
select d.*, t.unit_number, t.vin, t.year, t.make, t.model
  from fleet.driver d
  left join fleet.truck t on t.id = d.truck_id;

create view fleet.truck_list with (security_invoker = true) as
select t.*,
       a.driver_names, a.driver_ids, coalesce(a.n, 0) as active_drivers
  from fleet.truck t
  left join lateral (
    select string_agg(d.name, ', ' order by d.name) as driver_names, array_agg(d.id) as driver_ids, count(*) as n
      from fleet.driver d where d.truck_id = t.id and d.active) a on true;

create function fleet.dashboard() returns jsonb
language sql stable
set search_path = ''
as $$
  select jsonb_build_object(
    'drivers', (select count(*) from fleet.driver),
    'active_drivers', (select count(*) from fleet.driver where active),
    'trucks', (select count(*) from fleet.truck),
    'available_trucks', (select count(*) from fleet.truck t
                          where not exists (select 1 from fleet.driver d where d.truck_id = t.id and d.active)),
    'pending_requirements', (select coalesce(sum(
        (application in ('pending', 'incomplete'))::int + (drug_test in ('pending', 'incomplete'))::int +
        (psp in ('pending', 'incomplete'))::int + (mvr in ('pending', 'incomplete'))::int +
        (clearinghouse in ('pending', 'incomplete'))::int), 0)
       from fleet.driver where active),
    'drivers_with_pending', (select count(*) from fleet.driver where active and
        ('pending' in (application, drug_test, psp, mvr, clearinghouse)
         or 'incomplete' in (application, drug_test, psp, mvr, clearinghouse))));
$$;

-- ---------------------------------------------------------------- RLS and grants
alter table fleet.truck enable row level security;
alter table fleet.driver enable row level security;
alter table fleet.driver_ssn enable row level security;
alter table fleet.hiring_link enable row level security;
alter table fleet.truck force row level security;
alter table fleet.driver force row level security;
alter table fleet.driver_ssn force row level security;
alter table fleet.hiring_link force row level security;

do $$
declare tbl text;
begin
  foreach tbl in array array['truck', 'driver', 'hiring_link'] loop
    execute format($f$create policy %1$s_read on fleet.%1$s for select to authenticated
                      using (tenant_id = app.current_tenant_id() and app.has_permission('fleet.read'))$f$, tbl);
    execute format($f$create policy %1$s_insert on fleet.%1$s for insert to authenticated
                      with check (tenant_id = app.current_tenant_id() and app.has_permission('fleet.manage'))$f$, tbl);
    execute format($f$create policy %1$s_update on fleet.%1$s for update to authenticated
                      using (tenant_id = app.current_tenant_id() and app.has_permission('fleet.manage'))
                      with check (tenant_id = app.current_tenant_id() and app.has_permission('fleet.manage'))$f$, tbl);
    execute format($f$create policy %1$s_delete on fleet.%1$s for delete to authenticated
                      using (tenant_id = app.current_tenant_id() and app.has_permission('fleet.manage'))$f$, tbl);
  end loop;
end $$;

create policy driver_ssn_all on fleet.driver_ssn for all to authenticated
  using (tenant_id = app.current_tenant_id() and app.has_permission('driver.ssn'))
  with check (tenant_id = app.current_tenant_id() and app.has_permission('driver.ssn')
              and exists (select 1 from fleet.driver d where d.id = driver_id and d.tenant_id = app.current_tenant_id()));

grant select, insert, update, delete on fleet.truck, fleet.driver, fleet.driver_ssn, fleet.hiring_link to authenticated;
grant select on fleet.driver_list, fleet.truck_list to authenticated;
revoke all on function fleet.dashboard() from public, anon;
grant execute on function fleet.dashboard() to authenticated;
revoke all on function fleet.driver_guard(), fleet.ssn_sync(), fleet.tenant_seed(), fleet.touch() from public, anon, authenticated;
