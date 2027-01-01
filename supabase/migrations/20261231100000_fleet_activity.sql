-- Activity history for Drivers & Fleet: who changed what, and when. Additive only.
-- Written only by triggers; nobody can edit or delete entries through the API.
-- SSN, date of birth, CDL number and note text are never copied here: only the fact that they changed.
create table fleet.activity (
  id bigint generated always as identity primary key,
  tenant_id uuid not null,               -- no FK: history outlives the records it describes
  at timestamptz not null default now(),
  actor uuid,
  actor_name text,
  action text not null check (action in ('added', 'changed', 'deleted')),
  entity text not null,
  entity_id uuid not null,
  label text,
  changes jsonb not null default '{}'
);
create index activity_recent_idx on fleet.activity (tenant_id, id desc);
create index activity_entity_idx on fleet.activity (entity_id, id desc);

create function fleet.log_activity() returns trigger
language plpgsql security definer
set search_path = ''
as $$
declare
  o jsonb := case when tg_op = 'INSERT' then '{}'::jsonb else to_jsonb(old) end;
  n jsonb := case when tg_op = 'DELETE' then '{}'::jsonb else to_jsonb(new) end;
  r jsonb := case when tg_op = 'DELETE' then to_jsonb(old) else to_jsonb(new) end;
  diff jsonb := '{}';
  k text;
  a text; b text;
  ent text := tg_table_name;
  eid uuid := (r ->> 'id')::uuid;
  lbl text;
begin
  if ent = 'driver_note' then
    eid := (r ->> 'driver_id')::uuid;
    select d.name into lbl from fleet.driver d where d.id = eid;
    if lbl is null then return null; end if;  -- removed together with its driver
  else
    lbl := coalesce(r ->> 'name', r ->> 'unit_number', r ->> 'label');
    if tg_op = 'UPDATE' then
      for k in select jsonb_object_keys(n) loop
        continue when k in ('id', 'tenant_id', 'created_at', 'updated_at') or (n -> k) is not distinct from (o -> k);
        a := o ->> k; b := n ->> k;
        if k in ('ssn_last4', 'date_of_birth', 'cdl_number') then
          diff := diff || jsonb_build_object(k, jsonb_build_object('hidden', true));
          continue;
        end if;
        if k = 'truck_id' then
          select t.unit_number into a from fleet.truck t where t.id = (o ->> k)::uuid;
          select t.unit_number into b from fleet.truck t where t.id = (n ->> k)::uuid;
        end if;
        diff := diff || jsonb_build_object(k, jsonb_build_object('from', a, 'to', b));
      end loop;
      if diff = '{}' then return null; end if;
    end if;
  end if;
  insert into fleet.activity (tenant_id, actor, actor_name, action, entity, entity_id, label, changes)
  values ((r ->> 'tenant_id')::uuid, auth.uid(),
    coalesce((select nullif(btrim(p.display_name), '') from app.user_profile p where p.user_id = auth.uid()),
             (select u.email from auth.users u where u.id = auth.uid())),
    case tg_op when 'INSERT' then 'added' when 'UPDATE' then 'changed' else 'deleted' end, ent, eid, lbl, diff);
  return null;
end $$;
revoke all on function fleet.log_activity() from public, anon, authenticated;

create trigger zz_activity after insert or update or delete on fleet.driver for each row execute function fleet.log_activity();
create trigger zz_activity after insert or update or delete on fleet.truck for each row execute function fleet.log_activity();
create trigger zz_activity after insert or update or delete on fleet.hiring_link for each row execute function fleet.log_activity();
create trigger zz_activity after insert or update or delete on fleet.driver_note for each row execute function fleet.log_activity();

alter table fleet.activity enable row level security;
alter table fleet.activity force row level security;
create policy activity_read on fleet.activity for select to authenticated
  using (tenant_id = app.current_tenant_id() and (app.has_permission('audit.read') or app.has_permission('fleet.manage')));
revoke all on fleet.activity from public, anon, authenticated;
grant select on fleet.activity to authenticated;
