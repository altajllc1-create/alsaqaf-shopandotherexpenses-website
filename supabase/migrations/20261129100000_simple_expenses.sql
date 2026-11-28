-- Simple expenses: save, edit, delete (recoverable), restore, and a Paid / Not paid mark.
--
-- The website no longer has approval or payment-allocation screens. These commands keep the
-- existing bookkeeping consistent behind the scenes: every change still writes the event log and
-- balanced (reversing) ledger entries, and nothing is ever hard-deleted. A "deleted" expense is a
-- voided one; restore brings it back.
-- Only schema `app`/`api` objects are added or extended; existing rows are not modified.

-- Edits of a saved expense go back through draft; a deleted (voided) expense can be restored.
insert into app.allowed_transition values ('approved', 'draft'), ('voided', 'draft')
on conflict do nothing;

-- Void every payment on an expense (paid → not paid). Returns the latest paid-on date, or null.
-- A payment that also covers other expenses is not touched; the caller gets a clear error instead.
create function app.unpay_expense(p_tenant uuid, p_expense uuid, p_reason text) returns date
language plpgsql
set search_path = ''
as $$
declare pay app.payment; al app.payment_allocation; e app.expense; ev app.domain_event; last_paid date;
begin
  for pay in select p.* from app.payment p
               where p.tenant_id = p_tenant and p.voided_at is null
                 and exists (select 1 from app.payment_allocation a where a.payment_id = p.id and a.expense_id = p_expense)
               order by p.paid_on for update loop
    if exists (select 1 from app.payment_allocation a where a.payment_id = pay.id and a.expense_id <> p_expense) then
      perform app.fail('this expense was paid together with other expenses in one payment; it cannot be changed here', '23514');
    end if;
    last_paid := greatest(last_paid, pay.paid_on);
    update app.payment set voided_at = now(), voided_by = app.current_user_id(), void_reason = p_reason where id = pay.id;
    ev := app.append_event(p_tenant, 'payment', pay.id, 'PaymentVoided', jsonb_build_object('reason', p_reason));
    for al in select * from app.payment_allocation where payment_id = pay.id loop
      update app.expense
         set paid_minor = paid_minor - al.amount_minor,
             status = case when paid_minor - al.amount_minor = 0 then 'approved'::app.expense_status
                           else 'partially_paid'::app.expense_status end
       where id = al.expense_id returning * into e;
      perform app.append_event(p_tenant, 'expense', e.id, 'ExpensePaymentReversed',
        jsonb_build_object('payment_id', pay.id, 'amount_minor', al.amount_minor::text, 'paid_minor', e.paid_minor::text, 'status', e.status));
    end loop;
    if pay.journal_entry_id is not null then
      perform app.reverse_entry(pay.journal_entry_id, current_date, p_reason, ev.seq);
    end if;
  end loop;
  return last_paid;
end $$;

-- Mark an approved expense fully paid (one payment for the open balance, method "other").
create function app.pay_expense_full(p_tenant uuid, p_expense uuid, p_paid_on date) returns void
language plpgsql
set search_path = ''
as $$
declare e app.expense; pay app.payment; ev app.domain_event; amt bigint; acct uuid; d date;
begin
  select * into e from app.expense where id = p_expense;
  amt := e.total_minor - e.paid_minor;
  if amt <= 0 or e.status not in ('approved', 'partially_paid') then return; end if;
  d := least(coalesce(p_paid_on, current_date), current_date);
  select account_id into acct from app.payment_method_account where tenant_id = p_tenant and method = 'other';
  if acct is null then perform app.fail('no account is mapped to payment method other', 'P0002'); end if;
  insert into app.payment (tenant_id, branch_id, vendor_id, method, reference, paid_on, currency, amount_minor, created_by)
  values (p_tenant, e.branch_id, e.vendor_id, 'other', 'marked paid', d, e.currency, amt, app.current_user_id())
  returning * into pay;
  insert into app.payment_allocation (tenant_id, payment_id, expense_id, amount_minor) values (p_tenant, pay.id, e.id, amt);
  update app.expense set paid_minor = total_minor, status = 'paid' where id = e.id returning * into e;
  perform app.append_event(p_tenant, 'expense', e.id, 'ExpensePaymentAllocated',
    jsonb_build_object('payment_id', pay.id, 'amount_minor', amt::text, 'paid_minor', e.paid_minor::text, 'status', e.status));
  ev := app.append_event(p_tenant, 'payment', pay.id, 'PaymentRecorded',
    jsonb_build_object('method', 'other', 'reference', 'marked paid', 'paid_on', d, 'amount_minor', amt::text,
                       'allocations', jsonb_build_array(jsonb_build_object('expense_id', e.id, 'amount_minor', amt::text))));
  update app.payment set journal_entry_id = app.post_entry(p_tenant, e.branch_id, d, e.currency, 'Marked paid ' || e.number,
    jsonb_build_array(
      jsonb_build_object('account', app.account_by_key(p_tenant, 'accounts_payable'), 'debit', amt, 'credit', 0,
                         'unit', e.unit_id, 'vendor', e.vendor_id, 'expense', e.id),
      jsonb_build_object('account', acct, 'debit', 0, 'credit', amt, 'vendor', e.vendor_id)), ev.seq)
   where id = pay.id;
end $$;

-- Reverse the open (not yet reversed) ledger entries of an expense's approval.
create function app.reverse_expense_entries(p_tenant uuid, p_expense uuid, p_memo text, p_seq bigint) returns void
language plpgsql
set search_path = ''
as $$
declare je uuid;
begin
  for je in select distinct jl.entry_id from app.journal_line jl
             join app.journal_entry x on x.id = jl.entry_id
            where jl.tenant_id = p_tenant and jl.expense_id = p_expense and x.reverses_entry_id is null
              and not exists (select 1 from app.journal_entry r where r.reverses_entry_id = x.id)
              and not exists (select 1 from app.payment p where p.journal_entry_id = x.id) loop
    perform app.reverse_entry(je, current_date, p_memo, p_seq);
  end loop;
end $$;

-- draft → submitted → approved (+ ledger), then paid if asked.
create function app.finalise_expense(p_tenant uuid, p_expense uuid, p_paid boolean, p_paid_on date, p_memo text) returns void
language plpgsql
set search_path = ''
as $$
declare e app.expense; ev app.domain_event;
begin
  select * into e from app.expense where id = p_expense;
  if e.total_minor <= 0 then perform app.fail('the amount must be greater than zero', '23514'); end if;
  update app.expense set status = 'submitted', submitted_at = now(), submitted_by = app.current_user_id() where id = p_expense;
  update app.expense set status = 'approved', approved_at = now(), approved_by = app.current_user_id(), self_approved = true
   where id = p_expense returning * into e;
  ev := app.append_event(p_tenant, 'expense', p_expense, 'ExpenseSaved',
    jsonb_build_object('number', e.number, 'total_minor', e.total_minor::text));
  perform app.post_expense_approval(e, ev.seq, p_memo || ' ' || e.number);
  if p_paid then perform app.pay_expense_full(p_tenant, p_expense, p_paid_on); end if;
end $$;

-- Create (p_id null) or edit any expense that isn't deleted. p_paid sets the Paid / Not paid mark.
create function api.save_expense(p_id uuid, p_expected_version int, p jsonb, p_paid boolean default false) returns jsonb
language plpgsql security definer
set search_path = ''
as $$
declare
  t uuid := app.my_tenant(); h record; e app.expense; eid uuid; before jsonb; paid_on date;
  key text := p ->> 'idempotency_key'; body jsonb := p - 'idempotency_key'; prior jsonb; res jsonb;
begin
  perform app.only_keys(p, array['idempotency_key', 'expense_date', 'vendor_id', 'unit_id', 'description', 'lines']);
  if p_paid then perform app.require_permission('payment.record'); end if;

  if p_id is null then
    prior := app.idem_lookup(t, key, 'save_expense', body || jsonb_build_object('paid', p_paid));
    if prior is not null then return prior; end if;
    h := app.validate_header(t, p);
    perform app.require_permission('expense.create', h.branch);
    insert into app.expense (tenant_id, branch_id, number, expense_date, vendor_id, unit_id, currency, description, created_by)
    values (t, h.branch, app.next_expense_number(t), h.edate, h.vendor, h.unit,
            (select base_currency from app.tenant where id = t), h.descr, app.current_user_id())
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
  -- editing an expense that is already in the books needs the same right as deleting one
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
  h := app.validate_header(t, p || jsonb_build_object('branch_id', e.branch_id::text));

  -- take it out of the books: payments first, then the approval entry
  paid_on := app.unpay_expense(t, p_id, 'Expense edited');
  select * into e from app.expense where id = p_id;
  if e.status = 'approved' then
    perform app.reverse_expense_entries(t, p_id, 'Edited ' || e.number, null);
  end if;
  if e.status in ('submitted') then
    update app.expense set status = 'rejected', rejected_at = now(), rejected_by = app.current_user_id(),
                           rejection_reason = 'edited' where id = p_id;
  end if;
  -- back to draft first (the guard only allows header changes on drafts), then the new values
  update app.expense set status = 'draft', rejected_at = null, rejected_by = null, rejection_reason = null where id = p_id;
  update app.expense
     set expense_date = h.edate, vendor_id = h.vendor, unit_id = h.unit, description = h.descr,
         updated_at = now(), updated_by = app.current_user_id()
   where id = p_id;
  perform app.write_expense_lines(t, p_id, p -> 'lines', h.unit);
  perform app.append_event(t, 'expense', p_id, 'ExpenseEdited', app.expense_json(p_id), before, app.expense_json(p_id));
  perform app.finalise_expense(t, p_id, p_paid, paid_on, 'Edited');
  return app.expense_json(p_id);
end $$;

-- Paid / Not paid from the list, without touching anything else.
create function api.set_expense_paid(p_id uuid, p_paid boolean) returns jsonb
language plpgsql security definer
set search_path = ''
as $$
declare t uuid := app.my_tenant(); e app.expense;
begin
  e := app.lock_expense(t, p_id);
  perform app.require_permission('payment.record', e.branch_id);
  if e.status = 'voided' then perform app.fail('this expense was deleted', '23514'); end if;
  if e.status in ('draft', 'submitted', 'rejected') then
    perform app.fail('save this expense first', '23514');
  end if;
  if p_paid then
    perform app.pay_expense_full(t, p_id, current_date);
  else
    perform app.unpay_expense(t, p_id, 'Marked not paid');
  end if;
  return app.expense_json(p_id);
end $$;

-- Delete = void. The expense disappears from lists and totals but stays in the database (restorable).
create function api.delete_expense(p_id uuid) returns jsonb
language plpgsql security definer
set search_path = ''
as $$
declare t uuid := app.my_tenant(); e app.expense; paid_on date; was_paid boolean; ev app.domain_event;
begin
  e := app.lock_expense(t, p_id);
  perform app.require_permission('expense.void', e.branch_id);
  if e.status = 'voided' then perform app.fail('this expense is already deleted', '23514'); end if;
  was_paid := e.paid_minor > 0;
  paid_on := app.unpay_expense(t, p_id, 'Expense deleted');
  select * into e from app.expense where id = p_id;
  update app.expense set status = 'voided', voided_at = now(), voided_by = app.current_user_id(), void_reason = 'Deleted'
   where id = p_id;
  ev := app.append_event(t, 'expense', p_id, 'ExpenseVoided',
    jsonb_build_object('number', e.number, 'reason', 'Deleted', 'previous_status', e.status,
                       'was_paid', was_paid, 'paid_on', paid_on));
  perform app.reverse_expense_entries(t, p_id, 'Deleted ' || e.number, ev.seq);
  return app.expense_json(p_id);
end $$;

-- Bring a deleted expense back, with its Paid mark if it had one.
create function api.restore_expense(p_id uuid) returns jsonb
language plpgsql security definer
set search_path = ''
as $$
declare t uuid := app.my_tenant(); e app.expense; last jsonb;
begin
  e := app.lock_expense(t, p_id);
  perform app.require_permission('expense.void', e.branch_id);
  if e.status <> 'voided' then perform app.fail('this expense is not deleted', '23514'); end if;
  select payload into last from app.domain_event
   where tenant_id = t and stream_id = p_id and event_type = 'ExpenseVoided' order by seq desc limit 1;
  update app.expense set status = 'draft', voided_at = null, voided_by = null, void_reason = null,
                         updated_at = now(), updated_by = app.current_user_id() where id = p_id;
  perform app.append_event(t, 'expense', p_id, 'ExpenseRestored', jsonb_build_object('number', e.number));
  perform app.finalise_expense(t, p_id,
    coalesce((last ->> 'was_paid')::boolean, false) and app.has_permission('payment.record'),
    nullif(last ->> 'paid_on', '')::date, 'Restored');
  return app.expense_json(p_id);
end $$;

-- Total, count and month-by-month totals for the current list filter (deleted expenses excluded).
create function api.expense_totals(p_q text default null, p_unit uuid default null, p_vendor uuid default null,
                                   p_from date default null, p_to date default null, p_paid boolean default null)
returns jsonb
language sql stable
set search_path = ''
as $$
  with f as (
    select expense_date, total_sort, (total_sort - paid_minor::bigint) open_amt
      from app.expense_list
     where status not in ('voided', 'draft', 'submitted', 'rejected')
       and (p_q is null or search_text like '%' || lower(p_q) || '%')
       and (p_unit is null or unit_id = p_unit)
       and (p_vendor is null or vendor_id = p_vendor)
       and (p_from is null or expense_date >= p_from)
       and (p_to is null or expense_date <= p_to)
       and (p_paid is null or (p_paid and status = 'paid') or (not p_paid and status <> 'paid')))
  select jsonb_build_object(
    'count', (select count(*) from f),
    'total_minor', (select coalesce(sum(total_sort), 0) from f)::text,
    'unpaid_minor', (select coalesce(sum(open_amt), 0) from f)::text,
    'months', coalesce((select jsonb_agg(jsonb_build_object('month', m, 'count', n, 'total_minor', s::text) order by m desc)
                          from (select to_char(expense_date, 'YYYY-MM') m, count(*) n, sum(total_sort) s from f group by 1) x), '[]'::jsonb))
$$;

do $$
declare f text;
begin
  foreach f in array array['api.save_expense(uuid, int, jsonb, boolean)', 'api.set_expense_paid(uuid, boolean)',
                           'api.delete_expense(uuid)', 'api.restore_expense(uuid)'] loop
    execute format('alter function %s owner to app_commands', f);
    execute format('revoke all on function %s from public, anon', f);
    execute format('grant execute on function %s to authenticated', f);
  end loop;
end $$;
revoke all on function api.expense_totals(text, uuid, uuid, date, date, boolean) from public, anon;
grant execute on function api.expense_totals(text, uuid, uuid, date, date, boolean) to authenticated;
revoke all on function app.unpay_expense(uuid, uuid, text), app.pay_expense_full(uuid, uuid, date),
  app.reverse_expense_entries(uuid, uuid, text, bigint), app.finalise_expense(uuid, uuid, boolean, date, text)
  from public, anon, authenticated;
grant execute on function app.unpay_expense(uuid, uuid, text), app.pay_expense_full(uuid, uuid, date),
  app.reverse_expense_entries(uuid, uuid, text, bigint), app.finalise_expense(uuid, uuid, boolean, date, text)
  to app_commands;
