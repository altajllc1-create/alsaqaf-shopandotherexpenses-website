-- Truck Expenses redesign: a Notes field, and the totals behind the new Dashboard, Trucks and Reports pages.
--
-- Additive only: nullable columns (expense notes; deleted_at on shops and trucks), the list view gains `notes` at the end (and notes become
-- searchable), api.save_expense accepts `notes`, and two read-only functions are added.
-- Existing rows are not modified. Read functions are SECURITY INVOKER, so the caller's RLS applies.

alter table app.expense add column notes text check (notes is null or length(notes) <= 4000);
alter table app.vendor add column deleted_at timestamptz;
alter table app.unit add column deleted_at timestamptz;

create or replace view app.expense_list with (security_invoker = true) as
select e.id, e.tenant_id, e.branch_id, e.number, e.status, e.expense_date, e.description, e.currency,
       e.subtotal_minor::text as subtotal_minor, e.tax_minor::text as tax_minor,
       e.total_minor::text as total_minor, e.paid_minor::text as paid_minor,
       (e.total_minor - e.paid_minor)::text as open_minor,
       e.total_minor as total_sort,
       e.unit_id, u.unit_number, e.vendor_id, v.name as vendor_name,
       e.created_by, e.created_at, e.submitted_by, e.version, e.legacy_id,
       coalesce(g.groups, array[]::text[]) as groups,
       g.category_names,
       (select count(*) from app.attachment a where a.expense_id = e.id) as attachment_count,
       lower(concat_ws(' ', e.number, e.description, u.unit_number, v.name, e.expense_date::text, e.notes, g.category_names)) as search_text,
       e.notes
  from app.expense e
  left join app.unit u on u.id = e.unit_id
  left join app.vendor v on v.id = e.vendor_id
  left join lateral (
    select array_agg(distinct c."group"::text) as groups, string_agg(distinct c.name_en, ', ') as category_names
      from app.expense_line l join app.expense_category c on c.id = l.category_id
     where l.expense_id = e.id) g on true;

-- Same as 20261129100000, plus the optional `notes` field.
create or replace function api.save_expense(p_id uuid, p_expected_version int, p jsonb, p_paid boolean default false) returns jsonb
language plpgsql security definer
set search_path = ''
as $$
declare
  t uuid := app.my_tenant(); h record; e app.expense; eid uuid; before jsonb; paid_on date;
  key text := p ->> 'idempotency_key'; body jsonb := p - 'idempotency_key'; prior jsonb; res jsonb;
  v_notes text := nullif(btrim(coalesce(p ->> 'notes', '')), '');
begin
  perform app.only_keys(p, array['idempotency_key', 'expense_date', 'vendor_id', 'unit_id', 'description', 'notes', 'lines']);
  if length(v_notes) > 4000 then perform app.fail('notes are too long (max 4000 characters)'); end if;
  if p_paid then perform app.require_permission('payment.record'); end if;

  if p_id is null then
    prior := app.idem_lookup(t, key, 'save_expense', body || jsonb_build_object('paid', p_paid));
    if prior is not null then return prior; end if;
    h := app.validate_header(t, p - 'notes');
    perform app.require_permission('expense.create', h.branch);
    insert into app.expense (tenant_id, branch_id, number, expense_date, vendor_id, unit_id, currency, description, notes, created_by)
    values (t, h.branch, app.next_expense_number(t), h.edate, h.vendor, h.unit,
            (select base_currency from app.tenant where id = t), h.descr, v_notes, app.current_user_id())
    returning expense.id into eid;
    perform app.write_expense_lines(t, eid, p -> 'lines', h.unit);
    perform app.append_event(t, 'expense', eid, 'ExpenseDrafted', app.expense_json(eid), null, app.expense_json(eid));
    perform app.finalise_expense(t, eid, p_paid, null, 'Saved');
    res := app.expense_json(eid);
    perform app.idem_store(t, key, 'save_expense', body || jsonb_build_object('paid', p_paid), res);
    return res;
  end if;

  e := app.lock_expense(t, p_id);
  if e.status = 'voided' then perform app.fail('this expense was deleted; restore it first', '23514'); end if;
  if e.status in ('draft', 'rejected') then
    perform app.require_permission('expense.create', e.branch_id);
    if e.created_by <> app.current_user_id() and not app.has_permission('expense.read_all') then
      perform app.fail('you can only edit your own expenses', '42501');
    end if;
  else
    perform app.require_permission('expense.void', e.branch_id);
  end if;
  if e.version <> p_expected_version then
    perform app.fail('this expense was changed by someone else; reload and try again', '40001');
  end if;
  if e.paid_minor > 0 and not p_paid then perform app.require_permission('payment.record'); end if;

  before := app.expense_json(p_id);
  h := app.validate_header(t, (p - 'notes') || jsonb_build_object('branch_id', e.branch_id::text));

  paid_on := app.unpay_expense(t, p_id, 'Expense edited');
  select * into e from app.expense where id = p_id;
  if e.status = 'approved' then
    perform app.reverse_expense_entries(t, p_id, 'Edited ' || e.number, null);
  end if;
  if e.status in ('submitted') then
    update app.expense set status = 'rejected', rejected_at = now(), rejected_by = app.current_user_id(),
                           rejection_reason = 'edited' where id = p_id;
  end if;
  update app.expense set status = 'draft', rejected_at = null, rejected_by = null, rejection_reason = null where id = p_id;
  update app.expense
     set expense_date = h.edate, vendor_id = h.vendor, unit_id = h.unit, description = h.descr, notes = v_notes,
         updated_at = now(), updated_by = app.current_user_id()
   where id = p_id;
  perform app.write_expense_lines(t, p_id, p -> 'lines', h.unit);
  perform app.append_event(t, 'expense', p_id, 'ExpenseEdited', app.expense_json(p_id), before, app.expense_json(p_id));
  perform app.finalise_expense(t, p_id, p_paid, paid_on, 'Edited');
  return app.expense_json(p_id);
end $$;

-- Dashboard: this week (Sunday start) / month / year / all-time totals, and the same per truck.
-- p_today comes from the browser so "today" is the user's local date, not the server's.
create function api.expense_dashboard(p_today date default null) returns jsonb
language sql stable
set search_path = ''
as $$
  with d as (
    select coalesce(p_today, current_date) as today),
  r as (
    select d.today,
           d.today - extract(dow from d.today)::int as week_from,
           date_trunc('month', d.today)::date as month_from,
           date_trunc('year', d.today)::date as year_from
      from d),
  f as (
    select x.unit_id, x.expense_date, x.total_sort
      from app.expense_list x
     where x.status not in ('voided', 'draft', 'submitted', 'rejected')),
  per_unit as (
    select f.unit_id,
           count(*) as n,
           coalesce(sum(f.total_sort), 0) as all_t,
           coalesce(sum(f.total_sort) filter (where f.expense_date >= r.year_from and f.expense_date <= r.today), 0) as year_t,
           coalesce(sum(f.total_sort) filter (where f.expense_date >= r.month_from and f.expense_date <= r.today), 0) as month_t,
           coalesce(sum(f.total_sort) filter (where f.expense_date >= r.week_from and f.expense_date <= r.today), 0) as week_t,
           count(*) filter (where f.expense_date >= r.year_from and f.expense_date <= r.today) as year_n,
           max(f.expense_date) as last_date
      from f cross join r
     group by f.unit_id),
  units as (
    -- deleted trucks stay only while they have expenses (their money still counts)
    select u.id as unit_id, u.unit_number, u.status::text as status, u.deleted_at is not null as deleted,
           coalesce(p.n, 0) n, coalesce(p.all_t, 0) all_t, coalesce(p.year_t, 0) year_t,
           coalesce(p.month_t, 0) month_t, coalesce(p.week_t, 0) week_t, coalesce(p.year_n, 0) year_n, p.last_date
      from app.unit u left join per_unit p on p.unit_id = u.id
     where u.deleted_at is null or p.n > 0
    union all
    select null, null, null, false, p.n, p.all_t, p.year_t, p.month_t, p.week_t, p.year_n, p.last_date
      from per_unit p where p.unit_id is null)
  select jsonb_build_object(
    'today', r.today, 'week_from', r.week_from, 'month_from', r.month_from, 'year_from', r.year_from,
    'week',  jsonb_build_object('count', (select count(*) from f where expense_date between r.week_from and r.today),
                                'total_minor', (select coalesce(sum(total_sort), 0) from f where expense_date between r.week_from and r.today)::text),
    'month', jsonb_build_object('count', (select count(*) from f where expense_date between r.month_from and r.today),
                                'total_minor', (select coalesce(sum(total_sort), 0) from f where expense_date between r.month_from and r.today)::text),
    'year',  jsonb_build_object('count', (select count(*) from f where expense_date between r.year_from and r.today),
                                'total_minor', (select coalesce(sum(total_sort), 0) from f where expense_date between r.year_from and r.today)::text),
    'all',   jsonb_build_object('count', (select count(*) from f),
                                'total_minor', (select coalesce(sum(total_sort), 0) from f)::text),
    'units', coalesce((select jsonb_agg(jsonb_build_object(
                 'unit_id', unit_id, 'unit_number', unit_number, 'status', status, 'deleted', deleted, 'count', n, 'year_count', year_n,
                 'week_minor', week_t::text, 'month_minor', month_t::text, 'year_minor', year_t::text,
                 'all_minor', all_t::text, 'last_date', last_date)
               order by year_t desc, all_t desc, unit_number) from units), '[]'::jsonb))
  from r
$$;

-- Report totals grouped by week (Sunday start) / month / year / truck / shop / category for a date range.
-- Category totals add up expense lines, so a bill split across categories counts in each.
create function api.expense_report(p_dim text, p_from date default null, p_to date default null,
                                   p_unit uuid default null, p_vendor uuid default null)
returns table (key text, label text, count bigint, total_minor text)
language plpgsql stable
set search_path = ''
as $$
begin
  if p_dim not in ('week', 'month', 'year', 'unit', 'vendor', 'category') then
    raise exception 'unknown report: %', p_dim using errcode = '22023';
  end if;
  if p_dim = 'category' then
    return query
    select c.key::text, c.name_en::text, count(distinct x.id), sum(l.total_minor)::text
      from app.expense_list x
      join app.expense_line l on l.expense_id = x.id
      join app.expense_category c on c.id = l.category_id
     where x.status not in ('voided', 'draft', 'submitted', 'rejected')
       and (p_from is null or x.expense_date >= p_from) and (p_to is null or x.expense_date <= p_to)
       and (p_unit is null or x.unit_id = p_unit) and (p_vendor is null or x.vendor_id = p_vendor)
     group by c.key, c.name_en
     order by sum(l.total_minor) desc;
    return;
  end if;
  return query
  with f as (
    select x.* from app.expense_list x
     where x.status not in ('voided', 'draft', 'submitted', 'rejected')
       and (p_from is null or x.expense_date >= p_from) and (p_to is null or x.expense_date <= p_to)
       and (p_unit is null or x.unit_id = p_unit) and (p_vendor is null or x.vendor_id = p_vendor)),
  g as (
    select case p_dim
             when 'week'  then (f.expense_date - extract(dow from f.expense_date)::int)::text
             when 'month' then to_char(f.expense_date, 'YYYY-MM')
             when 'year'  then to_char(f.expense_date, 'YYYY')
             when 'unit'  then coalesce(f.unit_id::text, '')
             else coalesce(f.vendor_id::text, '') end as k,
           case p_dim when 'unit' then f.unit_number when 'vendor' then f.vendor_name else null end as lbl,
           f.total_sort
      from f)
  select g.k, max(g.lbl), count(*), sum(g.total_sort)::text
    from g group by g.k
   order by case when p_dim in ('week', 'month', 'year') then g.k end desc,
            sum(g.total_sort) desc;
end $$;

revoke all on function api.expense_dashboard(date) from public, anon;
grant execute on function api.expense_dashboard(date) to authenticated;
revoke all on function api.expense_report(text, date, date, uuid, uuid) from public, anon;
grant execute on function api.expense_report(text, date, date, uuid, uuid) to authenticated;

-- ---------------------------------------------------------------- delete / restore shops and trucks
-- "Delete" hides a shop or truck from every list and form. Its past expenses keep pointing at it, so
-- they still show its name and still count in totals. Adding the same name again brings it back.


create function api.delete_vendor(p_id uuid) returns jsonb
language plpgsql security definer
set search_path = ''
as $$
declare t uuid := app.my_tenant(); v app.vendor;
begin
  perform app.require_permission('vendor.manage');
  update app.vendor set deleted_at = now(), is_active = false, updated_at = now(), updated_by = app.current_user_id()
   where tenant_id = t and id = p_id and deleted_at is null returning * into v;
  if not found then perform app.fail('shop not found', 'P0002'); end if;
  perform app.append_event(t, 'vendor', p_id, 'VendorDeleted', jsonb_build_object('name', v.name));
  return to_jsonb(v);
end $$;

create function api.restore_vendor(p_id uuid) returns jsonb
language plpgsql security definer
set search_path = ''
as $$
declare t uuid := app.my_tenant(); v app.vendor;
begin
  perform app.require_permission('vendor.manage');
  update app.vendor set deleted_at = null, is_active = true, updated_at = now(), updated_by = app.current_user_id()
   where tenant_id = t and id = p_id and deleted_at is not null returning * into v;
  if not found then perform app.fail('shop not found', 'P0002'); end if;
  perform app.append_event(t, 'vendor', p_id, 'VendorRestored', jsonb_build_object('name', v.name));
  return to_jsonb(v);
end $$;

create function api.delete_unit(p_id uuid) returns jsonb
language plpgsql security definer
set search_path = ''
as $$
declare t uuid := app.my_tenant(); u app.unit;
begin
  select * into u from app.unit where tenant_id = t and id = p_id and deleted_at is null for update;
  if not found then perform app.fail('truck not found', 'P0002'); end if;
  perform app.require_permission('unit.manage', u.branch_id);
  update app.unit set deleted_at = now(), updated_at = now(), updated_by = app.current_user_id() where id = p_id returning * into u;
  perform app.append_event(t, 'unit', p_id, 'UnitDeleted', jsonb_build_object('unit_number', u.unit_number));
  return to_jsonb(u);
end $$;

create function api.restore_unit(p_id uuid) returns jsonb
language plpgsql security definer
set search_path = ''
as $$
declare t uuid := app.my_tenant(); u app.unit;
begin
  select * into u from app.unit where tenant_id = t and id = p_id and deleted_at is not null for update;
  if not found then perform app.fail('truck not found', 'P0002'); end if;
  perform app.require_permission('unit.manage', u.branch_id);
  update app.unit set deleted_at = null, updated_at = now(), updated_by = app.current_user_id() where id = p_id returning * into u;
  perform app.append_event(t, 'unit', p_id, 'UnitRestored', jsonb_build_object('unit_number', u.unit_number));
  return to_jsonb(u);
end $$;

-- Adding a name that was deleted brings the old one back instead of failing as a duplicate.
create or replace function api.register_unit(p jsonb) returns jsonb
language plpgsql security definer
set search_path = ''
as $$
declare t uuid := app.my_tenant(); u app.unit; b uuid;
begin
  perform app.only_keys(p, array['branch_id', 'unit_number', 'kind', 'vin', 'plate', 'plate_state', 'make', 'model', 'model_year']);
  b := coalesce(nullif(p ->> 'branch_id', '')::uuid, app.default_branch(t));
  perform app.require_permission('unit.manage', b);
  select * into u from app.unit where tenant_id = t and lower(unit_number) = lower(btrim(p ->> 'unit_number'));
  if found and u.deleted_at is not null then
    return api.restore_unit(u.id);
  elsif found then
    perform app.fail('a unit with that number already exists', '23505');
  end if;
  insert into app.unit (tenant_id, branch_id, unit_number, kind, vin, plate, plate_state, make, model, model_year, created_by)
  values (t, b, btrim(p ->> 'unit_number'), coalesce(nullif(p ->> 'kind', ''), 'other')::app.unit_kind,
          nullif(p ->> 'vin', ''), nullif(p ->> 'plate', ''), nullif(p ->> 'plate_state', ''),
          nullif(p ->> 'make', ''), nullif(p ->> 'model', ''), nullif(p ->> 'model_year', '')::smallint, app.current_user_id())
  returning * into u;
  perform app.append_event(t, 'unit', u.id, 'UnitRegistered', to_jsonb(u));
  return to_jsonb(u);
end $$;

create or replace function api.register_vendor(p jsonb) returns jsonb
language plpgsql security definer
set search_path = ''
as $$
declare t uuid := app.my_tenant(); v app.vendor;
begin
  perform app.only_keys(p, array['name', 'kind', 'phone', 'email', 'tax_id', 'payment_terms_days']);
  perform app.require_permission('vendor.manage');
  select * into v from app.vendor where tenant_id = t and lower(name) = lower(btrim(p ->> 'name'));
  if found and v.deleted_at is not null then
    return api.restore_vendor(v.id);
  elsif found then
    perform app.fail('a vendor with that name already exists', '23505');
  end if;
  insert into app.vendor (tenant_id, name, kind, phone, email, tax_id, payment_terms_days, created_by)
  values (t, btrim(p ->> 'name'), coalesce(nullif(p ->> 'kind', ''), 'other')::app.vendor_kind, nullif(p ->> 'phone', ''),
          nullif(p ->> 'email', ''), nullif(p ->> 'tax_id', ''), coalesce(nullif(p ->> 'payment_terms_days', '')::smallint, 0),
          app.current_user_id())
  returning * into v;
  perform app.append_event(t, 'vendor', v.id, 'VendorRegistered', to_jsonb(v));
  return to_jsonb(v);
end $$;

do $$
declare f text;
begin
  foreach f in array array['api.delete_vendor(uuid)', 'api.restore_vendor(uuid)', 'api.delete_unit(uuid)', 'api.restore_unit(uuid)'] loop
    execute format('alter function %s owner to app_commands', f);
    execute format('revoke all on function %s from public, anon', f);
    execute format('grant execute on function %s to authenticated', f);
  end loop;
end $$;
