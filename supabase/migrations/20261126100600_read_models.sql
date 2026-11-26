-- Read models for the UI: expense list view, reports over the ledger, audit status.
-- Views are security_invoker, so the caller's RLS applies.

create view app.expense_list with (security_invoker = true) as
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
       lower(concat_ws(' ', e.number, e.description, u.unit_number, v.name, e.expense_date::text)) as search_text
  from app.expense e
  left join app.unit u on u.id = e.unit_id
  left join app.vendor v on v.id = e.vendor_id
  left join lateral (
    select array_agg(distinct c."group"::text) as groups, string_agg(distinct c.name_en, ', ') as category_names
      from app.expense_line l join app.expense_category c on c.id = l.category_id
     where l.expense_id = e.id) g on true;

grant select on app.expense_list to authenticated;

-- Σ open/total for the current list filter (used for the "Section total").
create function api.expense_list_total(p_group text default null, p_q text default null, p_status text default null)
returns jsonb
language sql stable
set search_path = ''
as $$
  select jsonb_build_object(
    'count', count(*),
    'total_minor', coalesce(sum(total_sort), 0)::text)
  from app.expense_list
  where (p_group is null or p_group = any(groups))
    and (p_status is null or status::text = p_status)
    and status <> 'voided'
    and (p_q is null or search_text like '%' || lower(p_q) || '%')
$$;

-- Spend by dimension over expense accounts in the ledger for a period.
create function api.report_spend(p_dim text, p_from date default null, p_to date default null)
returns table (key text, label text, amount_minor text)
language plpgsql stable security definer
set search_path = ''
as $$
declare t uuid := app.my_tenant();
begin
  perform app.require_permission('report.read');
  if p_dim not in ('category', 'unit', 'vendor', 'month') then
    perform app.fail('unknown report dimension');
  end if;
  return query
  with lines as (
    select jl.*, je.posting_date, a.name_en as account_name
      from app.journal_line jl
      join app.journal_entry je on je.id = jl.entry_id
      join app.account a on a.id = jl.account_id and a.type = 'expense'
     where jl.tenant_id = t and app.can_see_branch(je.branch_id)
       and (p_from is null or je.posting_date >= p_from) and (p_to is null or je.posting_date <= p_to))
  select x.k, x.l, sum(x.amt)::text
    from (
      select case p_dim when 'category' then l.account_id::text when 'unit' then coalesce(l.unit_id::text, '-')
                        when 'vendor' then coalesce(l.vendor_id::text, '-') else to_char(l.posting_date, 'YYYY-MM') end as k,
             case p_dim when 'category' then l.account_name
                        when 'unit' then coalesce((select unit_number from app.unit where id = l.unit_id), '(no unit)')
                        when 'vendor' then coalesce((select name from app.vendor where id = l.vendor_id), '(no vendor)')
                        else to_char(l.posting_date, 'YYYY-MM') end as l,
             l.debit_minor - l.credit_minor as amt
        from lines l) x
   group by x.k, x.l
  having sum(x.amt) <> 0
   order by case when p_dim = 'month' then x.k end, sum(x.amt) desc;
end $$;

-- Payables ageing by expense date: 0–30 / 31–60 / 61–90 / 90+.
create function api.report_ageing(p_as_of date default current_date)
returns table (vendor text, current_minor text, d31_60_minor text, d61_90_minor text, d90_plus_minor text, total_minor text)
language plpgsql stable security definer
set search_path = ''
as $$
declare t uuid := app.my_tenant();
begin
  perform app.require_permission('report.read');
  return query
  select coalesce(v.name, '(no vendor)'),
         coalesce(sum(o) filter (where age <= 30), 0)::text,
         coalesce(sum(o) filter (where age between 31 and 60), 0)::text,
         coalesce(sum(o) filter (where age between 61 and 90), 0)::text,
         coalesce(sum(o) filter (where age > 90), 0)::text,
         sum(o)::text
    from (select e.vendor_id, e.total_minor - e.paid_minor as o,
                 p_as_of - (e.expense_date + coalesce(vv.payment_terms_days, 0)) as age
            from app.expense e left join app.vendor vv on vv.id = e.vendor_id
           where e.tenant_id = t and e.status in ('approved', 'partially_paid') and app.can_see_branch(e.branch_id)) s
    left join app.vendor v on v.id = s.vendor_id
   group by v.name
   order by sum(o) desc;
end $$;

create function api.report_trial_balance(p_to date default null)
returns table (code text, name text, type text, debit_minor text, credit_minor text, balance_minor text)
language plpgsql stable security definer
set search_path = ''
as $$
declare t uuid := app.my_tenant();
begin
  perform app.require_permission('report.read');
  return query
  select a.code, a.name_en, a.type::text, coalesce(sum(jl.debit_minor), 0)::text, coalesce(sum(jl.credit_minor), 0)::text,
         coalesce(sum(jl.debit_minor - jl.credit_minor), 0)::text
    from app.account a
    left join app.journal_line jl on jl.account_id = a.id
     and exists (select 1 from app.journal_entry je where je.id = jl.entry_id and (p_to is null or je.posting_date <= p_to)
                 and app.can_see_branch(je.branch_id))
   where a.tenant_id = t
   group by a.code, a.name_en, a.type
  having coalesce(sum(jl.debit_minor), 0) <> 0 or coalesce(sum(jl.credit_minor), 0) <> 0
   order by a.code;
end $$;

create function api.report_cash_paid(p_from date default null, p_to date default null)
returns table (method text, payments bigint, amount_minor text)
language plpgsql stable security definer
set search_path = ''
as $$
declare t uuid := app.my_tenant();
begin
  perform app.require_permission('report.read');
  return query
  select p.method::text, count(*), sum(p.amount_minor)::text
    from app.payment p
   where p.tenant_id = t and p.voided_at is null and app.can_see_branch(p.branch_id)
     and (p_from is null or p.paid_on >= p_from) and (p_to is null or p.paid_on <= p_to)
   group by p.method order by sum(p.amount_minor) desc;
end $$;

create function api.audit_chain_status() returns jsonb
language plpgsql stable security definer
set search_path = ''
as $$
declare t uuid := app.my_tenant(); broken bigint;
begin
  perform app.require_permission('audit.read');
  broken := app.verify_event_chain(t);
  return jsonb_build_object('ok', broken is null, 'first_broken_seq', broken,
    'events', (select count(*) from app.domain_event where tenant_id = t),
    'checked_at', now());
end $$;

do $$
declare f record;
begin
  for f in select p.oid::regprocedure as sig from pg_proc p join pg_namespace n on n.oid = p.pronamespace
            where n.nspname = 'api' and p.proname in ('report_spend', 'report_ageing', 'report_trial_balance',
                                                      'report_cash_paid', 'audit_chain_status', 'expense_list_total') loop
    if f.sig::text not like '%expense_list_total%' then
      execute format('alter function %s owner to app_commands', f.sig);
    end if;
    execute format('revoke all on function %s from public, anon', f.sig);
    execute format('grant execute on function %s to authenticated', f.sig);
  end loop;
end $$;
