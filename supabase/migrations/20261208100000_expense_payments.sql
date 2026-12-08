-- Truck Expenses: paid / unpaid / partially paid tracking, payment history, due dates and vendor balances.
--
-- Builds on the payment tables that already exist (app.payment + app.payment_allocation, one ledger entry per
-- payment). A bill's status follows its recorded payments: approved = unpaid, partially_paid, paid.
--
-- Additive only: nullable columns (expense due date, payment notes + "replaces" link, vendor address/notes),
-- the list view gains columns at the end, a new payment list view, and new or replaced functions.
-- Existing rows are not modified.
--
-- Rules:
--   * Payments are never changed or deleted. Removing one voids it (reason kept); editing one voids it and
--     records the corrected payment, linked through replaces_payment_id.
--   * A bill can never be paid more than its total (the table already enforces paid_minor <= total_minor).
--   * Editing a bill keeps its payments: if only the description / notes / due date change, nothing in the books
--     moves; if the amount, date, truck or shop change, the payments are re-applied with the same date, method,
--     reference and notes. The new amount cannot be less than what was already paid.
--   * Deleting a bill voids its payments; restoring it re-applies exactly those payments.

alter table app.expense add column due_date date;
alter table app.payment add column notes text check (notes is null or length(notes) <= 2000);
alter table app.payment add column replaces_payment_id uuid;
alter table app.payment add foreign key (tenant_id, replaces_payment_id) references app.payment (tenant_id, id);
alter table app.vendor add column address text check (address is null or length(address) <= 500);
alter table app.vendor add column notes text check (notes is null or length(notes) <= 2000);
create index on app.expense (tenant_id, due_date) where due_date is not null;

-- ---------------------------------------------------------------- internal helpers

-- Record one payment against one bill (ledger: debit payables, credit the method's cash account).
create function app.pay_expense_part(p_tenant uuid, p_expense uuid, p_amount bigint, p_paid_on date,
                                     p_method app.payment_method, p_reference text, p_notes text,
                                     p_replaces uuid default null) returns uuid
language plpgsql
set search_path = ''
as $$
declare e app.expense; pay app.payment; ev app.domain_event; acct uuid; d date := coalesce(p_paid_on, current_date);
  ref text := nullif(btrim(coalesce(p_reference, '')), ''); nts text := nullif(btrim(coalesce(p_notes, '')), '');
begin
  select * into e from app.expense where tenant_id = p_tenant and id = p_expense for update;
  if not found then perform app.fail('expense not found', 'P0002'); end if;
  if e.status = 'paid' then perform app.fail('this bill is already paid in full', '23514'); end if;
  if e.status not in ('approved', 'partially_paid') then
    perform app.fail(format('%s is %s and cannot be paid', e.number, e.status), '23514');
  end if;
  if p_amount is null or p_amount <= 0 then perform app.fail('the payment amount must be greater than zero', '23514'); end if;
  if p_amount > e.total_minor - e.paid_minor then
    perform app.fail(format('this payment is more than the amount still owed (%s cents)', e.total_minor - e.paid_minor), '23514');
  end if;
  if d > current_date + 1 or d < date '2000-01-01' then perform app.fail('payment date cannot be in the future'); end if;
  if p_method is null then perform app.fail('payment method is required'); end if;
  if length(ref) > 200 then perform app.fail('reference is too long (max 200 characters)'); end if;
  if length(nts) > 2000 then perform app.fail('payment notes are too long (max 2000 characters)'); end if;
  select account_id into acct from app.payment_method_account where tenant_id = p_tenant and method = p_method;
  if acct is null then perform app.fail(format('no account is mapped to payment method %s', p_method), 'P0002'); end if;

  insert into app.payment (tenant_id, branch_id, vendor_id, method, reference, paid_on, currency, amount_minor,
                           notes, replaces_payment_id, created_by)
  values (p_tenant, e.branch_id, e.vendor_id, p_method, ref, d, e.currency, p_amount, nts, p_replaces, app.current_user_id())
  returning * into pay;
  insert into app.payment_allocation (tenant_id, payment_id, expense_id, amount_minor) values (p_tenant, pay.id, e.id, p_amount);
  update app.expense
     set paid_minor = paid_minor + p_amount,
         status = case when paid_minor + p_amount = total_minor then 'paid'::app.expense_status
                       else 'partially_paid'::app.expense_status end
   where id = e.id returning * into e;
  perform app.append_event(p_tenant, 'expense', e.id, 'ExpensePaymentAllocated',
    jsonb_build_object('payment_id', pay.id, 'amount_minor', p_amount::text, 'paid_minor', e.paid_minor::text, 'status', e.status));
  ev := app.append_event(p_tenant, 'payment', pay.id, 'PaymentRecorded',
    jsonb_build_object('method', p_method, 'reference', ref, 'paid_on', d, 'amount_minor', p_amount::text, 'notes', nts,
                       'replaces_payment_id', p_replaces,
                       'allocations', jsonb_build_array(jsonb_build_object('expense_id', e.id, 'amount_minor', p_amount::text))));
  update app.payment set journal_entry_id = app.post_entry(p_tenant, e.branch_id, d, e.currency,
    'Payment ' || p_method || ' ' || e.number || coalesce(' ' || ref, ''),
    jsonb_build_array(
      jsonb_build_object('account', app.account_by_key(p_tenant, 'accounts_payable'), 'debit', p_amount, 'credit', 0,
                         'unit', e.unit_id, 'vendor', e.vendor_id, 'expense', e.id),
      jsonb_build_object('account', acct, 'debit', 0, 'credit', p_amount, 'vendor', e.vendor_id)), ev.seq)
   where id = pay.id;
  return pay.id;
end $$;

-- A payment from JSON {amount_minor?, paid_on?, method?, reference?, notes?}; amount defaults to the open balance.
create function app.pay_expense_json(p_tenant uuid, p_expense uuid, p jsonb, p_replaces uuid default null) returns uuid
language plpgsql
set search_path = ''
as $$
declare amt bigint; e app.expense;
begin
  perform app.only_keys(p, array['amount_minor', 'paid_on', 'method', 'reference', 'notes']);
  select * into e from app.expense where tenant_id = p_tenant and id = p_expense;
  amt := case when nullif(p ->> 'amount_minor', '') is null then e.total_minor - e.paid_minor
              else app.minor(p -> 'amount_minor', 'payment amount') end;
  return app.pay_expense_part(p_tenant, p_expense, amt, nullif(p ->> 'paid_on', '')::date,
    coalesce(nullif(p ->> 'method', ''), 'other')::app.payment_method, p ->> 'reference', p ->> 'notes', p_replaces);
end $$;

-- Void one payment (kept for the record, with its reason) and reopen the balances it covered.
create function app.void_payment_row(p_tenant uuid, p_payment uuid, p_reason text) returns void
language plpgsql
set search_path = ''
as $$
declare pay app.payment; al app.payment_allocation; e app.expense; ev app.domain_event;
begin
  select * into pay from app.payment where tenant_id = p_tenant and id = p_payment for update;
  if not found then perform app.fail('payment not found', 'P0002'); end if;
  if pay.voided_at is not null then perform app.fail('this payment was already removed', '23514'); end if;
  update app.payment set voided_at = now(), voided_by = app.current_user_id(), void_reason = p_reason where id = p_payment;
  ev := app.append_event(p_tenant, 'payment', p_payment, 'PaymentVoided', jsonb_build_object('reason', p_reason));
  for al in select * from app.payment_allocation where payment_id = p_payment loop
    update app.expense
       set paid_minor = paid_minor - al.amount_minor,
           status = case when paid_minor - al.amount_minor = 0 then 'approved'::app.expense_status
                         else 'partially_paid'::app.expense_status end
     where id = al.expense_id returning * into e;
    perform app.append_event(p_tenant, 'expense', e.id, 'ExpensePaymentReversed',
      jsonb_build_object('payment_id', p_payment, 'amount_minor', al.amount_minor::text, 'paid_minor', e.paid_minor::text,
                         'status', e.status, 'reason', p_reason));
  end loop;
  if pay.journal_entry_id is not null then
    perform app.reverse_entry(pay.journal_entry_id, current_date, 'Voided payment: ' || p_reason, ev.seq);
  end if;
end $$;

-- Void every live payment on a bill; returns their ids (oldest first) so they can be re-applied.
create function app.void_expense_payments(p_tenant uuid, p_expense uuid, p_reason text) returns uuid[]
language plpgsql
set search_path = ''
as $$
declare ids uuid[]; pid uuid;
begin
  select coalesce(array_agg(p.id order by p.paid_on, p.created_at, p.id), '{}') into ids
    from app.payment p
   where p.tenant_id = p_tenant and p.voided_at is null
     and exists (select 1 from app.payment_allocation a where a.payment_id = p.id and a.expense_id = p_expense);
  foreach pid in array ids loop
    if exists (select 1 from app.payment_allocation a where a.payment_id = pid and a.expense_id <> p_expense) then
      perform app.fail('this expense was paid together with other expenses in one payment; it cannot be changed here', '23514');
    end if;
    perform app.void_payment_row(p_tenant, pid, p_reason);
  end loop;
  return ids;
end $$;

-- Re-apply voided payments to a bill: same amount, date, method, reference and notes.
create function app.reapply_payments(p_tenant uuid, p_expense uuid, p_ids uuid[]) returns void
language plpgsql
set search_path = ''
as $$
declare r record;
begin
  for r in select p.*, a.amount_minor as alloc
             from unnest(p_ids) with ordinality as x(id, n)
             join app.payment p on p.id = x.id and p.tenant_id = p_tenant
             join app.payment_allocation a on a.payment_id = p.id and a.expense_id = p_expense
            order by x.n loop
    perform app.pay_expense_part(p_tenant, p_expense, r.alloc, r.paid_on, r.method, r.reference, r.notes, r.id);
  end loop;
end $$;

-- Live payments on a bill (sum).
create function app.expense_paid_live(p_expense uuid) returns bigint
language sql stable
set search_path = ''
as $$
  select coalesce(sum(a.amount_minor), 0)::bigint
    from app.payment_allocation a join app.payment p on p.id = a.payment_id
   where a.expense_id = p_expense and p.voided_at is null
$$;

-- ---------------------------------------------------------------- commands

-- Same as 20261207100000, plus `due_date` and an optional `payment` {amount_minor?, paid_on, method, reference, notes}
-- recorded with the save. Editing keeps the bill's payments (see the rules at the top).
create or replace function api.save_expense(p_id uuid, p_expected_version int, p jsonb, p_paid boolean default false) returns jsonb
language plpgsql security definer
set search_path = ''
as $$
declare
  t uuid := app.my_tenant(); h record; e app.expense; eid uuid; before jsonb;
  key text := p ->> 'idempotency_key'; body jsonb := p - 'idempotency_key'; prior jsonb; res jsonb;
  v_notes text := nullif(btrim(coalesce(p ->> 'notes', '')), '');
  v_due date := nullif(p ->> 'due_date', '')::date;
  v_pay jsonb := case when jsonb_typeof(p -> 'payment') = 'object' then p -> 'payment' end;
  kept uuid[]; kept_sum bigint; same boolean;
begin
  perform app.only_keys(p, array['idempotency_key', 'expense_date', 'vendor_id', 'unit_id', 'description', 'notes',
                                 'due_date', 'payment', 'lines']);
  if length(v_notes) > 4000 then perform app.fail('notes are too long (max 4000 characters)'); end if;
  if p_paid or v_pay is not null then perform app.require_permission('payment.record'); end if;

  if p_id is null then
    prior := app.idem_lookup(t, key, 'save_expense', body || jsonb_build_object('paid', p_paid));
    if prior is not null then return prior; end if;
    h := app.validate_header(t, p - 'notes' - 'due_date' - 'payment');
    if v_due is not null and v_due < h.edate then perform app.fail('the due date cannot be before the bill date'); end if;
    perform app.require_permission('expense.create', h.branch);
    insert into app.expense (tenant_id, branch_id, number, expense_date, vendor_id, unit_id, currency, description, notes,
                             due_date, created_by)
    values (t, h.branch, app.next_expense_number(t), h.edate, h.vendor, h.unit,
            (select base_currency from app.tenant where id = t), h.descr, v_notes, v_due, app.current_user_id())
    returning expense.id into eid;
    perform app.write_expense_lines(t, eid, p -> 'lines', h.unit);
    perform app.append_event(t, 'expense', eid, 'ExpenseDrafted', app.expense_json(eid), null, app.expense_json(eid));
    perform app.finalise_expense(t, eid, p_paid, null, 'Saved');
    if v_pay is not null then perform app.pay_expense_json(t, eid, v_pay); end if;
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

  before := app.expense_json(p_id);
  h := app.validate_header(t, (p - 'notes' - 'due_date' - 'payment') || jsonb_build_object('branch_id', e.branch_id::text));
  if v_due is not null and v_due < h.edate then perform app.fail('the due date cannot be before the bill date'); end if;

  -- Did anything that is in the books change (date, truck, shop, amounts, categories)?
  same := e.status in ('approved', 'partially_paid', 'paid')
      and h.edate = e.expense_date and h.vendor is not distinct from e.vendor_id and h.unit is not distinct from e.unit_id
      and jsonb_typeof(p -> 'lines') = 'array'
      and (select coalesce(jsonb_agg(jsonb_build_array(
                    nullif(l ->> 'category_id', ''),
                    coalesce(nullif(l ->> 'unit_id', ''), h.unit::text),
                    nullif(btrim(coalesce(l ->> 'description', '')), ''),
                    trim_scale(coalesce(nullif(l ->> 'quantity', '')::numeric, 1)),
                    (l ->> 'unit_price_minor')::bigint,
                    nullif(l ->> 'tax_rate_id', '')) order by n), '[]'::jsonb)
             from jsonb_array_elements(p -> 'lines') with ordinality as x(l, n))
          = (select coalesce(jsonb_agg(jsonb_build_array(
                    l.category_id::text, l.unit_id::text, l.description, trim_scale(l.quantity), l.unit_price_minor,
                    l.tax_rate_id::text) order by l.line_no), '[]'::jsonb)
               from app.expense_line l where l.expense_id = p_id);

  if same then
    update app.expense set description = h.descr, notes = v_notes, due_date = v_due,
                           updated_at = now(), updated_by = app.current_user_id()
     where id = p_id;
    perform app.append_event(t, 'expense', p_id, 'ExpenseEdited', app.expense_json(p_id), before, app.expense_json(p_id));
  else
    select coalesce(sum(a.amount_minor), 0) into kept_sum
      from app.payment_allocation a join app.payment x on x.id = a.payment_id
     where a.expense_id = p_id and x.voided_at is null;
    if kept_sum > 0 then perform app.require_permission('payment.record', e.branch_id); end if;
    -- take it out of the books: payments first, then the approval entry
    kept := app.void_expense_payments(t, p_id, 'Expense edited (payment re-applied)');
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
           due_date = v_due, updated_at = now(), updated_by = app.current_user_id()
     where id = p_id;
    perform app.write_expense_lines(t, p_id, p -> 'lines', h.unit);
    perform app.append_event(t, 'expense', p_id, 'ExpenseEdited', app.expense_json(p_id), before, app.expense_json(p_id));
    perform app.finalise_expense(t, p_id, false, null, 'Edited');
    select * into e from app.expense where id = p_id;
    if kept_sum > e.total_minor then
      perform app.fail(format('this bill already has %s cents paid; the new amount cannot be less than what was paid. Remove a payment first',
                              kept_sum), '23514');
    end if;
    perform app.reapply_payments(t, p_id, kept);
  end if;

  if p_paid then
    select * into e from app.expense where id = p_id;
    if e.paid_minor < e.total_minor then perform app.pay_expense_full(t, p_id, current_date); end if;
  end if;
  if v_pay is not null then perform app.pay_expense_json(t, p_id, v_pay); end if;
  return app.expense_json(p_id);
end $$;

-- Record a payment toward one bill. p: {idempotency_key, amount_minor?, paid_on, method, reference?, notes?}.
create function api.record_expense_payment(p_expense uuid, p jsonb) returns jsonb
language plpgsql security definer
set search_path = ''
as $$
declare t uuid := app.my_tenant(); e app.expense; key text := p ->> 'idempotency_key'; body jsonb := p - 'idempotency_key';
  prior jsonb; res jsonb; pid uuid;
begin
  prior := app.idem_lookup(t, key, 'record_expense_payment', body || jsonb_build_object('expense', p_expense));
  if prior is not null then return prior; end if;
  e := app.lock_expense(t, p_expense);
  perform app.require_permission('payment.record', e.branch_id);
  if e.status = 'voided' then perform app.fail('this expense was deleted; restore it first', '23514'); end if;
  pid := app.pay_expense_json(t, p_expense, body);
  res := app.expense_json(p_expense) || jsonb_build_object('payment_id', pid);
  perform app.idem_store(t, key, 'record_expense_payment', body || jsonb_build_object('expense', p_expense), res);
  return res;
end $$;

-- Correct a payment: the old one is voided (kept, reason "Edited") and the corrected one is recorded in its place.
-- p: any of {amount_minor, paid_on, method, reference, notes}; missing keys keep the old values.
create function api.edit_expense_payment(p_id uuid, p jsonb) returns jsonb
language plpgsql security definer
set search_path = ''
as $$
declare t uuid := app.my_tenant(); pay app.payment; n int; exp uuid; amt bigint; pid uuid;
begin
  perform app.only_keys(p, array['amount_minor', 'paid_on', 'method', 'reference', 'notes']);
  select * into pay from app.payment where tenant_id = t and id = p_id;
  if not found then perform app.fail('payment not found', 'P0002'); end if;
  select count(*), min(a.expense_id::text)::uuid, min(a.amount_minor) into n, exp, amt
    from app.payment_allocation a where a.payment_id = p_id;
  if n <> 1 then perform app.fail('this payment covers several bills and cannot be edited here', '23514'); end if;
  perform app.lock_expense(t, exp);
  select * into pay from app.payment where id = p_id for update;
  if pay.voided_at is not null then perform app.fail('this payment was already removed', '23514'); end if;
  perform app.require_permission('payment.void', pay.branch_id);
  perform app.require_permission('payment.record', pay.branch_id);
  perform app.void_payment_row(t, p_id, 'Edited');
  pid := app.pay_expense_json(t, exp, jsonb_build_object(
    'amount_minor', coalesce(p -> 'amount_minor', to_jsonb(amt::text)),
    'paid_on', coalesce(p ->> 'paid_on', pay.paid_on::text),
    'method', coalesce(p ->> 'method', pay.method::text),
    'reference', case when p ? 'reference' then p ->> 'reference' else pay.reference end,
    'notes', case when p ? 'notes' then p ->> 'notes' else pay.notes end), p_id);
  return app.expense_json(exp) || jsonb_build_object('payment_id', pid);
end $$;

-- Remove (void) a payment. Same as api.void_payment, but the reason is optional and a voided payment fails clearly.
create function api.remove_expense_payment(p_id uuid, p_reason text default null) returns jsonb
language plpgsql security definer
set search_path = ''
as $$
declare t uuid := app.my_tenant(); pay app.payment; exp uuid; reason text := coalesce(nullif(btrim(coalesce(p_reason, '')), ''), 'Removed');
begin
  if length(reason) > 500 then perform app.fail('reason is too long (max 500 characters)'); end if;
  select * into pay from app.payment where tenant_id = t and id = p_id;
  if not found then perform app.fail('payment not found', 'P0002'); end if;
  select min(a.expense_id::text)::uuid into exp from app.payment_allocation a where a.payment_id = p_id;
  perform app.require_permission('payment.void', pay.branch_id);
  if exp is not null then perform app.lock_expense(t, exp); end if;
  perform app.void_payment_row(t, p_id, reason);
  return case when exp is null then '{}'::jsonb else app.expense_json(exp) end;
end $$;

-- Delete = void, as before; the voided payments are remembered so Restore can re-apply them exactly.
create or replace function api.delete_expense(p_id uuid) returns jsonb
language plpgsql security definer
set search_path = ''
as $$
declare t uuid := app.my_tenant(); e app.expense; ids uuid[]; was_paid boolean; ev app.domain_event; last_paid date;
begin
  e := app.lock_expense(t, p_id);
  perform app.require_permission('expense.void', e.branch_id);
  if e.status = 'voided' then perform app.fail('this expense is already deleted', '23514'); end if;
  was_paid := e.paid_minor > 0;
  ids := app.void_expense_payments(t, p_id, 'Expense deleted');
  select max(paid_on) into last_paid from app.payment where id = any(ids);
  select * into e from app.expense where id = p_id;
  update app.expense set status = 'voided', voided_at = now(), voided_by = app.current_user_id(), void_reason = 'Deleted'
   where id = p_id;
  ev := app.append_event(t, 'expense', p_id, 'ExpenseVoided',
    jsonb_build_object('number', e.number, 'reason', 'Deleted', 'previous_status', e.status,
                       'was_paid', was_paid, 'paid_on', last_paid, 'payment_ids', to_jsonb(ids)));
  perform app.reverse_expense_entries(t, p_id, 'Deleted ' || e.number, ev.seq);
  return app.expense_json(p_id);
end $$;

create or replace function api.restore_expense(p_id uuid) returns jsonb
language plpgsql security definer
set search_path = ''
as $$
declare t uuid := app.my_tenant(); e app.expense; last jsonb; ids uuid[];
begin
  e := app.lock_expense(t, p_id);
  perform app.require_permission('expense.void', e.branch_id);
  if e.status <> 'voided' then perform app.fail('this expense is not deleted', '23514'); end if;
  select payload into last from app.domain_event
   where tenant_id = t and stream_id = p_id and event_type = 'ExpenseVoided' order by seq desc limit 1;
  update app.expense set status = 'draft', voided_at = null, voided_by = null, void_reason = null,
                         updated_at = now(), updated_by = app.current_user_id() where id = p_id;
  perform app.append_event(t, 'expense', p_id, 'ExpenseRestored', jsonb_build_object('number', e.number));
  if jsonb_typeof(last -> 'payment_ids') = 'array' then
    select coalesce(array_agg(x::uuid order by n), '{}') into ids
      from jsonb_array_elements_text(last -> 'payment_ids') with ordinality as j(x, n);
    perform app.finalise_expense(t, p_id, false, null, 'Restored');
    if cardinality(ids) > 0 and app.has_permission('payment.record') then
      perform app.reapply_payments(t, p_id, ids);
    end if;
  else
    -- deleted before payment ids were remembered: back to Paid if it was paid
    perform app.finalise_expense(t, p_id,
      coalesce((last ->> 'was_paid')::boolean, false) and app.has_permission('payment.record'),
      nullif(last ->> 'paid_on', '')::date, 'Restored');
  end if;
  return app.expense_json(p_id);
end $$;

-- Shops: address and notes.
create or replace function api.register_vendor(p jsonb) returns jsonb
language plpgsql security definer
set search_path = ''
as $$
declare t uuid := app.my_tenant(); v app.vendor;
begin
  perform app.only_keys(p, array['name', 'kind', 'phone', 'email', 'tax_id', 'payment_terms_days', 'address', 'notes']);
  perform app.require_permission('vendor.manage');
  select * into v from app.vendor where tenant_id = t and lower(name) = lower(btrim(p ->> 'name'));
  if found and v.deleted_at is not null then
    return api.restore_vendor(v.id);
  elsif found then
    perform app.fail('a vendor with that name already exists', '23505');
  end if;
  insert into app.vendor (tenant_id, name, kind, phone, email, tax_id, payment_terms_days, address, notes, created_by)
  values (t, btrim(p ->> 'name'), coalesce(nullif(p ->> 'kind', ''), 'other')::app.vendor_kind, nullif(btrim(p ->> 'phone'), ''),
          nullif(btrim(p ->> 'email'), ''), nullif(btrim(p ->> 'tax_id'), ''), coalesce(nullif(p ->> 'payment_terms_days', '')::smallint, 0),
          nullif(btrim(p ->> 'address'), ''), nullif(btrim(p ->> 'notes'), ''), app.current_user_id())
  returning * into v;
  perform app.append_event(t, 'vendor', v.id, 'VendorRegistered', to_jsonb(v));
  return to_jsonb(v);
end $$;

create or replace function api.update_vendor(p_id uuid, p jsonb) returns jsonb
language plpgsql security definer
set search_path = ''
as $$
declare t uuid := app.my_tenant(); old app.vendor; v app.vendor;
begin
  perform app.only_keys(p, array['name', 'kind', 'phone', 'email', 'tax_id', 'payment_terms_days', 'is_active', 'address', 'notes']);
  perform app.require_permission('vendor.manage');
  select * into old from app.vendor where tenant_id = t and id = p_id for update;
  if not found then perform app.fail('vendor not found', 'P0002'); end if;
  update app.vendor set
    name = coalesce(nullif(btrim(p ->> 'name'), ''), name),
    kind = coalesce(nullif(p ->> 'kind', '')::app.vendor_kind, kind),
    phone = case when p ? 'phone' then nullif(btrim(p ->> 'phone'), '') else phone end,
    email = case when p ? 'email' then nullif(btrim(p ->> 'email'), '') else email end,
    tax_id = case when p ? 'tax_id' then nullif(btrim(p ->> 'tax_id'), '') else tax_id end,
    payment_terms_days = coalesce(nullif(p ->> 'payment_terms_days', '')::smallint, payment_terms_days),
    is_active = coalesce((p ->> 'is_active')::boolean, is_active),
    address = case when p ? 'address' then nullif(btrim(p ->> 'address'), '') else address end,
    notes = case when p ? 'notes' then nullif(btrim(p ->> 'notes'), '') else notes end,
    updated_at = now(), updated_by = app.current_user_id()
  where id = p_id returning * into v;
  perform app.append_event(t, 'vendor', p_id, 'VendorUpdated', to_jsonb(v), to_jsonb(old), to_jsonb(v));
  return to_jsonb(v);
end $$;

-- ---------------------------------------------------------------- read models (SECURITY INVOKER: caller's RLS applies)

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
       e.notes,
       e.due_date,
       case e.status when 'paid' then 'paid' when 'partially_paid' then 'partial' when 'approved' then 'unpaid' else null end as pay_status,
       e.paid_minor as paid_sort,
       (e.total_minor - e.paid_minor) as open_sort,
       pm.last_paid_on,
       coalesce(pm.n, 0) as payment_count
  from app.expense e
  left join app.unit u on u.id = e.unit_id
  left join app.vendor v on v.id = e.vendor_id
  left join lateral (
    select array_agg(distinct c."group"::text) as groups, string_agg(distinct c.name_en, ', ') as category_names
      from app.expense_line l join app.expense_category c on c.id = l.category_id
     where l.expense_id = e.id) g on true
  left join lateral (
    select max(p.paid_on) as last_paid_on, count(*) as n
      from app.payment_allocation a join app.payment p on p.id = a.payment_id
     where a.expense_id = e.id and p.voided_at is null) pm on true;

-- One row per payment toward a bill (removed payments included, flagged by voided_at).
-- remaining_after_minor = the bill's balance right after this payment (live payments in date order).
create view app.expense_payment_list with (security_invoker = true) as
select a.id as allocation_id, p.id as payment_id, p.tenant_id, p.paid_on, p.method::text as method, p.reference, p.notes,
       p.voided_at, p.void_reason, p.replaces_payment_id, p.created_at, p.created_by,
       a.amount_minor::text as amount_minor, a.amount_minor as amount_sort,
       e.id as expense_id, e.number, e.description, e.expense_date, e.due_date, e.status as expense_status,
       case e.status when 'paid' then 'paid' when 'partially_paid' then 'partial' when 'approved' then 'unpaid' else null end as pay_status,
       e.total_minor::text as bill_total_minor, e.paid_minor::text as bill_paid_minor,
       (e.total_minor - e.paid_minor)::text as bill_open_minor,
       case when p.voided_at is null then
         (e.total_minor - sum(case when p.voided_at is null then a.amount_minor else 0 end)
            over (partition by a.expense_id order by p.voided_at nulls first, p.paid_on, p.created_at, p.id
                  rows between unbounded preceding and current row))::text
       end as remaining_after_minor,
       e.unit_id, u.unit_number, e.vendor_id, v.name as vendor_name,
       lower(concat_ws(' ', e.number, e.description, u.unit_number, v.name, p.reference, p.notes, p.method::text)) as search_text
  from app.payment_allocation a
  join app.payment p on p.id = a.payment_id
  join app.expense e on e.id = a.expense_id
  left join app.unit u on u.id = e.unit_id
  left join app.vendor v on v.id = e.vendor_id;

grant select on app.expense_list, app.expense_payment_list to authenticated;

-- Totals for the current expense-list filter: bills, original amount, paid, still owed.
-- p_pay: null | paid | unpaid (incl. partially paid) | partial | overdue | due_soon | no_receipt
create function api.expense_list_summary(p_q text default null, p_unit uuid default null, p_vendor uuid default null,
                                         p_from date default null, p_to date default null, p_pay text default null,
                                         p_today date default null, p_no_truck boolean default false)
returns jsonb
language sql stable
set search_path = ''
as $$
  with d as (select coalesce(p_today, current_date) as today),
  f as (
    select x.* from app.expense_list x cross join d
     where x.status in ('approved', 'partially_paid', 'paid')
       and (p_q is null or x.search_text like '%' || lower(p_q) || '%')
       and (p_unit is null or x.unit_id = p_unit)
       and (not p_no_truck or x.unit_id is null)
       and (p_vendor is null or x.vendor_id = p_vendor)
       and (p_from is null or x.expense_date >= p_from)
       and (p_to is null or x.expense_date <= p_to)
       and (p_pay is null
            or (p_pay = 'paid' and x.status = 'paid')
            or (p_pay = 'unpaid' and x.status in ('approved', 'partially_paid'))
            or (p_pay = 'partial' and x.status = 'partially_paid')
            or (p_pay = 'overdue' and x.status in ('approved', 'partially_paid') and x.due_date < d.today)
            or (p_pay = 'due_soon' and x.status in ('approved', 'partially_paid') and x.due_date between d.today and d.today + 7)
            or (p_pay = 'no_receipt' and x.attachment_count = 0)))
  select jsonb_build_object(
    'count', count(*),
    'total_minor', coalesce(sum(total_sort), 0)::text,
    'paid_minor', coalesce(sum(paid_sort), 0)::text,
    'open_minor', coalesce(sum(open_sort), 0)::text,
    'paid_count', count(*) filter (where status = 'paid'),
    'partial_count', count(*) filter (where status = 'partially_paid'),
    'unpaid_count', count(*) filter (where status = 'approved'))
  from f
$$;

-- Per shop: bills, spent, paid, still owed, overdue.
create function api.vendor_balances(p_today date default null)
returns table (vendor_id uuid, count bigint, total_minor text, paid_minor text, open_minor text,
               overdue_count bigint, overdue_minor text, last_date date)
language sql stable
set search_path = ''
as $$
  select x.vendor_id, count(*), sum(x.total_sort)::text, sum(x.paid_sort)::text, sum(x.open_sort)::text,
         count(*) filter (where x.open_sort > 0 and x.due_date < coalesce(p_today, current_date)),
         coalesce(sum(x.open_sort) filter (where x.due_date < coalesce(p_today, current_date)), 0)::text,
         max(x.expense_date)
    from app.expense_list x
   where x.status in ('approved', 'partially_paid', 'paid') and x.vendor_id is not null
   group by x.vendor_id
$$;

-- Dashboard: as in 20261207100000, plus `money` (paid / unpaid / partially paid / overdue / due soon)
-- and `alerts`. Every number here matches a filter of the Expenses or Payments page.
create or replace function api.expense_dashboard(p_today date default null) returns jsonb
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
    select x.id, x.number, x.description, x.unit_id, x.unit_number, x.vendor_name, x.expense_date, x.total_sort,
           x.paid_sort, x.open_sort, x.status, x.due_date, x.attachment_count
      from app.expense_list x
     where x.status in ('approved', 'partially_paid', 'paid')),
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
    select u.id as unit_id, u.unit_number, u.status::text as status, u.deleted_at is not null as deleted,
           coalesce(p.n, 0) n, coalesce(p.all_t, 0) all_t, coalesce(p.year_t, 0) year_t,
           coalesce(p.month_t, 0) month_t, coalesce(p.week_t, 0) week_t, coalesce(p.year_n, 0) year_n, p.last_date
      from app.unit u left join per_unit p on p.unit_id = u.id
     where u.deleted_at is null or p.n > 0
    union all
    select null, null, null, false, p.n, p.all_t, p.year_t, p.month_t, p.week_t, p.year_n, p.last_date
      from per_unit p where p.unit_id is null),
  -- a "large" bill: from the last 30 days, at least $1,000 and at least 3x the average bill of the last year
  avg_bill as (
    select coalesce(avg(f.total_sort), 0) as a from f cross join r where f.expense_date > r.today - 365),
  bill as (
    select f.*, (r.today - f.due_date) as days_overdue from f cross join r)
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
    'money', (select jsonb_build_object(
                'total_minor', coalesce(sum(total_sort), 0)::text,
                'paid_minor', coalesce(sum(paid_sort), 0)::text,
                'open_minor', coalesce(sum(open_sort), 0)::text,
                'paid_count', count(*) filter (where status = 'paid'),
                'paid_full_minor', coalesce(sum(total_sort) filter (where status = 'paid'), 0)::text,
                'open_count', count(*) filter (where status in ('approved', 'partially_paid')),
                'unpaid_count', count(*) filter (where status = 'approved'),
                'unpaid_minor', coalesce(sum(open_sort) filter (where status = 'approved'), 0)::text,
                'partial_count', count(*) filter (where status = 'partially_paid'),
                'partial_total_minor', coalesce(sum(total_sort) filter (where status = 'partially_paid'), 0)::text,
                'partial_paid_minor', coalesce(sum(paid_sort) filter (where status = 'partially_paid'), 0)::text,
                'partial_open_minor', coalesce(sum(open_sort) filter (where status = 'partially_paid'), 0)::text,
                'overdue_count', count(*) filter (where open_sort > 0 and due_date < r.today),
                'overdue_minor', coalesce(sum(open_sort) filter (where open_sort > 0 and due_date < r.today), 0)::text,
                'due_soon_count', count(*) filter (where open_sort > 0 and due_date between r.today and r.today + 7),
                'due_soon_minor', coalesce(sum(open_sort) filter (where open_sort > 0 and due_date between r.today and r.today + 7), 0)::text,
                'no_receipt_count', count(*) filter (where attachment_count = 0 and expense_date > r.today - 90))
              from f),
    'alerts', jsonb_build_object(
      'overdue', coalesce((select jsonb_agg(jsonb_build_object('id', id, 'number', number, 'description', description,
                            'unit_number', unit_number, 'vendor_name', vendor_name, 'due_date', due_date,
                            'open_minor', open_sort::text, 'days', days_overdue) order by due_date, number)
                           from (select * from bill where open_sort > 0 and due_date < r.today order by due_date, number limit 5) x), '[]'::jsonb),
      'due_soon', coalesce((select jsonb_agg(jsonb_build_object('id', id, 'number', number, 'description', description,
                            'unit_number', unit_number, 'vendor_name', vendor_name, 'due_date', due_date,
                            'open_minor', open_sort::text, 'days', -days_overdue) order by due_date, number)
                           from (select * from bill where open_sort > 0 and due_date between r.today and r.today + 7
                                  order by due_date, number limit 5) x), '[]'::jsonb),
      'large', coalesce((select jsonb_agg(jsonb_build_object('id', id, 'number', number, 'description', description,
                          'unit_number', unit_number, 'vendor_name', vendor_name, 'expense_date', expense_date,
                          'total_minor', total_sort::text) order by total_sort desc)
                         from (select f.* from f, avg_bill
                                where f.expense_date > r.today - 30 and f.total_sort >= 100000 and f.total_sort >= 3 * avg_bill.a
                                order by f.total_sort desc limit 5) x), '[]'::jsonb)),
    'units', coalesce((select jsonb_agg(jsonb_build_object(
                 'unit_id', unit_id, 'unit_number', unit_number, 'status', status, 'deleted', deleted, 'count', n, 'year_count', year_n,
                 'week_minor', week_t::text, 'month_minor', month_t::text, 'year_minor', year_t::text,
                 'all_minor', all_t::text, 'last_date', last_date)
               order by year_t desc, all_t desc, unit_number) from units), '[]'::jsonb))
  from r
$$;

-- ---------------------------------------------------------------- grants

do $$
declare f text;
begin
  foreach f in array array['api.record_expense_payment(uuid, jsonb)', 'api.edit_expense_payment(uuid, jsonb)',
                           'api.remove_expense_payment(uuid, text)'] loop
    execute format('alter function %s owner to app_commands', f);
    execute format('revoke all on function %s from public, anon', f);
    execute format('grant execute on function %s to authenticated', f);
  end loop;
end $$;
revoke all on function api.expense_list_summary(text, uuid, uuid, date, date, text, date, boolean) from public, anon;
grant execute on function api.expense_list_summary(text, uuid, uuid, date, date, text, date, boolean) to authenticated;
revoke all on function api.vendor_balances(date) from public, anon;
grant execute on function api.vendor_balances(date) to authenticated;

do $$
declare f text;
begin
  foreach f in array array['app.pay_expense_part(uuid, uuid, bigint, date, app.payment_method, text, text, uuid)',
                           'app.pay_expense_json(uuid, uuid, jsonb, uuid)', 'app.void_payment_row(uuid, uuid, text)',
                           'app.void_expense_payments(uuid, uuid, text)', 'app.reapply_payments(uuid, uuid, uuid[])',
                           'app.expense_paid_live(uuid)'] loop
    execute format('revoke all on function %s from public, anon, authenticated', f);
    execute format('grant execute on function %s to app_commands', f);
  end loop;
end $$;
