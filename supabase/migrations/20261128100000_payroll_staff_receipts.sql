-- Weekly payments, matching the Google Sheet layout:
--  * Office staff get their own section (a company of kind 'staff'), kept apart from trucking companies.
--  * Each week tracks the pay received from every trucking company (amount + status).
-- Only schema `pay` changes; the expenses and fleet schemas are untouched.

alter table pay.company
  add column kind text not null default 'trucking' check (kind in ('trucking', 'staff'));

create type pay.receipt_status as enum ('not_received', 'partial', 'received');

create table pay.company_receipt (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null default app.current_tenant_id() references app.tenant,
  week_id uuid not null references pay.week on delete cascade,
  company_id uuid not null references pay.company,
  amount numeric(12,2),
  received_date date,
  status pay.receipt_status not null default 'not_received',
  notes text,
  updated_at timestamptz not null default now(),
  updated_by uuid default auth.uid()
);
create unique index company_receipt_uq on pay.company_receipt (week_id, company_id);
create trigger company_receipt_touch before update on pay.company_receipt for each row execute function pay.line_touch();

create function pay.receipt_is_empty(r pay.company_receipt) returns boolean
language sql immutable
set search_path = ''
as $$
  select coalesce(r.amount, 0) = 0 and r.received_date is null and r.status = 'not_received'
     and nullif(btrim(r.notes), '') is null;
$$;

create function pay.receipt_guard() returns trigger
language plpgsql security definer
set search_path = ''
as $$
begin
  if not exists (select 1 from pay.week w where w.id = new.week_id and w.tenant_id = new.tenant_id)
     or not exists (select 1 from pay.company c where c.id = new.company_id and c.tenant_id = new.tenant_id) then
    raise exception 'that week or company belongs to another account' using errcode = '23503';
  end if;
  return new;
end $$;
create trigger receipt_guard before insert or update of week_id, company_id, tenant_id on pay.company_receipt
  for each row execute function pay.receipt_guard();

create function pay.receipt_protect() returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if not pay.receipt_is_empty(old) then
    raise exception 'This company payment has an amount recorded, so it can''t be deleted. Clear it first.'
      using errcode = '23001';
  end if;
  return old;
end $$;
create trigger receipt_protect before delete on pay.company_receipt for each row execute function pay.receipt_protect();

-- A week with any recorded payment (driver or company) can't be deleted.
create or replace function pay.week_protect() returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if exists (select 1 from pay.line l where l.week_id = old.id and not pay.line_is_empty(l))
     or exists (select 1 from pay.company_receipt r where r.week_id = old.id and not pay.receipt_is_empty(r)) then
    raise exception 'This week has payment records, so it can''t be deleted.' using errcode = '23001';
  end if;
  return old;
end $$;

-- Removing a company keeps it (archived) when it has driver or company-payment history.
create or replace function pay.remove_company(p_company uuid) returns text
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
  delete from pay.company_receipt r where r.company_id = p_company and pay.receipt_is_empty(r);
  if kept or exists (select 1 from pay.line where company_id = p_company)
     or exists (select 1 from pay.company_receipt where company_id = p_company) then
    update pay.company set active = false where id = p_company;
    return 'archived';
  end if;
  delete from pay.company where id = p_company;
  return 'deleted';
end $$;

alter table pay.company_receipt enable row level security;
alter table pay.company_receipt force row level security;
create policy company_receipt_read on pay.company_receipt for select to authenticated
  using (tenant_id = app.current_tenant_id() and app.has_permission('payroll.read'));
create policy company_receipt_insert on pay.company_receipt for insert to authenticated
  with check (tenant_id = app.current_tenant_id() and app.has_permission('payroll.manage'));
create policy company_receipt_update on pay.company_receipt for update to authenticated
  using (tenant_id = app.current_tenant_id() and app.has_permission('payroll.manage'))
  with check (tenant_id = app.current_tenant_id() and app.has_permission('payroll.manage'));
create policy company_receipt_delete on pay.company_receipt for delete to authenticated
  using (tenant_id = app.current_tenant_id() and app.has_permission('payroll.manage'));

grant select, insert, update, delete on pay.company_receipt to authenticated;
grant execute on function pay.receipt_is_empty(pay.company_receipt) to authenticated;
revoke all on function pay.receipt_guard(), pay.receipt_protect() from public, anon, authenticated;
