-- Command functions (ADR 0005). Every write: permission check → validation → state change →
-- ledger posting (sync) → domain event, in one transaction. SECURITY DEFINER, owned by app_commands,
-- empty search_path, fully-qualified names, no dynamic SQL. Tenant and actor come from the JWT only.

grant select, insert, update on all tables in schema app to app_commands;
grant delete on app.expense_line to app_commands;
grant execute on all functions in schema app to app_commands;

-- ================================================================ internal helpers

create function app.fail(msg text, code text default '22023') returns void
language plpgsql immutable
set search_path = ''
as $$ begin raise exception '%', msg using errcode = code; end $$;

-- Reject unknown JSON keys (ADR 0005 step 4).
create function app.only_keys(p jsonb, allowed text[]) returns void
language plpgsql immutable
set search_path = ''
as $$
declare k text;
begin
  if p is null or jsonb_typeof(p) <> 'object' then
    perform app.fail('request must be a JSON object');
  end if;
  for k in select jsonb_object_keys(p) loop
    if not k = any(allowed) then
      perform app.fail(format('unknown field "%s"', k));
    end if;
  end loop;
end $$;

-- Money arrives as a string of integer minor units (ADR 0007); numbers are accepted if integral.
create function app.minor(v jsonb, field text) returns bigint
language plpgsql immutable
set search_path = ''
as $$
declare t text;
begin
  if v is null or jsonb_typeof(v) not in ('string', 'number') then
    perform app.fail(format('%s is required', field));
  end if;
  t := v #>> '{}';
  if t !~ '^[0-9]{1,15}$' then
    perform app.fail(format('%s must be a whole number of cents', field));
  end if;
  return t::bigint;
end $$;

create function app.round_minor(x numeric, mode app.rounding_mode) returns bigint
language sql immutable
set search_path = ''
as $$
  select case
    when mode = 'half_even' and abs(x - trunc(x)) = 0.5 then
      (case when trunc(x)::bigint % 2 = 0 then trunc(x) else trunc(x) + sign(x) end)::bigint
    else round(x)::bigint
  end
$$;

create function app.my_tenant() returns uuid
language plpgsql stable
set search_path = ''
as $$
declare t uuid := app.current_tenant_id();
begin
  if t is null then
    raise exception 'not signed in with two-factor authentication to an active company' using errcode = '42501';
  end if;
  return t;
end $$;

create function app.default_branch(p_tenant uuid) returns uuid
language sql stable
set search_path = ''
as $$
  select b.id from app.branch b
  where b.tenant_id = p_tenant and b.is_active and app.can_see_branch(b.id)
  order by b.created_at, b.code limit 1
$$;

create function app.account_by_key(p_tenant uuid, p_key text) returns uuid
language plpgsql stable
set search_path = ''
as $$
declare a uuid;
begin
  select id into a from app.account where tenant_id = p_tenant and system_key = p_key;
  if a is null then
    perform app.fail(format('chart of accounts is missing the %s account', p_key), 'P0002');
  end if;
  return a;
end $$;

-- Idempotency: returns the stored response for a replay, NULL for a first call.
create function app.idem_lookup(p_tenant uuid, p_key text, p_command text, p_request jsonb) returns jsonb
language plpgsql
set search_path = ''
as $$
declare r app.idempotency_key;
begin
  if p_key is null then return null; end if;
  select * into r from app.idempotency_key
   where tenant_id = p_tenant and user_id = app.current_user_id() and key = p_key;
  if not found then return null; end if;
  if r.command <> p_command or r.request_hash <> encode(extensions.digest(p_request::text, 'sha256'), 'hex') then
    perform app.fail('idempotency key reused with a different request', '22023');
  end if;
  return r.response;
end $$;

create function app.idem_store(p_tenant uuid, p_key text, p_command text, p_request jsonb, p_response jsonb) returns void
language sql
set search_path = ''
as $$
  insert into app.idempotency_key (tenant_id, user_id, key, command, request_hash, response)
  select p_tenant, app.current_user_id(), p_key, p_command,
         encode(extensions.digest(p_request::text, 'sha256'), 'hex'), p_response
  where p_key is not null
$$;

create function app.next_expense_number(p_tenant uuid) returns text
language plpgsql
set search_path = ''
as $$
declare n bigint;
begin
  insert into app.expense_number_seq (tenant_id, last_value) values (p_tenant, 1)
  on conflict (tenant_id) do update set last_value = app.expense_number_seq.last_value + 1
  returning last_value into n;
  return 'EXP-' || lpad(n::text, 6, '0');
end $$;

create function app.expense_json(p_id uuid) returns jsonb
language sql stable
set search_path = ''
as $$
  select to_jsonb(e) || jsonb_build_object(
           'subtotal_minor', e.subtotal_minor::text, 'tax_minor', e.tax_minor::text,
           'total_minor', e.total_minor::text, 'paid_minor', e.paid_minor::text,
           'lines', coalesce((select jsonb_agg(to_jsonb(l) || jsonb_build_object(
                      'unit_price_minor', l.unit_price_minor::text, 'net_minor', l.net_minor::text,
                      'tax_minor', l.tax_minor::text, 'total_minor', l.total_minor::text) order by l.line_no)
                    from app.expense_line l where l.expense_id = e.id), '[]'::jsonb))
  from app.expense e where e.id = p_id
$$;

-- Load an expense of the caller's tenant for update, or raise not found.
create function app.lock_expense(p_tenant uuid, p_id uuid) returns app.expense
language plpgsql
set search_path = ''
as $$
declare e app.expense;
begin
  select * into e from app.expense where tenant_id = p_tenant and id = p_id for update;
  if not found then
    perform app.fail('expense not found', 'P0002');
  end if;
  return e;
end $$;

-- Replace an expense's lines from JSON and recompute totals server-side.
create function app.write_expense_lines(p_tenant uuid, p_expense uuid, p_lines jsonb, p_default_unit uuid) returns void
language plpgsql
set search_path = ''
as $$
declare
  l jsonb; i int := 0;
  mode app.rounding_mode;
  q numeric; price bigint; net bigint; tax bigint; rate int; cat uuid; tr uuid; u uuid;
begin
  if p_lines is null or jsonb_typeof(p_lines) <> 'array' or jsonb_array_length(p_lines) = 0 then
    perform app.fail('at least one line is required');
  end if;
  if jsonb_array_length(p_lines) > 200 then
    perform app.fail('too many lines');
  end if;
  select tax_rounding into mode from app.tenant where id = p_tenant;
  delete from app.expense_line where expense_id = p_expense;

  for l in select * from jsonb_array_elements(p_lines) loop
    i := i + 1;
    perform app.only_keys(l, array['category_id', 'unit_id', 'description', 'quantity', 'unit_price_minor', 'tax_rate_id']);

    cat := nullif(l ->> 'category_id', '')::uuid;
    if not exists (select 1 from app.expense_category where tenant_id = p_tenant and id = cat and is_active) then
      perform app.fail(format('line %s: unknown or inactive category', i));
    end if;

    u := coalesce(nullif(l ->> 'unit_id', '')::uuid, p_default_unit);
    if u is not null and not exists (select 1 from app.unit where tenant_id = p_tenant and id = u) then
      perform app.fail(format('line %s: unknown unit', i));
    end if;

    q := coalesce(nullif(l ->> 'quantity', '')::numeric, 1);
    if q <= 0 or q > 1000000 or scale(q) > 4 then
      perform app.fail(format('line %s: quantity must be positive with at most 4 decimals', i));
    end if;
    price := app.minor(l -> 'unit_price_minor', format('line %s amount', i));

    tr := nullif(l ->> 'tax_rate_id', '')::uuid;
    rate := 0;
    if tr is not null then
      select rate_bp into rate from app.tax_rate where tenant_id = p_tenant and id = tr and is_active;
      if rate is null then
        perform app.fail(format('line %s: unknown tax rate', i));
      end if;
    end if;

    net := app.round_minor(q * price, mode);
    tax := app.round_minor(net * rate / 10000.0, mode);

    insert into app.expense_line (tenant_id, expense_id, line_no, category_id, unit_id, description,
                                  quantity, unit_price_minor, tax_rate_id, net_minor, tax_minor, total_minor)
    values (p_tenant, p_expense, i, cat, u, nullif(btrim(l ->> 'description'), ''), q, price, tr, net, tax, net + tax);
  end loop;

  update app.expense e
     set subtotal_minor = s.net, tax_minor = s.tax, total_minor = s.net + s.tax
    from (select coalesce(sum(net_minor), 0) net, coalesce(sum(tax_minor), 0) tax
            from app.expense_line where expense_id = p_expense) s
   where e.id = p_expense;
end $$;

create function app.validate_header(p_tenant uuid, p jsonb, out branch uuid, out vendor uuid, out unit uuid, out edate date, out descr text)
language plpgsql stable
set search_path = ''
as $$
#variable_conflict use_variable
begin
  branch := coalesce(nullif(p ->> 'branch_id', '')::uuid, app.default_branch(p_tenant));
  if branch is null or not exists (select 1 from app.branch where tenant_id = p_tenant and id = branch and is_active) then
    perform app.fail('unknown branch');
  end if;
  vendor := nullif(p ->> 'vendor_id', '')::uuid;
  if vendor is not null and not exists (select 1 from app.vendor where tenant_id = p_tenant and id = vendor) then
    perform app.fail('unknown vendor');
  end if;
  unit := nullif(p ->> 'unit_id', '')::uuid;
  if unit is not null and not exists (select 1 from app.unit where tenant_id = p_tenant and id = unit) then
    perform app.fail('unknown unit');
  end if;
  edate := nullif(p ->> 'expense_date', '')::date;
  if edate is null or edate > current_date + 1 or edate < date '2000-01-01' then
    perform app.fail('expense date is missing or out of range');
  end if;
  descr := btrim(coalesce(p ->> 'description', ''));
  if length(descr) = 0 or length(descr) > 2000 then
    perform app.fail('description is required (max 2000 characters)');
  end if;
end $$;

-- Post a journal entry from (account, debit, credit, unit, vendor, expense) rows. Returns entry id.
create function app.post_entry(p_tenant uuid, p_branch uuid, p_date date, p_currency char(3), p_memo text,
                               p_lines jsonb, p_source_seq bigint default null, p_reverses uuid default null) returns uuid
language plpgsql
set search_path = ''
as $$
declare
  eid uuid; l jsonb; n int := 0;
begin
  insert into app.journal_entry (tenant_id, branch_id, posting_date, currency, source_event_seq, memo, reverses_entry_id, created_by)
  values (p_tenant, p_branch, p_date, p_currency, p_source_seq, p_memo, p_reverses,
          coalesce(app.current_user_id(), '00000000-0000-0000-0000-000000000000'))
  returning id into eid;
  for l in select * from jsonb_array_elements(p_lines) loop
    if (l ->> 'debit')::bigint = 0 and (l ->> 'credit')::bigint = 0 then continue; end if;
    n := n + 1;
    insert into app.journal_line (tenant_id, entry_id, line_no, account_id, debit_minor, credit_minor, unit_id, vendor_id, expense_id)
    values (p_tenant, eid, n, (l ->> 'account')::uuid, (l ->> 'debit')::bigint, (l ->> 'credit')::bigint,
            nullif(l ->> 'unit', '')::uuid, nullif(l ->> 'vendor', '')::uuid, nullif(l ->> 'expense', '')::uuid);
  end loop;
  return eid;
end $$;

-- Exact reversal of an entry (debits ↔ credits), at most once (unique reverses_entry_id).
create function app.reverse_entry(p_entry uuid, p_date date, p_memo text, p_source_seq bigint default null) returns uuid
language plpgsql
set search_path = ''
as $$
declare je app.journal_entry; lines jsonb;
begin
  select * into je from app.journal_entry where id = p_entry;
  select jsonb_agg(jsonb_build_object('account', account_id, 'debit', credit_minor, 'credit', debit_minor,
                                      'unit', unit_id, 'vendor', vendor_id, 'expense', expense_id) order by line_no)
    into lines from app.journal_line where entry_id = p_entry;
  return app.post_entry(je.tenant_id, je.branch_id, greatest(p_date, je.posting_date), je.currency, p_memo, lines, p_source_seq, p_entry);
end $$;

-- Dr expense account per line (net + tax) / Cr Accounts Payable.
create function app.post_expense_approval(e app.expense, p_source_seq bigint, p_memo text) returns uuid
language plpgsql
set search_path = ''
as $$
declare lines jsonb;
begin
  select jsonb_agg(x) into lines from (
    select jsonb_build_object('account', c.expense_account_id, 'debit', l.total_minor, 'credit', 0,
                              'unit', coalesce(l.unit_id, e.unit_id), 'vendor', e.vendor_id, 'expense', e.id) x
      from app.expense_line l join app.expense_category c on c.id = l.category_id
     where l.expense_id = e.id
    union all
    select jsonb_build_object('account', app.account_by_key(e.tenant_id, 'accounts_payable'), 'debit', 0,
                              'credit', e.total_minor, 'unit', e.unit_id, 'vendor', e.vendor_id, 'expense', e.id)
  ) s;
  return app.post_entry(e.tenant_id, e.branch_id, e.expense_date, e.currency, p_memo, lines, p_source_seq);
end $$;

-- ================================================================ context (read helpers)

create function api.my_context() returns jsonb
language plpgsql stable security definer
set search_path = ''
as $$
declare t uuid := app.current_tenant_id(); u uuid := app.current_user_id();
begin
  return jsonb_build_object(
    'user_id', u,
    'tenant', (select to_jsonb(x) from app.tenant x where x.id = t),
    'profile', (select to_jsonb(p) from app.user_profile p where p.user_id = u),
    'roles', coalesce((select jsonb_agg(r.key order by r.key) from app.user_role ur join app.role r on r.id = ur.role_id
                        where ur.tenant_id = t and ur.user_id = u), '[]'::jsonb),
    'permissions', coalesce((select jsonb_agg(distinct rp.permission_key) from app.user_role ur
                              join app.role_permission rp on rp.role_id = ur.role_id
                             where ur.tenant_id = t and ur.user_id = u), '[]'::jsonb),
    'branches', coalesce((select jsonb_agg(jsonb_build_object('id', b.id, 'code', b.code, 'name_en', b.name_en, 'name_ar', b.name_ar) order by b.code)
                           from app.branch b where b.tenant_id = t and b.is_active and app.can_see_branch(b.id)), '[]'::jsonb),
    'has_membership', exists (select 1 from app.membership m where m.user_id = u and m.status = 'active'));
end $$;

-- Dashboard totals from the ledger (ADR 0009). Amounts are strings of cents.
create function api.dashboard_totals(p_from date default null, p_to date default null) returns jsonb
language plpgsql stable security definer
set search_path = ''
as $$
declare t uuid := app.my_tenant(); ap uuid; r jsonb;
begin
  if not (app.has_permission('report.read') or app.has_permission('expense.read_all')) then
    perform app.fail('missing permission report.read', '42501');
  end if;
  ap := app.account_by_key(t, 'accounts_payable');
  with exp as (
    select c."group", jl.debit_minor - jl.credit_minor amt
      from app.journal_line jl
      join app.journal_entry je on je.id = jl.entry_id
      join app.account a on a.id = jl.account_id and a.type = 'expense'
      left join lateral (select ec."group" from app.expense_category ec
                          where ec.tenant_id = t and ec.expense_account_id = a.id limit 1) c on true
     where jl.tenant_id = t and app.can_see_branch(je.branch_id)
       and (p_from is null or je.posting_date >= p_from) and (p_to is null or je.posting_date <= p_to))
  select jsonb_build_object(
    'total_minor', coalesce(sum(amt), 0)::text,
    'shop_minor', coalesce(sum(amt) filter (where "group" = 'shop'), 0)::text,
    'other_minor', coalesce(sum(amt) filter (where "group" = 'other' or "group" is null), 0)::text,
    'unpaid_minor', (select coalesce(sum(jl.credit_minor - jl.debit_minor), 0)::text
                       from app.journal_line jl join app.journal_entry je on je.id = jl.entry_id
                      where jl.tenant_id = t and jl.account_id = ap and app.can_see_branch(je.branch_id)
                        and (p_to is null or je.posting_date <= p_to)),
    'awaiting_approval', (select count(*) from app.expense e
                           where e.tenant_id = t and e.status = 'submitted' and app.can_see_branch(e.branch_id)))
    into r from exp;
  return r;
end $$;

-- ================================================================ expenses

create function api.create_expense(p jsonb) returns jsonb
language plpgsql security definer
set search_path = ''
as $$
declare
  t uuid := app.my_tenant(); h record; eid uuid; ev app.domain_event; prior jsonb; res jsonb;
  key text := p ->> 'idempotency_key';
  body jsonb := p - 'idempotency_key';
  submit boolean := coalesce((p ->> 'submit')::boolean, false);
begin
  perform app.only_keys(p, array['idempotency_key', 'branch_id', 'expense_date', 'vendor_id', 'unit_id',
                                 'description', 'currency', 'lines', 'submit']);
  prior := app.idem_lookup(t, key, 'create_expense', body);
  if prior is not null then return prior; end if;

  h := app.validate_header(t, p);
  perform app.require_permission('expense.create', h.branch);
  if coalesce(p ->> 'currency', 'USD') <> (select base_currency from app.tenant where id = t) then
    perform app.fail('only the company currency is supported');
  end if;

  insert into app.expense (tenant_id, branch_id, number, expense_date, vendor_id, unit_id, currency, description, created_by)
  values (t, h.branch, app.next_expense_number(t), h.edate, h.vendor, h.unit,
          (select base_currency from app.tenant where id = t), h.descr, app.current_user_id())
  returning expense.id into eid;
  perform app.write_expense_lines(t, eid, p -> 'lines', h.unit);

  ev := app.append_event(t, 'expense', eid, 'ExpenseDrafted', app.expense_json(eid), null, app.expense_json(eid));
  if submit then
    perform api.submit_expense(eid);
  end if;
  res := app.expense_json(eid);
  perform app.idem_store(t, key, 'create_expense', body, res);
  return res;
end $$;

create function api.update_expense_draft(p_id uuid, p_expected_version int, p jsonb) returns jsonb
language plpgsql security definer
set search_path = ''
as $$
declare t uuid := app.my_tenant(); e app.expense; h record; before jsonb;
begin
  perform app.only_keys(p, array['branch_id', 'expense_date', 'vendor_id', 'unit_id', 'description', 'lines']);
  e := app.lock_expense(t, p_id);
  perform app.require_permission('expense.create', e.branch_id);
  if e.status not in ('draft', 'rejected') then
    perform app.fail('only draft or rejected expenses can be edited; void and re-enter instead', '23514');
  end if;
  if e.created_by <> app.current_user_id() and not app.has_permission('expense.read_all') then
    perform app.fail('you can only edit your own expenses', '42501');
  end if;
  if e.version <> p_expected_version then
    perform app.fail('this expense was changed by someone else; reload and try again', '40001');
  end if;
  before := app.expense_json(p_id);
  h := app.validate_header(t, p || jsonb_build_object('branch_id', coalesce(p ->> 'branch_id', e.branch_id::text)));
  perform app.require_permission('expense.create', h.branch);

  update app.expense
     set branch_id = h.branch, expense_date = h.edate, vendor_id = h.vendor, unit_id = h.unit,
         description = h.descr, status = 'draft', updated_at = now(), updated_by = app.current_user_id(),
         rejected_at = null, rejected_by = null, rejection_reason = null
   where id = p_id;
  perform app.write_expense_lines(t, p_id, p -> 'lines', h.unit);
  perform app.append_event(t, 'expense', p_id, 'ExpenseDraftUpdated', app.expense_json(p_id), before, app.expense_json(p_id));
  return app.expense_json(p_id);
end $$;

create function api.submit_expense(p_id uuid) returns jsonb
language plpgsql security definer
set search_path = ''
as $$
declare t uuid := app.my_tenant(); e app.expense;
begin
  e := app.lock_expense(t, p_id);
  perform app.require_permission('expense.submit', e.branch_id);
  if e.status <> 'draft' then
    perform app.fail(format('cannot submit an expense that is %s', e.status), '23514');
  end if;
  if e.created_by <> app.current_user_id() and not app.has_permission('expense.read_all') then
    perform app.fail('you can only submit your own expenses', '42501');
  end if;
  if e.total_minor <= 0 then
    perform app.fail('an expense must have a total greater than zero', '23514');
  end if;
  update app.expense set status = 'submitted', submitted_at = now(), submitted_by = app.current_user_id() where id = p_id;
  perform app.append_event(t, 'expense', p_id, 'ExpenseSubmitted',
    jsonb_build_object('number', e.number, 'total_minor', e.total_minor::text));
  return app.expense_json(p_id);
end $$;

create function api.approve_expense(p_id uuid) returns jsonb
language plpgsql security definer
set search_path = ''
as $$
declare t uuid := app.my_tenant(); e app.expense; selfie boolean; ev app.domain_event;
begin
  e := app.lock_expense(t, p_id);
  perform app.require_permission('expense.approve', e.branch_id);
  if e.status <> 'submitted' then
    perform app.fail(format('cannot approve an expense that is %s', e.status), '23514');
  end if;
  selfie := e.submitted_by = app.current_user_id();
  if selfie and (select forbid_self_approval from app.tenant where id = t) then
    perform app.fail('you cannot approve an expense you submitted', '42501');
  end if;
  update app.expense set status = 'approved', approved_at = now(), approved_by = app.current_user_id(),
                         self_approved = selfie where id = p_id;
  ev := app.append_event(t, 'expense', p_id, 'ExpenseApproved',
    jsonb_build_object('number', e.number, 'total_minor', e.total_minor::text, 'self_approved', selfie));
  select * into e from app.expense where id = p_id;
  perform app.post_expense_approval(e, ev.seq, 'Approved ' || e.number);
  return app.expense_json(p_id);
end $$;

create function api.reject_expense(p_id uuid, p_reason text) returns jsonb
language plpgsql security definer
set search_path = ''
as $$
declare t uuid := app.my_tenant(); e app.expense;
begin
  e := app.lock_expense(t, p_id);
  perform app.require_permission('expense.approve', e.branch_id);
  if e.status <> 'submitted' then
    perform app.fail(format('cannot reject an expense that is %s', e.status), '23514');
  end if;
  if length(btrim(coalesce(p_reason, ''))) < 3 then
    perform app.fail('a reason is required');
  end if;
  update app.expense set status = 'rejected', rejected_at = now(), rejected_by = app.current_user_id(),
                         rejection_reason = btrim(p_reason) where id = p_id;
  perform app.append_event(t, 'expense', p_id, 'ExpenseRejected', jsonb_build_object('number', e.number, 'reason', btrim(p_reason)));
  return app.expense_json(p_id);
end $$;

create function api.void_expense(p_id uuid, p_reason text) returns jsonb
language plpgsql security definer
set search_path = ''
as $$
declare t uuid := app.my_tenant(); e app.expense; ev app.domain_event; je uuid;
begin
  e := app.lock_expense(t, p_id);
  perform app.require_permission('expense.void', e.branch_id);
  if e.status in ('voided') then
    perform app.fail('expense is already voided', '23514');
  end if;
  if e.paid_minor > 0 then
    perform app.fail('void its payments first; this expense has money paid against it', '23514');
  end if;
  if length(btrim(coalesce(p_reason, ''))) < 3 then
    perform app.fail('a reason is required');
  end if;
  update app.expense set status = 'voided', voided_at = now(), voided_by = app.current_user_id(),
                         void_reason = btrim(p_reason) where id = p_id;
  ev := app.append_event(t, 'expense', p_id, 'ExpenseVoided',
    jsonb_build_object('number', e.number, 'reason', btrim(p_reason), 'previous_status', e.status));
  for je in select distinct jl.entry_id from app.journal_line jl
             join app.journal_entry x on x.id = jl.entry_id
            where jl.tenant_id = t and jl.expense_id = p_id and x.reverses_entry_id is null
              and not exists (select 1 from app.journal_entry r where r.reverses_entry_id = x.id) loop
    perform app.reverse_entry(je, current_date, 'Voided ' || e.number || ': ' || btrim(p_reason), ev.seq);
  end loop;
  return app.expense_json(p_id);
end $$;

create function api.add_attachment(p_expense uuid, p_storage_key text, p_file_name text, p_content_type text,
                                   p_byte_size int, p_sha256 text default null) returns jsonb
language plpgsql security definer
set search_path = ''
as $$
declare t uuid := app.my_tenant(); e app.expense; a app.attachment;
begin
  e := app.lock_expense(t, p_expense);
  perform app.require_permission('expense.create', e.branch_id);
  if p_storage_key is null or p_storage_key not like t::text || '/' || p_expense::text || '/%' then
    perform app.fail('storage key must live under the expense folder');
  end if;
  insert into app.attachment (tenant_id, expense_id, storage_key, file_name, content_type, byte_size, sha256, uploaded_by)
  values (t, p_expense, p_storage_key, left(coalesce(p_file_name, 'receipt'), 200), p_content_type, p_byte_size, p_sha256, app.current_user_id())
  returning * into a;
  perform app.append_event(t, 'expense', p_expense, 'AttachmentAdded',
    jsonb_build_object('attachment_id', a.id, 'file_name', a.file_name, 'content_type', a.content_type, 'byte_size', a.byte_size));
  return to_jsonb(a);
end $$;

-- ================================================================ payments

create function api.record_payment(p jsonb) returns jsonb
language plpgsql security definer
set search_path = ''
as $$
declare
  t uuid := app.my_tenant(); key text := p ->> 'idempotency_key'; body jsonb := p - 'idempotency_key';
  prior jsonb; pay app.payment; a jsonb; e app.expense; amt bigint; total bigint := 0;
  branch uuid; m app.payment_method; d date; ev app.domain_event; cash uuid; lines jsonb := '[]'::jsonb; res jsonb;
begin
  perform app.only_keys(p, array['idempotency_key', 'vendor_id', 'method', 'reference', 'paid_on', 'allocations', 'branch_id']);
  prior := app.idem_lookup(t, key, 'record_payment', body);
  if prior is not null then return prior; end if;

  m := (p ->> 'method')::app.payment_method;
  if m is null then perform app.fail('payment method is required'); end if;
  d := coalesce(nullif(p ->> 'paid_on', '')::date, current_date);
  if d > current_date + 1 then perform app.fail('payment date cannot be in the future'); end if;
  if jsonb_typeof(p -> 'allocations') is distinct from 'array' or jsonb_array_length(p -> 'allocations') = 0 then
    perform app.fail('allocate the payment to at least one expense');
  end if;

  for a in select * from jsonb_array_elements(p -> 'allocations') loop
    perform app.only_keys(a, array['expense_id', 'amount_minor']);
    e := app.lock_expense(t, (a ->> 'expense_id')::uuid);
    branch := coalesce(branch, e.branch_id);
    perform app.require_permission('payment.record', e.branch_id);
    amt := app.minor(a -> 'amount_minor', 'allocation amount');
    if amt <= 0 then perform app.fail('allocation amounts must be positive'); end if;
    if e.status not in ('approved', 'partially_paid') then
      perform app.fail(format('%s is %s and cannot be paid', e.number, e.status), '23514');
    end if;
    if e.paid_minor + amt > e.total_minor then
      perform app.fail(format('%s would be overpaid (open balance %s cents)', e.number, e.total_minor - e.paid_minor), '23514');
    end if;
    if nullif(p ->> 'vendor_id', '') is not null and e.vendor_id is distinct from (p ->> 'vendor_id')::uuid then
      perform app.fail(format('%s belongs to a different vendor', e.number));
    end if;
    total := total + amt;
  end loop;

  branch := coalesce(nullif(p ->> 'branch_id', '')::uuid, branch);
  insert into app.payment (tenant_id, branch_id, vendor_id, method, reference, paid_on, currency, amount_minor, created_by)
  values (t, branch, nullif(p ->> 'vendor_id', '')::uuid, m, nullif(btrim(p ->> 'reference'), ''), d,
          (select base_currency from app.tenant where id = t), total, app.current_user_id())
  returning * into pay;

  for a in select * from jsonb_array_elements(p -> 'allocations') loop
    amt := (a ->> 'amount_minor')::bigint;
    insert into app.payment_allocation (tenant_id, payment_id, expense_id, amount_minor)
    values (t, pay.id, (a ->> 'expense_id')::uuid, amt);
    update app.expense
       set paid_minor = paid_minor + amt,
           status = case when paid_minor + amt = total_minor then 'paid'::app.expense_status else 'partially_paid'::app.expense_status end
     where id = (a ->> 'expense_id')::uuid
     returning * into e;
    perform app.append_event(t, 'expense', e.id, 'ExpensePaymentAllocated',
      jsonb_build_object('payment_id', pay.id, 'amount_minor', amt::text, 'paid_minor', e.paid_minor::text, 'status', e.status));
    lines := lines || jsonb_build_object('account', app.account_by_key(t, 'accounts_payable'), 'debit', amt, 'credit', 0,
                                         'unit', e.unit_id, 'vendor', e.vendor_id, 'expense', e.id);
  end loop;

  select account_id into cash from app.payment_method_account where tenant_id = t and method = m;
  if cash is null then perform app.fail(format('no account is mapped to payment method %s', m), 'P0002'); end if;
  lines := lines || jsonb_build_object('account', cash, 'debit', 0, 'credit', total, 'vendor', pay.vendor_id);

  ev := app.append_event(t, 'payment', pay.id, 'PaymentRecorded',
    jsonb_build_object('method', m, 'reference', pay.reference, 'paid_on', d, 'amount_minor', total::text,
                       'allocations', p -> 'allocations'));
  update app.payment set journal_entry_id = app.post_entry(t, branch, d, pay.currency,
    'Payment ' || m || coalesce(' ' || pay.reference, ''), lines, ev.seq) where id = pay.id;

  res := (select to_jsonb(x) || jsonb_build_object('amount_minor', x.amount_minor::text) from app.payment x where x.id = pay.id);
  perform app.idem_store(t, key, 'record_payment', body, res);
  return res;
end $$;

create function api.void_payment(p_id uuid, p_reason text) returns jsonb
language plpgsql security definer
set search_path = ''
as $$
declare t uuid := app.my_tenant(); pay app.payment; al app.payment_allocation; e app.expense; ev app.domain_event;
begin
  select * into pay from app.payment where tenant_id = t and id = p_id for update;
  if not found then perform app.fail('payment not found', 'P0002'); end if;
  perform app.require_permission('payment.void', pay.branch_id);
  if pay.voided_at is not null then perform app.fail('payment is already voided', '23514'); end if;
  if length(btrim(coalesce(p_reason, ''))) < 3 then perform app.fail('a reason is required'); end if;

  update app.payment set voided_at = now(), voided_by = app.current_user_id(), void_reason = btrim(p_reason) where id = p_id;
  ev := app.append_event(t, 'payment', p_id, 'PaymentVoided', jsonb_build_object('reason', btrim(p_reason)));
  for al in select * from app.payment_allocation where payment_id = p_id loop
    e := app.lock_expense(t, al.expense_id);
    update app.expense
       set paid_minor = paid_minor - al.amount_minor,
           status = case when paid_minor - al.amount_minor = 0 then 'approved'::app.expense_status
                         else 'partially_paid'::app.expense_status end
     where id = al.expense_id returning * into e;
    perform app.append_event(t, 'expense', e.id, 'ExpensePaymentReversed',
      jsonb_build_object('payment_id', p_id, 'amount_minor', al.amount_minor::text, 'paid_minor', e.paid_minor::text, 'status', e.status));
  end loop;
  perform app.reverse_entry(pay.journal_entry_id, current_date, 'Voided payment: ' || btrim(p_reason), ev.seq);
  return (select to_jsonb(x) from app.payment x where x.id = p_id);
end $$;

-- ================================================================ fleet and vendors

create function api.register_unit(p jsonb) returns jsonb
language plpgsql security definer
set search_path = ''
as $$
declare t uuid := app.my_tenant(); u app.unit; b uuid;
begin
  perform app.only_keys(p, array['branch_id', 'unit_number', 'kind', 'vin', 'plate', 'plate_state', 'make', 'model', 'model_year']);
  b := coalesce(nullif(p ->> 'branch_id', '')::uuid, app.default_branch(t));
  perform app.require_permission('unit.manage', b);
  if exists (select 1 from app.unit where tenant_id = t and lower(unit_number) = lower(btrim(p ->> 'unit_number'))) then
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

create function api.update_unit(p_id uuid, p jsonb) returns jsonb
language plpgsql security definer
set search_path = ''
as $$
declare t uuid := app.my_tenant(); old app.unit; u app.unit;
begin
  perform app.only_keys(p, array['unit_number', 'kind', 'vin', 'plate', 'plate_state', 'make', 'model', 'model_year', 'status']);
  select * into old from app.unit where tenant_id = t and id = p_id for update;
  if not found then perform app.fail('unit not found', 'P0002'); end if;
  perform app.require_permission('unit.manage', old.branch_id);
  update app.unit set
    unit_number = coalesce(nullif(btrim(p ->> 'unit_number'), ''), unit_number),
    kind = coalesce(nullif(p ->> 'kind', '')::app.unit_kind, kind),
    vin = case when p ? 'vin' then nullif(p ->> 'vin', '') else vin end,
    plate = case when p ? 'plate' then nullif(p ->> 'plate', '') else plate end,
    plate_state = case when p ? 'plate_state' then nullif(p ->> 'plate_state', '') else plate_state end,
    make = case when p ? 'make' then nullif(p ->> 'make', '') else make end,
    model = case when p ? 'model' then nullif(p ->> 'model', '') else model end,
    model_year = case when p ? 'model_year' then nullif(p ->> 'model_year', '')::smallint else model_year end,
    status = coalesce(nullif(p ->> 'status', '')::app.unit_status, status),
    needs_review = false, updated_at = now(), updated_by = app.current_user_id()
  where id = p_id returning * into u;
  perform app.append_event(t, 'unit', p_id, 'UnitUpdated', to_jsonb(u), to_jsonb(old), to_jsonb(u));
  return to_jsonb(u);
end $$;

create function api.register_vendor(p jsonb) returns jsonb
language plpgsql security definer
set search_path = ''
as $$
declare t uuid := app.my_tenant(); v app.vendor;
begin
  perform app.only_keys(p, array['name', 'kind', 'phone', 'email', 'tax_id', 'payment_terms_days']);
  perform app.require_permission('vendor.manage');
  if exists (select 1 from app.vendor where tenant_id = t and lower(name) = lower(btrim(p ->> 'name'))) then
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

create function api.update_vendor(p_id uuid, p jsonb) returns jsonb
language plpgsql security definer
set search_path = ''
as $$
declare t uuid := app.my_tenant(); old app.vendor; v app.vendor;
begin
  perform app.only_keys(p, array['name', 'kind', 'phone', 'email', 'tax_id', 'payment_terms_days', 'is_active']);
  perform app.require_permission('vendor.manage');
  select * into old from app.vendor where tenant_id = t and id = p_id for update;
  if not found then perform app.fail('vendor not found', 'P0002'); end if;
  update app.vendor set
    name = coalesce(nullif(btrim(p ->> 'name'), ''), name),
    kind = coalesce(nullif(p ->> 'kind', '')::app.vendor_kind, kind),
    phone = case when p ? 'phone' then nullif(p ->> 'phone', '') else phone end,
    email = case when p ? 'email' then nullif(p ->> 'email', '') else email end,
    tax_id = case when p ? 'tax_id' then nullif(p ->> 'tax_id', '') else tax_id end,
    payment_terms_days = coalesce(nullif(p ->> 'payment_terms_days', '')::smallint, payment_terms_days),
    is_active = coalesce((p ->> 'is_active')::boolean, is_active),
    updated_at = now(), updated_by = app.current_user_id()
  where id = p_id returning * into v;
  perform app.append_event(t, 'vendor', p_id, 'VendorUpdated', to_jsonb(v), to_jsonb(old), to_jsonb(v));
  return to_jsonb(v);
end $$;

-- ================================================================ settings

create function api.create_category(p jsonb) returns jsonb
language plpgsql security definer
set search_path = ''
as $$
declare t uuid := app.my_tenant(); c app.expense_category; acct uuid;
begin
  perform app.only_keys(p, array['key', 'group', 'name_en', 'name_ar', 'expense_account_id']);
  perform app.require_permission('category.manage');
  acct := (p ->> 'expense_account_id')::uuid;
  if not exists (select 1 from app.account where tenant_id = t and id = acct and type = 'expense') then
    perform app.fail('pick an expense account');
  end if;
  insert into app.expense_category (tenant_id, key, "group", name_en, name_ar, expense_account_id, created_by)
  values (t, p ->> 'key', (p ->> 'group')::app.category_group, p ->> 'name_en', coalesce(p ->> 'name_ar', p ->> 'name_en'), acct, app.current_user_id())
  returning * into c;
  perform app.append_event(t, 'category', c.id, 'CategoryCreated', to_jsonb(c));
  return to_jsonb(c);
end $$;

create function api.set_category_active(p_id uuid, p_active boolean) returns jsonb
language plpgsql security definer
set search_path = ''
as $$
declare t uuid := app.my_tenant(); c app.expense_category;
begin
  perform app.require_permission('category.manage');
  update app.expense_category set is_active = p_active where tenant_id = t and id = p_id returning * into c;
  if not found then perform app.fail('category not found', 'P0002'); end if;
  perform app.append_event(t, 'category', p_id, case when p_active then 'CategoryActivated' else 'CategoryDeactivated' end, to_jsonb(c));
  return to_jsonb(c);
end $$;

create function api.create_period(p_name text, p_starts date, p_ends date) returns jsonb
language plpgsql security definer
set search_path = ''
as $$
declare t uuid := app.my_tenant(); pr app.period;
begin
  perform app.require_permission('period.close');
  insert into app.period (tenant_id, name, starts_on, ends_on, created_by)
  values (t, p_name, p_starts, p_ends, app.current_user_id()) returning * into pr;
  perform app.append_event(t, 'period', pr.id, 'PeriodCreated', to_jsonb(pr));
  return to_jsonb(pr);
end $$;

create function api.close_period(p_id uuid) returns jsonb
language plpgsql security definer
set search_path = ''
as $$
declare t uuid := app.my_tenant(); pr app.period;
begin
  perform app.require_permission('period.close');
  update app.period set status = 'closed', closed_by = app.current_user_id(), closed_at = now()
   where tenant_id = t and id = p_id and status = 'open' returning * into pr;
  if not found then perform app.fail('open period not found', 'P0002'); end if;
  perform app.append_event(t, 'period', p_id, 'PeriodClosed', to_jsonb(pr));
  return to_jsonb(pr);
end $$;

create function api.update_tenant_settings(p jsonb) returns jsonb
language plpgsql security definer
set search_path = ''
as $$
declare t uuid := app.my_tenant(); old app.tenant; n app.tenant;
begin
  perform app.only_keys(p, array['name', 'legal_name', 'default_locale', 'time_zone', 'fiscal_year_start_month',
                                 'tax_rounding', 'forbid_self_approval']);
  perform app.require_permission('settings.manage');
  select * into old from app.tenant where id = t for update;
  update app.tenant set
    name = coalesce(nullif(btrim(p ->> 'name'), ''), name),
    legal_name = coalesce(nullif(btrim(p ->> 'legal_name'), ''), legal_name),
    default_locale = coalesce((p ->> 'default_locale')::app.locale, default_locale),
    time_zone = coalesce(p ->> 'time_zone', time_zone),
    fiscal_year_start_month = coalesce((p ->> 'fiscal_year_start_month')::smallint, fiscal_year_start_month),
    tax_rounding = coalesce((p ->> 'tax_rounding')::app.rounding_mode, tax_rounding),
    forbid_self_approval = coalesce((p ->> 'forbid_self_approval')::boolean, forbid_self_approval)
  where id = t returning * into n;
  perform app.append_event(t, 'tenant', t, 'TenantSettingChanged', jsonb_build_object('before', to_jsonb(old), 'after', to_jsonb(n)),
                           to_jsonb(old), to_jsonb(n));
  return to_jsonb(n);
end $$;

create function api.set_my_locale(p_locale text) returns void
language plpgsql security definer
set search_path = ''
as $$
declare u uuid := app.current_user_id();
begin
  perform app.my_tenant();
  insert into app.user_profile (user_id, locale) values (u, p_locale::app.locale)
  on conflict (user_id) do update set locale = excluded.locale;
end $$;

-- Add an existing auth user (invited through Supabase Auth) to this company with a role.
create function api.assign_role(p_email text, p_role_key text) returns jsonb
language plpgsql security definer
set search_path = ''
as $$
declare t uuid := app.my_tenant(); uid uuid; rid uuid;
begin
  perform app.require_permission('user.manage');
  select id into uid from auth.users where lower(email) = lower(btrim(p_email));
  if uid is null then perform app.fail('no user with that email has been invited yet', 'P0002'); end if;
  select id into rid from app.role where key = p_role_key and (tenant_id is null or tenant_id = t);
  if rid is null then perform app.fail('unknown role', 'P0002'); end if;
  insert into app.membership (tenant_id, user_id, status, created_by) values (t, uid, 'active', app.current_user_id())
  on conflict (tenant_id, user_id) do update set status = 'active';
  insert into app.user_role (tenant_id, user_id, role_id, created_by) values (t, uid, rid, app.current_user_id())
  on conflict do nothing;
  insert into app.user_branch (tenant_id, user_id, branch_id, created_by)
  select t, uid, b.id, app.current_user_id() from app.branch b where b.tenant_id = t and b.is_active
  on conflict do nothing;
  perform app.append_event(t, 'membership', uid, 'RoleAssigned', jsonb_build_object('user_id', uid, 'role', p_role_key));
  return jsonb_build_object('user_id', uid, 'role', p_role_key);
end $$;

create function api.list_my_sessions() returns table (id uuid, created_at timestamptz, updated_at timestamptz, user_agent text, ip text, aal text)
language sql stable security definer
set search_path = ''
as $$
  select s.id, s.created_at, s.updated_at, s.user_agent, host(s.ip), s.aal::text
    from auth.sessions s where s.user_id = app.current_user_id() order by s.updated_at desc nulls last
$$;

create function api.revoke_session(p_id uuid) returns void
language plpgsql security definer
set search_path = ''
as $$
begin
  delete from auth.sessions where id = p_id and user_id = app.current_user_id();
  if not found then perform app.fail('session not found', 'P0002'); end if;
end $$;

-- ================================================================ ownership and grants

do $$
declare f record;
begin
  for f in select p.oid::regprocedure as sig from pg_proc p join pg_namespace n on n.oid = p.pronamespace
            where n.nspname = 'api' loop
    execute format('alter function %s owner to app_commands', f.sig);
    execute format('revoke all on function %s from public, anon', f.sig);
    execute format('grant execute on function %s to authenticated', f.sig);
  end loop;
end $$;

-- These read auth.* tables, which only the migration owner may access.
alter function api.list_my_sessions() owner to postgres;
alter function api.revoke_session(uuid) owner to postgres;
alter function api.assign_role(text, text) owner to postgres;
