-- Historical import (ADR 0021). Old Google-Sheet payment records are staged row by row, reviewed, and only
-- then written to pay.week / pay.line by pay.import_finalize. Nothing is guessed: every staged row keeps its
-- source reference (page and row of the original), the printed values, its flags and the reviewer's decision.
-- Existing payment amounts, formulas and percentages are not changed by this migration.

-- ---------------------------------------------------------------- permissions
insert into app.permission (key, description) values
  ('payroll.import', 'Review and finalize historical imports');
insert into app.role_permission (role_id, permission_key)
select r.id, 'payroll.import' from app.role r where r.key = 'owner' and r.tenant_id is null
on conflict do nothing;

-- ---------------------------------------------------------------- provenance on weeks and lines
alter table pay.week
  add column pay_date date,                                       -- the day the week was paid, when known
  add column source text not null default 'manual' check (source in ('manual', 'import'));
alter table pay.line
  add column paid_method text check (paid_method in ('cash', 'check', 'ach', 'zelle', 'wire', 'card', 'payment_app', 'other')),
  add column import_row_id uuid,                                  -- the staged source row this line came from
  add column source_values jsonb;                                 -- the values printed in the original sheet

-- The client may record how a driver was paid (needs payroll.edit); provenance is written only by the import.
create or replace function pay.line_permissions() returns trigger
language plpgsql
set search_path = ''
as $$
declare is_open boolean;
begin
  if current_user <> 'authenticated' then return new; end if;
  select pay.week_is_open(w.week_end) into is_open from pay.week w where w.id = new.week_id;
  if not coalesce(is_open, false) then perform pay.need('payroll.history_manage'); end if;

  if tg_op = 'INSERT' then
    if new.import_row_id is not null or new.source_values is not null then
      raise exception 'imported lines are created only by the historical import' using errcode = '42501';
    end if;
    perform pay.need('payroll.companies');
    if new.pct is distinct from pay.pct_for(new.company_id) then perform pay.need('payroll.pct'); end if;
    if not pay.line_is_empty(new) or new.paid_method is not null then perform pay.need('payroll.edit'); end if;
    if nullif(btrim(new.notes), '') is not null then perform pay.need('payroll.notes'); end if;
    return new;
  end if;

  if (old.import_row_id, old.source_values) is distinct from (new.import_row_id, new.source_values) then
    raise exception 'the source of an imported line can''t be changed' using errcode = '42501';
  end if;
  if old.week_id <> new.week_id then perform pay.need('payroll.history_manage'); end if;
  if (old.tenant_id, old.week_id, old.company_id, old.driver_id, old.driver_name, old.truck_number, old.sort)
     is distinct from (new.tenant_id, new.week_id, new.company_id, new.driver_id, new.driver_name, new.truck_number, new.sort) then
    perform pay.need('payroll.companies');
  end if;
  if old.pct is distinct from new.pct then perform pay.need('payroll.pct'); end if;
  if old.notes is distinct from new.notes then perform pay.need('payroll.notes'); end if;
  if (old.blocks, old.load_pay, old.fuel, old.deduction, old.tolls, old.credit, old.driver_payment, old.paid_amount, old.paid_date, old.status, old.paid_method)
     is distinct from (new.blocks, new.load_pay, new.fuel, new.deduction, new.tolls, new.credit, new.driver_payment, new.paid_amount, new.paid_date, new.status, new.paid_method) then
    perform pay.need('payroll.edit');
  end if;
  return new;
end $$;

-- ---------------------------------------------------------------- staging
create table pay.import_batch (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references app.tenant,
  source_name text not null,                 -- the original file name
  source_path text,                          -- the original file in storage bucket import-sources
  source_sha256 text,
  parser text not null,                      -- which parser and version read the file
  status text not null default 'review' check (status in ('review', 'finalized', 'cancelled')),
  summary jsonb not null default '{}',       -- counts and checks computed when the file was read
  created_at timestamptz not null default now(),
  created_by uuid,
  finalized_at timestamptz,
  finalized_by uuid
);

create table pay.import_company_map (
  batch_id uuid not null references pay.import_batch on delete cascade,
  tenant_id uuid not null references app.tenant,
  source_company text not null,              -- exactly as written in the sheet ('' when the sheet names none)
  company_id uuid references pay.company,    -- an existing company
  new_name text,                             -- or a company to create (archived, history only)
  new_kind text not null default 'trucking' check (new_kind in ('trucking', 'staff')),
  suggestion text,                           -- why the system proposed this, for the reviewer
  confirmed boolean not null default false,
  primary key (batch_id, source_company)
);

create table pay.import_driver_map (
  batch_id uuid not null references pay.import_batch on delete cascade,
  tenant_id uuid not null references app.tenant,
  source_company text not null,
  source_name text not null,
  driver_id uuid references pay.driver,      -- an existing driver of the mapped company
  new_name text,                             -- or a driver to create (archived) under the mapped company
  new_truck text,                            -- truck numbers are text so 007 stays 007
  suggestion text,
  confirmed boolean not null default false,
  primary key (batch_id, source_company, source_name)
);

create table pay.import_row (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references app.tenant,
  batch_id uuid not null references pay.import_batch on delete cascade,
  seq int not null,                          -- order in the original
  kind text not null check (kind in ('line', 'week_total', 'note')),
  block int not null,                        -- which weekly section of the original
  source_ref text not null,                  -- page:row in the original
  week_label text,                           -- the week heading exactly as printed
  week_basis text not null check (week_basis in ('label', 'inferred', 'none')),
  week_start date,                           -- proposed week (Sunday start), null when unknown
  pay_date date,                             -- proposed pay day, when the heading gives one
  source_company text not null default '',
  source_name text,
  source_truck text,
  v jsonb not null default '{}',             -- every printed value of the row
  target_pct numeric(6,3),
  target_status pay.payment_status,
  flags text[] not null default '{}',
  suggestion text check (suggestion in ('approve', 'exclude', 'review')),
  decision text not null default 'pending' check (decision in ('pending', 'approved', 'excluded')),
  decision_note text,
  decided_by uuid,
  decided_at timestamptz,
  line_id uuid references pay.line on delete set null,
  unique (batch_id, seq)
);
create index import_row_batch_idx on pay.import_row (batch_id, block);

create function pay.import_row_guard() returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if exists (select 1 from pay.import_batch b where b.id = coalesce(new.batch_id, old.batch_id) and b.status <> 'review') then
    raise exception 'This import is finalized; its records can''t be changed.' using errcode = '23001';
  end if;
  return coalesce(new, old);
end $$;
create trigger import_row_guard before update or delete on pay.import_row for each row
  when (current_setting('pay.finalizing', true) is distinct from 'on') execute function pay.import_row_guard();
create trigger import_cmap_guard before update or delete on pay.import_company_map for each row execute function pay.import_row_guard();
create trigger import_dmap_guard before update or delete on pay.import_driver_map for each row execute function pay.import_row_guard();

alter table pay.import_batch enable row level security;
alter table pay.import_company_map enable row level security;
alter table pay.import_driver_map enable row level security;
alter table pay.import_row enable row level security;
alter table pay.import_batch force row level security;
alter table pay.import_company_map force row level security;
alter table pay.import_driver_map force row level security;
alter table pay.import_row force row level security;
do $$
declare tbl text;
begin
  foreach tbl in array array['import_batch', 'import_company_map', 'import_driver_map', 'import_row'] loop
    execute format($f$create policy %1$s_read on pay.%1$s for select to authenticated
      using (tenant_id = (select app.current_tenant_id()) and (select app.has_permission('payroll.import')))$f$, tbl);
  end loop;
end $$;
-- Reads only; every change goes through the functions below.
grant select on pay.import_batch, pay.import_company_map, pay.import_driver_map, pay.import_row to authenticated;

-- ---------------------------------------------------------------- review actions
create function pay.import_batch_for_review(p_batch uuid) returns pay.import_batch
language plpgsql security definer
set search_path = ''
as $$
declare b pay.import_batch;
begin
  perform pay.need('payroll.import');
  select * into b from pay.import_batch where id = p_batch and tenant_id = app.current_tenant_id() for update;
  if b.id is null then raise exception 'That import was not found.' using errcode = 'P0002'; end if;
  if b.status <> 'review' then raise exception 'This import is already %.', b.status using errcode = '22023'; end if;
  return b;
end $$;

-- Approve or exclude rows (or put them back to pending). Excluding needs a reason; nothing is ever deleted.
create function pay.import_decide(p_batch uuid, p_rows uuid[], p_decision text, p_note text default null) returns int
language plpgsql security definer
set search_path = ''
as $$
declare b pay.import_batch := pay.import_batch_for_review(p_batch); n int;
begin
  if p_decision not in ('pending', 'approved', 'excluded') then raise exception 'invalid decision' using errcode = '22023'; end if;
  if p_decision = 'excluded' and coalesce(btrim(p_note), '') = '' then
    raise exception 'Say why these records are left out.' using errcode = '22023';
  end if;
  update pay.import_row set decision = p_decision, decision_note = nullif(btrim(p_note), ''),
         decided_by = app.current_user_id(), decided_at = now()
   where batch_id = b.id and id = any (p_rows) and kind = 'line' and decision is distinct from p_decision;
  get diagnostics n = row_count;
  if n > 0 then
    perform pay.audit(b.tenant_id, 'payroll_import', b.id, 'PayrollImportDecided', b.source_name,
      jsonb_build_object('decision', jsonb_build_array(null, p_decision), 'rows', jsonb_build_array(null, n), 'note', jsonb_build_array(null, p_note)));
  end if;
  return n;
end $$;

-- Set or confirm the week of one weekly section of the original.
create function pay.import_set_week(p_batch uuid, p_block int, p_week_start date, p_pay_date date default null) returns int
language plpgsql security definer
set search_path = ''
as $$
declare b pay.import_batch := pay.import_batch_for_review(p_batch); n int; old date;
begin
  if p_week_start is not null and extract(dow from p_week_start) <> (select week_start_dow from pay.settings where tenant_id = b.tenant_id) then
    raise exception 'A week must start on the week start day from Settings.' using errcode = '22023';
  end if;
  select week_start into old from pay.import_row where batch_id = b.id and block = p_block limit 1;
  update pay.import_row set week_start = p_week_start, pay_date = p_pay_date,
         flags = array_remove(array_remove(flags, 'week_inferred'), 'week_unknown') || case when p_week_start is null then array['week_unknown'] else '{}' end,
         week_basis = case when p_week_start is null then 'none' else week_basis end
   where batch_id = b.id and block = p_block;
  get diagnostics n = row_count;
  perform pay.audit(b.tenant_id, 'payroll_import', b.id, 'PayrollImportWeekSet', b.source_name || ' · section ' || p_block,
    jsonb_build_object('week_start', jsonb_build_array(old, p_week_start)));
  return n;
end $$;

create function pay.import_map_company(p_batch uuid, p_source text, p_company uuid, p_new_name text, p_kind text default 'trucking') returns void
language plpgsql security definer
set search_path = ''
as $$
declare b pay.import_batch := pay.import_batch_for_review(p_batch);
begin
  if (p_company is null) = (nullif(btrim(p_new_name), '') is null) then
    raise exception 'Choose an existing company or type a new company name.' using errcode = '22023';
  end if;
  if p_company is not null and not exists (select 1 from pay.company where id = p_company and tenant_id = b.tenant_id) then
    raise exception 'That company was not found.' using errcode = 'P0002';
  end if;
  update pay.import_company_map set company_id = p_company, new_name = nullif(btrim(p_new_name), ''),
         new_kind = coalesce(p_kind, 'trucking'), confirmed = true
   where batch_id = b.id and source_company = p_source;
  if not found then raise exception 'That company is not in this import.' using errcode = 'P0002'; end if;
  perform pay.audit(b.tenant_id, 'payroll_import', b.id, 'PayrollImportCompanyMapped', coalesce(nullif(p_source, ''), '(no company written)'),
    jsonb_build_object('company', jsonb_build_array(null, coalesce((select name from pay.company where id = p_company), p_new_name))));
end $$;

create function pay.import_map_driver(p_batch uuid, p_source_company text, p_source_name text, p_driver uuid, p_new_name text, p_new_truck text) returns void
language plpgsql security definer
set search_path = ''
as $$
declare b pay.import_batch := pay.import_batch_for_review(p_batch);
begin
  if (p_driver is null) = (nullif(btrim(p_new_name), '') is null) then
    raise exception 'Choose an existing driver or type the driver''s name.' using errcode = '22023';
  end if;
  if p_driver is not null and not exists (select 1 from pay.driver where id = p_driver and tenant_id = b.tenant_id) then
    raise exception 'That driver was not found.' using errcode = 'P0002';
  end if;
  update pay.import_driver_map set driver_id = p_driver, new_name = nullif(btrim(p_new_name), ''),
         new_truck = nullif(btrim(p_new_truck), ''), confirmed = true
   where batch_id = b.id and source_company = p_source_company and source_name = p_source_name;
  if not found then raise exception 'That driver is not in this import.' using errcode = 'P0002'; end if;
  perform pay.audit(b.tenant_id, 'payroll_import', b.id, 'PayrollImportDriverMapped', p_source_name || ' · ' || coalesce(nullif(p_source_company, ''), '(no company)'),
    jsonb_build_object('driver', jsonb_build_array(null, coalesce((select name from pay.driver where id = p_driver), p_new_name))));
end $$;

-- Totals per company and year: the original (every line row read), the rows approved, and what is in the website.
create function pay.import_reconciliation(p_batch uuid) returns jsonb
language plpgsql stable security definer
set search_path = ''
as $$
declare t uuid := app.current_tenant_id();
begin
  perform pay.need('payroll.import');
  return (
    with r as (
      select ir.*, coalesce(cm.new_name, c.name, nullif(ir.source_company, ''), '(no company)') as company,
             coalesce(to_char(ir.week_start, 'YYYY'), 'Unknown date') as yr
        from pay.import_row ir
        left join pay.import_company_map cm on cm.batch_id = ir.batch_id and cm.source_company = ir.source_company
        left join pay.company c on c.id = cm.company_id
       where ir.batch_id = p_batch and ir.tenant_id = t and ir.kind = 'line'
    ), agg as (
      select company, yr,
        count(*) as source_rows,
        sum(coalesce((v ->> 'load_pay')::numeric, 0)) as source_load_pay,
        sum(coalesce((v ->> 'paid')::numeric, 0)) as source_paid,
        sum(coalesce((v ->> 'driver_payed')::numeric, 0)) as source_driver_payed,
        count(*) filter (where decision = 'approved') as approved_rows,
        sum(coalesce((v ->> 'paid')::numeric, 0)) filter (where decision = 'approved') as approved_paid,
        count(*) filter (where decision = 'excluded') as excluded_rows,
        sum(coalesce((v ->> 'paid')::numeric, 0)) filter (where decision = 'excluded') as excluded_paid,
        count(*) filter (where decision = 'pending') as pending_rows,
        count(l.id) as imported_rows,
        sum(coalesce(l.load_pay, 0)) filter (where l.id is not null) as imported_load_pay,
        sum(coalesce(l.paid_amount, 0)) filter (where l.id is not null) as imported_paid
      from r left join pay.line l on l.id = r.line_id
      group by company, yr)
    select coalesce(jsonb_agg(to_jsonb(agg) order by yr, company), '[]'::jsonb) from agg);
end $$;

-- Writes every approved row to the weekly sheets in one transaction, or nothing at all.
create function pay.import_finalize(p_batch uuid) returns jsonb
language plpgsql security definer
set search_path = ''
as $$
declare
  b pay.import_batch := pay.import_batch_for_review(p_batch);
  r record; wid uuid; cid uuid; did uuid; lid uuid; existing pay.line;
  n_weeks int := 0; n_lines int := 0; n_companies int := 0; n_drivers int := 0; n_filled int := 0;
  problems text[];
begin
  perform pay.need('payroll.history_manage');
  -- Everything must be decided, mapped and dated.
  select array_agg(x) into problems from (
    select format('%s record(s) still need a decision', count(*)) x from pay.import_row
     where batch_id = b.id and kind = 'line' and decision = 'pending' having count(*) > 0
    union all
    select format('%s approved record(s) have no week', count(*)) from pay.import_row
     where batch_id = b.id and decision = 'approved' and week_start is null having count(*) > 0
    union all
    select format('company "%s" is not confirmed', coalesce(nullif(cm.source_company, ''), '(none written)')) from pay.import_company_map cm
     where cm.batch_id = b.id and not cm.confirmed
       and exists (select 1 from pay.import_row ir where ir.batch_id = b.id and ir.decision = 'approved' and ir.source_company = cm.source_company)
    union all
    select format('driver "%s" (%s) is not confirmed', dm.source_name, coalesce(nullif(dm.source_company, ''), 'no company')) from pay.import_driver_map dm
     where dm.batch_id = b.id and not dm.confirmed
       and exists (select 1 from pay.import_row ir where ir.batch_id = b.id and ir.decision = 'approved'
                     and ir.source_company = dm.source_company and ir.source_name = dm.source_name)) s;
  if problems is not null then
    raise exception 'Not ready to finalize: %', array_to_string(problems, '; ') using errcode = '22023';
  end if;

  perform set_config('pay.finalizing', 'on', true);

  -- Companies to create are kept archived: they hold history and don't join new weeks.
  for r in select * from pay.import_company_map where batch_id = b.id and company_id is null and new_name is not null loop
    select id into cid from pay.company where tenant_id = b.tenant_id and lower(btrim(name)) = lower(btrim(r.new_name));
    if cid is null then
      insert into pay.company (tenant_id, name, kind, active, sort) values (b.tenant_id, r.new_name, r.new_kind, false, 900) returning id into cid;
      n_companies := n_companies + 1;
    end if;
    update pay.import_company_map set company_id = cid where batch_id = b.id and source_company = r.source_company;
  end loop;

  for r in select dm.*, cm.company_id from pay.import_driver_map dm
             join pay.import_company_map cm on cm.batch_id = dm.batch_id and cm.source_company = dm.source_company
            where dm.batch_id = b.id and dm.driver_id is null and dm.new_name is not null loop
    select id into did from pay.driver where company_id = r.company_id and lower(btrim(name)) = lower(btrim(r.new_name))
       and truck_number is not distinct from r.new_truck;
    if did is null then
      insert into pay.driver (tenant_id, company_id, name, truck_number, active, sort)
      values (b.tenant_id, r.company_id, r.new_name, r.new_truck, false, 900) returning id into did;
      n_drivers := n_drivers + 1;
    end if;
    update pay.import_driver_map set driver_id = did where batch_id = b.id and source_company = r.source_company and source_name = r.source_name;
  end loop;

  for r in select ir.*, cm.company_id, dm.driver_id, d.name as driver_name, coalesce(ir.source_truck, d.truck_number) as truck
             from pay.import_row ir
             join pay.import_company_map cm on cm.batch_id = ir.batch_id and cm.source_company = ir.source_company
             join pay.import_driver_map dm on dm.batch_id = ir.batch_id and dm.source_company = ir.source_company and dm.source_name = ir.source_name
             join pay.driver d on d.id = dm.driver_id
            where ir.batch_id = b.id and ir.decision = 'approved' and ir.kind = 'line'
            order by ir.week_start, ir.seq loop
    if (select company_id from pay.driver where id = r.driver_id) <> r.company_id then
      raise exception 'Row % (%): the chosen driver belongs to a different company than the one mapped.', r.source_ref, r.source_name using errcode = '22023';
    end if;
    select id into wid from pay.week where tenant_id = b.tenant_id and week_start = r.week_start;
    if wid is null then
      insert into pay.week (tenant_id, week_start, formulas, pay_date, source, created_by)
      values (b.tenant_id, r.week_start, (select formulas from pay.settings where tenant_id = b.tenant_id), r.pay_date, 'import', app.current_user_id())
      returning id into wid;
      n_weeks := n_weeks + 1;
    elsif r.pay_date is not null then
      update pay.week set pay_date = r.pay_date where id = wid and pay_date is null;
    end if;

    select * into existing from pay.line where week_id = wid and driver_id = r.driver_id;
    if existing.import_row_id is not null then
      -- Two rows of the original go to the same person in the same week. Never add them together silently.
      raise exception 'Rows % and % both go to % in week %. The website keeps one line per person per week: match one of them to a different person, or leave one out.',
        (select source_ref from pay.import_row where id = existing.import_row_id), r.source_ref, r.driver_name, r.week_start using errcode = '23505';
    end if;
    if existing.id is not null and not pay.line_is_empty(existing) then
      raise exception 'Row % (% in week %) would overwrite a payment already entered on the website. Exclude it or clear that line first.',
        r.source_ref, r.driver_name, r.week_start using errcode = '23505';
    end if;
    if existing.id is not null then
      update pay.line set
        company_id = r.company_id, driver_name = r.driver_name, truck_number = r.truck,
        blocks = case when (r.v ->> 'blocks') ~ '^\d+(\.\d+)?$' then (r.v ->> 'blocks')::numeric end,
        load_pay = (r.v ->> 'load_pay')::numeric, pct = coalesce(r.target_pct, existing.pct), fuel = (r.v ->> 'fuel')::numeric,
        deduction = (r.v ->> 'deduction')::numeric, tolls = (r.v ->> 'tolls')::numeric, credit = (r.v ->> 'credit')::numeric,
        driver_payment = (r.v ->> 'driver_payed')::numeric, paid_amount = (r.v ->> 'paid')::numeric,
        status = coalesce(r.target_status, 'not_paid'), notes = nullif(r.v ->> 'note', ''),
        import_row_id = r.id, source_values = r.v
      where id = existing.id returning id into lid;
      n_filled := n_filled + 1;
    else
      insert into pay.line (tenant_id, week_id, company_id, driver_id, driver_name, truck_number, sort, blocks, load_pay, pct, fuel,
                            deduction, tolls, credit, driver_payment, paid_amount, status, notes, import_row_id, source_values)
      values (b.tenant_id, wid, r.company_id, r.driver_id, r.driver_name, r.truck, r.seq,
              case when (r.v ->> 'blocks') ~ '^\d+(\.\d+)?$' then (r.v ->> 'blocks')::numeric end,
              (r.v ->> 'load_pay')::numeric, coalesce(r.target_pct, pay.pct_for(r.company_id)), (r.v ->> 'fuel')::numeric,
              (r.v ->> 'deduction')::numeric, (r.v ->> 'tolls')::numeric, (r.v ->> 'credit')::numeric,
              (r.v ->> 'driver_payed')::numeric, (r.v ->> 'paid')::numeric, coalesce(r.target_status, 'not_paid'),
              nullif(r.v ->> 'note', ''), r.id, r.v)
      returning id into lid;
      n_lines := n_lines + 1;
    end if;
    update pay.import_row set line_id = lid where id = r.id;
  end loop;

  update pay.import_batch set status = 'finalized', finalized_at = now(), finalized_by = app.current_user_id() where id = b.id;
  perform pay.audit(b.tenant_id, 'payroll_import', b.id, 'PayrollImportFinalized', b.source_name,
    jsonb_build_object('weeks_created', jsonb_build_array(null, n_weeks), 'lines_created', jsonb_build_array(null, n_lines),
                       'lines_filled', jsonb_build_array(null, n_filled), 'companies_created', jsonb_build_array(null, n_companies),
                       'drivers_created', jsonb_build_array(null, n_drivers)));
  return jsonb_build_object('weeks_created', n_weeks, 'lines_created', n_lines, 'lines_filled', n_filled,
                            'companies_created', n_companies, 'drivers_created', n_drivers);
end $$;

revoke all on function pay.import_batch_for_review(uuid), pay.import_row_guard() from public, anon, authenticated;
revoke all on function pay.import_decide(uuid, uuid[], text, text), pay.import_set_week(uuid, int, date, date),
  pay.import_map_company(uuid, text, uuid, text, text), pay.import_map_driver(uuid, text, text, uuid, text, text),
  pay.import_reconciliation(uuid), pay.import_finalize(uuid) from public, anon;
grant execute on function pay.import_decide(uuid, uuid[], text, text), pay.import_set_week(uuid, int, date, date),
  pay.import_map_company(uuid, text, uuid, text, text), pay.import_map_driver(uuid, text, text, uuid, text, text),
  pay.import_reconciliation(uuid), pay.import_finalize(uuid) to authenticated;

-- ---------------------------------------------------------------- the original file, kept for reference
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('import-sources', 'import-sources', false, 52428800, null)
on conflict (id) do nothing;
-- Path <tenant_id>/<batch_id>/<file>. Read only; files are placed by the import loader (service role).
create policy import_sources_read on storage.objects for select to authenticated
  using (bucket_id = 'import-sources'
         and (storage.foldername(name))[1] = (select app.current_tenant_id())::text
         and (select app.has_permission('payroll.import')));
