-- Access-token hook (ADR 0006/0015), receipt storage, tenant bootstrap and legacy import.

-- ---------------------------------------------------------------- custom access token hook
-- Adds tenant_id for the user's (first) active membership. No active membership → no claim → no access.
create function app.custom_access_token_hook(event jsonb) returns jsonb
language plpgsql stable security definer
set search_path = ''
as $$
declare
  claims jsonb := coalesce(event -> 'claims', '{}'::jsonb);
  t uuid;
begin
  select m.tenant_id into t
    from app.membership m
   where m.user_id = (event ->> 'user_id')::uuid and m.status = 'active'
   order by m.created_at limit 1;
  if t is null then
    claims := claims - 'tenant_id';
  else
    claims := jsonb_set(claims, '{tenant_id}', to_jsonb(t::text));
  end if;
  return jsonb_set(event, '{claims}', claims);
end $$;

revoke all on function app.custom_access_token_hook(jsonb) from public, anon, authenticated;
grant execute on function app.custom_access_token_hook(jsonb) to supabase_auth_admin;

-- ---------------------------------------------------------------- receipt storage (private bucket)
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('receipts', 'receipts', false, 10485760, array['image/jpeg', 'image/png', 'image/heic', 'application/pdf'])
on conflict (id) do nothing;

-- Object path: <tenant_id>/<expense_id>/<file>. Upload needs expense.create in that tenant; read needs
-- visibility of the expense.
create policy receipts_insert on storage.objects for insert to authenticated
  with check (bucket_id = 'receipts'
              and (storage.foldername(name))[1] = app.current_tenant_id()::text
              and app.has_permission('expense.create'));
create policy receipts_read on storage.objects for select to authenticated
  using (bucket_id = 'receipts'
         and (storage.foldername(name))[1] = app.current_tenant_id()::text
         and exists (select 1 from app.expense e where e.id::text = (storage.foldername(name))[2]));

-- ---------------------------------------------------------------- tenant bootstrap (migration owner only)
create function app.bootstrap_tenant(p_name text, p_owner uuid default null, p_forbid_self_approval boolean default true)
returns uuid
language plpgsql
set search_path = ''
as $$
declare
  t uuid; b uuid; sys uuid := '00000000-0000-0000-0000-000000000000';
  acct record;
begin
  insert into app.tenant (name, legal_name, forbid_self_approval)
  values (p_name, p_name, p_forbid_self_approval) returning id into t;
  insert into app.branch (tenant_id, code, name_en, name_ar, created_by)
  values (t, 'MAIN', 'Main yard', 'الساحة الرئيسية', sys) returning id into b;

  insert into app.account (tenant_id, code, name_en, name_ar, type, system_key, created_by) values
    (t, '1000', 'Cash', 'النقد', 'asset', 'cash', sys),
    (t, '1010', 'Bank', 'البنك', 'asset', 'bank', sys),
    (t, '1090', 'Legacy payments clearing', 'تسوية المدفوعات السابقة', 'asset', 'legacy_clearing', sys),
    (t, '2000', 'Accounts payable', 'الذمم الدائنة', 'liability', 'accounts_payable', sys),
    (t, '6100', 'Repairs', 'إصلاحات', 'expense', null, sys),
    (t, '6110', 'Parts', 'قطع غيار', 'expense', null, sys),
    (t, '6120', 'Labor', 'أجور عمالة', 'expense', null, sys),
    (t, '6130', 'Tires', 'إطارات', 'expense', null, sys),
    (t, '6140', 'Preventive maintenance', 'صيانة وقائية', 'expense', null, sys),
    (t, '6190', 'Shop – uncategorised', 'الورشة – غير مصنف', 'expense', null, sys),
    (t, '6200', 'Towing', 'سحب', 'expense', null, sys),
    (t, '6210', 'Roadside', 'خدمة على الطريق', 'expense', null, sys),
    (t, '6220', 'Recovery', 'استرداد', 'expense', null, sys),
    (t, '6290', 'Other – uncategorised', 'أخرى – غير مصنف', 'expense', null, sys);

  insert into app.expense_category (tenant_id, key, "group", name_en, name_ar, expense_account_id, created_by)
  select t, c.key, c.grp::app.category_group, a.name_en, a.name_ar, a.id, sys
    from (values ('repairs', 'shop', '6100'), ('parts', 'shop', '6110'), ('labor', 'shop', '6120'),
                 ('tires', 'shop', '6130'), ('pm', 'shop', '6140'), ('shop_uncategorised', 'shop', '6190'),
                 ('towing', 'other', '6200'), ('roadside', 'other', '6210'), ('recovery', 'other', '6220'),
                 ('other_uncategorised', 'other', '6290')) c(key, grp, code)
    join app.account a on a.tenant_id = t and a.code = c.code;

  insert into app.payment_method_account (tenant_id, method, account_id)
  select t, m.method::app.payment_method, a.id
    from (values ('cash', 'cash'), ('check', 'bank'), ('ach', 'bank'), ('card', 'bank'), ('other', 'legacy_clearing')) m(method, key)
    join app.account a on a.tenant_id = t and a.system_key = m.key;

  if p_owner is not null then
    insert into app.membership (tenant_id, user_id, status, created_by) values (t, p_owner, 'active', sys);
    insert into app.user_role (tenant_id, user_id, role_id, created_by)
    select t, p_owner, r.id, sys from app.role r where r.key = 'owner' and r.tenant_id is null;
    insert into app.user_branch (tenant_id, user_id, branch_id, created_by) values (t, p_owner, b, sys);
  end if;
  return t;
end $$;
revoke all on function app.bootstrap_tenant(text, uuid, boolean) from public, authenticated, app_commands;

-- ---------------------------------------------------------------- legacy import (migration owner only)
-- Copies public.expenses into the new model. Idempotent: rows already imported (by legacy_id) are skipped.
-- Each row: one line, approved, ExpenseImported event, journal entry on its own date; paid rows also get a
-- payment (method other, reference "legacy import") posted to the legacy clearing account.
-- public.management_users become owners.
create function app.import_legacy(p_tenant uuid) returns jsonb
language plpgsql
set search_path = ''
as $$
declare
  sys uuid := '00000000-0000-0000-0000-000000000000';
  b uuid; r record; u uuid; cat uuid; eid uuid; e app.expense; ev app.domain_event;
  pay uuid; je uuid; amt bigint; n_imported int := 0; n_paid int := 0; n_units int := 0; owner_role uuid;
begin
  if to_regclass('public.expenses') is null then
    return jsonb_build_object('imported', 0, 'note', 'public.expenses does not exist');
  end if;
  select id into b from app.branch where tenant_id = p_tenant order by created_at limit 1;
  select id into owner_role from app.role where key = 'owner' and tenant_id is null;

  if to_regclass('public.management_users') is not null then
    insert into app.membership (tenant_id, user_id, status, created_by)
    select p_tenant, m.user_id, 'active', sys from public.management_users m
    on conflict do nothing;
    insert into app.user_role (tenant_id, user_id, role_id, created_by)
    select p_tenant, m.user_id, owner_role, sys from public.management_users m
    on conflict do nothing;
    insert into app.user_branch (tenant_id, user_id, branch_id, created_by)
    select p_tenant, m.user_id, b, sys from public.management_users m
    on conflict do nothing;
  end if;

  for r in select x.* from public.expenses x
            where not exists (select 1 from app.expense e2 where e2.tenant_id = p_tenant and e2.legacy_id = x.id)
            order by x.expense_date, x.id loop
    u := null;
    if nullif(btrim(r.unit_number), '') is not null then
      select id into u from app.unit where tenant_id = p_tenant and lower(unit_number) = lower(btrim(r.unit_number));
      if u is null then
        insert into app.unit (tenant_id, branch_id, unit_number, kind, needs_review, created_by)
        values (p_tenant, b, btrim(r.unit_number), 'other', true, sys) returning id into u;
        n_units := n_units + 1;
      end if;
    end if;
    select id into cat from app.expense_category
     where tenant_id = p_tenant and key = case when r.category = 'shop' then 'shop_uncategorised' else 'other_uncategorised' end;
    amt := round(r.amount * 100)::bigint;

    insert into app.expense (tenant_id, branch_id, number, status, expense_date, unit_id, currency,
                             subtotal_minor, tax_minor, total_minor, description, legacy_id, created_at, created_by)
    values (p_tenant, b, app.next_expense_number(p_tenant), 'draft', r.expense_date, u, 'USD',
            0, 0, 0, coalesce(nullif(btrim(r.description), ''), '(no description)'), r.id, r.created_at, sys)
    returning id into eid;
    insert into app.expense_line (tenant_id, expense_id, line_no, category_id, unit_id, quantity, unit_price_minor, net_minor, tax_minor, total_minor)
    values (p_tenant, eid, 1, cat, u, 1, amt, amt, 0, amt);
    update app.expense set subtotal_minor = amt, total_minor = amt where id = eid;
    update app.expense set status = 'submitted', submitted_at = r.created_at, submitted_by = sys where id = eid;
    update app.expense set status = 'approved', approved_at = r.created_at, approved_by = sys where id = eid
      returning * into e;

    ev := app.append_event(p_tenant, 'expense', eid, 'ExpenseImported',
      jsonb_build_object('legacy_id', r.id, 'category', r.category, 'unit_number', r.unit_number,
                         'amount', r.amount::text, 'paid', r.paid, 'description', r.description));
    perform app.post_expense_approval(e, ev.seq, 'Legacy import #' || r.id);

    if r.paid then
      insert into app.payment (tenant_id, branch_id, method, reference, paid_on, currency, amount_minor, created_by)
      values (p_tenant, b, 'other', 'legacy import', r.expense_date, 'USD', amt, sys) returning id into pay;
      insert into app.payment_allocation (tenant_id, payment_id, expense_id, amount_minor) values (p_tenant, pay, eid, amt);
      update app.expense set paid_minor = amt, status = 'paid' where id = eid;
      ev := app.append_event(p_tenant, 'payment', pay, 'PaymentImported',
        jsonb_build_object('legacy_id', r.id, 'amount_minor', amt::text, 'expense_id', eid));
      je := app.post_entry(p_tenant, b, r.expense_date, 'USD', 'Legacy import payment #' || r.id,
        jsonb_build_array(
          jsonb_build_object('account', app.account_by_key(p_tenant, 'accounts_payable'), 'debit', amt, 'credit', 0, 'unit', u, 'expense', eid),
          jsonb_build_object('account', app.account_by_key(p_tenant, 'legacy_clearing'), 'debit', 0, 'credit', amt)),
        ev.seq);
      update app.payment set journal_entry_id = je where id = pay;
      n_paid := n_paid + 1;
    end if;
    n_imported := n_imported + 1;
  end loop;

  return jsonb_build_object('imported', n_imported, 'paid', n_paid, 'units_created', n_units,
                            'legacy_rows', (select count(*) from public.expenses),
                            'legacy_total', (select coalesce(sum(amount), 0)::text from public.expenses),
                            'new_total_minor', (select coalesce(sum(total_minor), 0)::text from app.expense
                                                 where tenant_id = p_tenant and legacy_id is not null));
end $$;
revoke all on function app.import_legacy(uuid) from public, authenticated, app_commands;
