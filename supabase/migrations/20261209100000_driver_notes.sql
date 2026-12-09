-- Driver notes: a dated log of notes for every driver (Drivers & Fleet → Driver Information).
-- Additive only. Read with fleet.read, write with fleet.manage, scoped to the signed-in company.

create table fleet.driver_note (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null default app.current_tenant_id() references app.tenant,
  driver_id uuid not null references fleet.driver on delete cascade,
  body text not null check (length(btrim(body)) between 1 and 5000),
  created_at timestamptz not null default now(),
  created_by uuid default auth.uid(),
  author_name text,
  updated_at timestamptz
);
create index driver_note_driver_idx on fleet.driver_note (driver_id, created_at desc);

-- Stamps the author on insert and the edit time on update; callers cannot fake either.
create function fleet.driver_note_stamp() returns trigger
language plpgsql security definer
set search_path = ''
as $$
begin
  if tg_op = 'INSERT' then
    new.created_at := now();
    new.created_by := auth.uid();
    new.updated_at := null;
    new.author_name := coalesce(
      (select nullif(btrim(p.display_name), '') from app.user_profile p where p.user_id = auth.uid()),
      (select u.email from auth.users u where u.id = auth.uid()));
  else
    new.id := old.id;
    new.tenant_id := old.tenant_id;
    new.driver_id := old.driver_id;
    new.created_at := old.created_at;
    new.created_by := old.created_by;
    new.author_name := old.author_name;
    new.updated_at := now();
  end if;
  return new;
end $$;
create trigger driver_note_stamp before insert or update on fleet.driver_note
  for each row execute function fleet.driver_note_stamp();

alter table fleet.driver_note enable row level security;
alter table fleet.driver_note force row level security;

create policy driver_note_read on fleet.driver_note for select to authenticated
  using (tenant_id = app.current_tenant_id() and app.has_permission('fleet.read'));
create policy driver_note_insert on fleet.driver_note for insert to authenticated
  with check (tenant_id = app.current_tenant_id() and app.has_permission('fleet.manage')
              and exists (select 1 from fleet.driver d where d.id = driver_id and d.tenant_id = app.current_tenant_id()));
create policy driver_note_update on fleet.driver_note for update to authenticated
  using (tenant_id = app.current_tenant_id() and app.has_permission('fleet.manage'))
  with check (tenant_id = app.current_tenant_id() and app.has_permission('fleet.manage'));
create policy driver_note_delete on fleet.driver_note for delete to authenticated
  using (tenant_id = app.current_tenant_id() and app.has_permission('fleet.manage'));

grant select, insert, update, delete on fleet.driver_note to authenticated;
revoke all on function fleet.driver_note_stamp() from public, anon, authenticated;
