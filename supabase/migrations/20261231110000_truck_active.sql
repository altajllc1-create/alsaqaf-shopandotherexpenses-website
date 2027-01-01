-- Trucks can be made inactive (sold, in repair, parked) without deleting them. Additive only: every truck stays active.
alter table fleet.truck
  add column active boolean not null default true,
  add column inactive_reason text check (inactive_reason is null or length(inactive_reason) <= 200),
  add column inactive_since date;

create function fleet.truck_active_guard() returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if new.active then
    new.inactive_reason := null;
    new.inactive_since := null;
  elsif tg_op = 'INSERT' or old.active then
    new.inactive_since := (now() at time zone 'America/New_York')::date;  -- the office's date, not UTC
  else
    new.inactive_since := old.inactive_since;
  end if;
  return new;
end $$;
create trigger truck_active_guard before insert or update on fleet.truck for each row execute function fleet.truck_active_guard();

-- An inactive truck has no driver: making it inactive frees whoever had it.
create function fleet.truck_release_drivers() returns trigger
language plpgsql security definer
set search_path = ''
as $$
begin
  update fleet.driver set truck_id = null where truck_id = new.id;
  return null;
end $$;
create trigger truck_release_drivers after update of active on fleet.truck
  for each row when (old.active and not new.active) execute function fleet.truck_release_drivers();

create function fleet.driver_truck_active() returns trigger
language plpgsql security definer
set search_path = ''
as $$
begin
  if new.truck_id is not null and exists (select 1 from fleet.truck t where t.id = new.truck_id and not t.active) then
    raise exception 'That truck is inactive. Make it active before assigning a driver.' using errcode = '23514';
  end if;
  return new;
end $$;
create trigger driver_truck_active before insert or update of truck_id on fleet.driver
  for each row execute function fleet.driver_truck_active();
revoke all on function fleet.truck_active_guard(), fleet.truck_release_drivers(), fleet.driver_truck_active() from public, anon, authenticated;

-- Give a truck to one driver (or to nobody) in a single step. Runs with the caller's own permissions.
create function fleet.assign_truck(p_truck uuid, p_driver uuid) returns void
language plpgsql
set search_path = ''
as $$
begin
  update fleet.driver set truck_id = null where truck_id = p_truck and id is distinct from p_driver;
  if p_driver is not null then
    update fleet.driver set truck_id = p_truck where id = p_driver;
    if not found then raise exception 'You don''t have permission to make this change.' using errcode = '42501'; end if;
  end if;
end $$;
revoke all on function fleet.assign_truck(uuid, uuid) from public, anon;
grant execute on function fleet.assign_truck(uuid, uuid) to authenticated;

-- Same view with the new columns added at the end.
create or replace view fleet.truck_list with (security_invoker = true) as
select t.id, t.tenant_id, t.unit_number, t.vin, t.year, t.make, t.model, t.plate_number, t.registration, t.nys_inspection,
       t.stickers, t.eld, t.insurance, t.inspection_expiration, t.notes, t.created_at, t.updated_at, t.inspection,
       t.registration_expiration, a.driver_names, a.driver_ids, coalesce(a.n, 0) as active_drivers,
       t.active, t.inactive_reason, t.inactive_since
  from fleet.truck t
  left join lateral (
    select string_agg(d.name, ', ' order by d.name) as driver_names, array_agg(d.id) as driver_ids, count(*) as n
      from fleet.driver d where d.truck_id = t.id and d.active) a on true;

-- Only active trucks count as available.
CREATE OR REPLACE FUNCTION fleet.dashboard()
 RETURNS jsonb
 LANGUAGE sql
 STABLE
 SET search_path TO ''
AS $function$
  select jsonb_build_object(
    'drivers', (select count(*) from fleet.driver),
    'active_drivers', (select count(*) from fleet.driver where active),
    'trucks', (select count(*) from fleet.truck),
    'available_trucks', (select count(*) from fleet.truck t
                          where t.active and not exists (select 1 from fleet.driver d where d.truck_id = t.id and d.active)),
    'pending_requirements', (select coalesce(sum(
        (application in ('pending', 'incomplete'))::int + (drug_test in ('pending', 'incomplete'))::int +
        (psp in ('pending', 'incomplete'))::int + (mvr in ('pending', 'incomplete'))::int +
        (clearinghouse in ('pending', 'incomplete'))::int), 0)
       from fleet.driver where active),
    'drivers_with_pending', (select count(*) from fleet.driver where active and
        ('pending' in (application, drug_test, psp, mvr, clearinghouse)
         or 'incomplete' in (application, drug_test, psp, mvr, clearinghouse))));
$function$;
