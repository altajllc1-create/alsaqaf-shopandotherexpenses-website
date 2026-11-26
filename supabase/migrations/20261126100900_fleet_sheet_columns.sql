-- Match the truck sheet: its own status words and the Inspection / Registration-expiration columns.
-- Green: cab, installed · Yellow: checking · Red: no_registration, none, not_installed, no_inspection
alter type fleet.truck_status add value if not exists 'cab';
alter type fleet.truck_status add value if not exists 'installed';
alter type fleet.truck_status add value if not exists 'checking';
alter type fleet.truck_status add value if not exists 'no_registration';
alter type fleet.truck_status add value if not exists 'none';
alter type fleet.truck_status add value if not exists 'not_installed';
alter type fleet.truck_status add value if not exists 'no_inspection';

alter table fleet.truck
  add column inspection fleet.truck_status not null default 'pending',
  add column registration_expiration date;

-- truck_list selected t.* when it was created, so recreate it to include the new columns.
drop view fleet.truck_list;
create view fleet.truck_list with (security_invoker = true) as
select t.*,
       a.driver_names, a.driver_ids, coalesce(a.n, 0) as active_drivers
  from fleet.truck t
  left join lateral (
    select string_agg(d.name, ', ' order by d.name) as driver_names, array_agg(d.id) as driver_ids, count(*) as n
      from fleet.driver d where d.truck_id = t.id and d.active) a on true;
grant select on fleet.truck_list to authenticated;
