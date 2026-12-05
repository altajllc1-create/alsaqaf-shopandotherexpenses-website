-- Lets the owner combine two rows of the original that are the same person in the same week into one website line
-- (ADR 0021 amendment). Rows are combined only when someone with payroll.import chooses it; otherwise finalize
-- still refuses. The reconciliation counts each website line once.

alter table pay.import_row add column combine_group uuid;

create function pay.import_combine(p_batch uuid, p_rows uuid[], p_note text) returns uuid
language plpgsql security definer
set search_path = ''
as $$
declare b pay.import_batch := pay.import_batch_for_review(p_batch); g uuid := gen_random_uuid(); n int; weeks int;
begin
  perform pay.need('payroll.import');
  if coalesce(btrim(p_note), '') = '' then raise exception 'Give a reason for combining.' using errcode = '22023'; end if;
  select count(*), count(distinct week_start) into n, weeks from pay.import_row
   where batch_id = b.id and id = any (p_rows) and kind = 'line';
  if n < 2 or n <> cardinality(p_rows) then raise exception 'Pick at least two payment records of this import.' using errcode = '22023'; end if;
  if weeks <> 1 or exists (select 1 from pay.import_row where id = any (p_rows) and week_start is null) then
    raise exception 'Only records of the same week can be combined.' using errcode = '22023';
  end if;
  update pay.import_row set combine_group = g, decision_note = concat_ws(' | ', nullif(decision_note, ''), 'Combine: ' || btrim(p_note)),
         decided_by = app.current_user_id(), decided_at = now()
   where batch_id = b.id and id = any (p_rows);
  perform pay.audit(b.tenant_id, 'payroll_import', b.id, 'PayrollImportRowsCombined', b.source_name,
    jsonb_build_object('rows', jsonb_build_array(null, to_jsonb(p_rows)), 'reason', jsonb_build_array(null, p_note)));
  return g;
end $$;

create function pay.import_uncombine(p_batch uuid, p_rows uuid[]) returns void
language plpgsql security definer
set search_path = ''
as $$
declare b pay.import_batch := pay.import_batch_for_review(p_batch);
begin
  perform pay.need('payroll.import');
  update pay.import_row set combine_group = null where batch_id = b.id and id = any (p_rows);
  perform pay.audit(b.tenant_id, 'payroll_import', b.id, 'PayrollImportRowsUncombined', b.source_name,
    jsonb_build_object('rows', jsonb_build_array(null, to_jsonb(p_rows))));
end $$;

revoke all on function pay.import_combine(uuid, uuid[], text), pay.import_uncombine(uuid, uuid[]) from public, anon;
grant execute on function pay.import_combine(uuid, uuid[], text), pay.import_uncombine(uuid, uuid[]) to authenticated;

create or replace function pay.import_finalize(p_batch uuid) returns jsonb
language plpgsql security definer
set search_path = ''
as $$
declare
  b pay.import_batch := pay.import_batch_for_review(p_batch);
  r record; wid uuid; cid uuid; did uuid; lid uuid; existing pay.line;
  n_weeks int := 0; n_lines int := 0; n_companies int := 0; n_drivers int := 0; n_filled int := 0; n_combined int := 0; first_group uuid;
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
      select combine_group into first_group from pay.import_row where id = existing.import_row_id;
      if r.combine_group is not null and r.combine_group = first_group then
        -- The owner chose to combine these rows into one line: add the amounts, keep both originals.
        update pay.line set
          load_pay = case when load_pay is null and (r.v ->> 'load_pay') is null then null else coalesce(load_pay, 0) + coalesce((r.v ->> 'load_pay')::numeric, 0) end,
          fuel = case when fuel is null and (r.v ->> 'fuel') is null then null else coalesce(fuel, 0) + coalesce((r.v ->> 'fuel')::numeric, 0) end,
          deduction = case when deduction is null and (r.v ->> 'deduction') is null then null else coalesce(deduction, 0) + coalesce((r.v ->> 'deduction')::numeric, 0) end,
          tolls = case when tolls is null and (r.v ->> 'tolls') is null then null else coalesce(tolls, 0) + coalesce((r.v ->> 'tolls')::numeric, 0) end,
          credit = case when credit is null and (r.v ->> 'credit') is null then null else coalesce(credit, 0) + coalesce((r.v ->> 'credit')::numeric, 0) end,
          driver_payment = case when driver_payment is null and (r.v ->> 'driver_payed') is null then null else coalesce(driver_payment, 0) + coalesce((r.v ->> 'driver_payed')::numeric, 0) end,
          paid_amount = case when paid_amount is null and (r.v ->> 'paid') is null then null else coalesce(paid_amount, 0) + coalesce((r.v ->> 'paid')::numeric, 0) end,
          status = case when status = coalesce(r.target_status, 'not_paid') then status else 'partial' end,
          notes = nullif(concat_ws(' | ', notes, nullif(r.v ->> 'note', ''), 'Combined from ' || (select source_ref from pay.import_row where id = existing.import_row_id) || ' and ' || r.source_ref), ''),
          source_values = jsonb_build_object('combined', case when source_values ? 'combined' then source_values -> 'combined' else jsonb_build_array(source_values) end || jsonb_build_array(r.v))
        where id = existing.id returning id into lid;
        n_combined := n_combined + 1;
        update pay.import_row set line_id = lid where id = r.id;
        continue;
      end if;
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
                       'drivers_created', jsonb_build_array(null, n_drivers), 'lines_combined', jsonb_build_array(null, n_combined)));
  return jsonb_build_object('weeks_created', n_weeks, 'lines_created', n_lines, 'lines_filled', n_filled,
                            'companies_created', n_companies, 'drivers_created', n_drivers, 'lines_combined', n_combined);
end $$;


create or replace function pay.import_reconciliation(p_batch uuid) returns jsonb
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
        count(r.line_id) as imported_rows,
        count(distinct r.line_id) as website_lines,
        (select sum(coalesce(l.load_pay, 0)) from pay.line l where l.id in (select r2.line_id from r r2 where r2.company = r.company and r2.yr = r.yr)) as imported_load_pay,
        (select sum(coalesce(l.paid_amount, 0)) from pay.line l where l.id in (select r2.line_id from r r2 where r2.company = r.company and r2.yr = r.yr)) as imported_paid
      from r
      group by company, yr)
    select coalesce(jsonb_agg(to_jsonb(agg) order by yr, company), '[]'::jsonb) from agg);
end $$;

