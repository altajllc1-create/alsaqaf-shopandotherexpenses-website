-- Year-End Tax Center / 1099 management (ADR 0022).
--  * Tax rules (thresholds, deadlines, excluded payment methods) are rows per tax year, editable, never code.
--  * Taxpayer identification numbers are encrypted (pgcrypto, key in Supabase Vault) in pay.tax_secret, a table
--    no client can read. Screens see the last four digits; revealing the full number needs its own permission
--    and is written to the audit log.
--  * A 1099 goes draft -> reviewed -> finalized. A finalized form is frozen (snapshots of payer, recipient and
--    every payment counted). Delivery and IRS filing are recorded separately and "filed" needs a confirmation.
-- Payment amounts, formulas and percentages are not changed by this migration.

-- ---------------------------------------------------------------- permissions
insert into app.permission (key, description) values
  ('payroll.tax',          'Open the Year-End Tax Center and manage contractor tax profiles'),
  ('payroll.tax_reveal',   'Reveal full taxpayer identification numbers'),
  ('payroll.tax_finalize', 'Finalize 1099 forms and record delivery and filing');
insert into app.role_permission (role_id, permission_key)
select r.id, k from app.role r cross join unnest(array['payroll.tax', 'payroll.tax_reveal', 'payroll.tax_finalize']) k
 where r.key = 'owner' and r.tenant_id is null
on conflict do nothing;

-- The administrator level now covers the import and tax permissions (given to new administrators; existing
-- people keep exactly what they have until someone gives them more).
create or replace function pay.level_permissions(p_level text) returns text[]
language sql immutable
set search_path = ''
as $$
  select case p_level
    when 'administrator' then array['payroll.read', 'payroll.history', 'payroll.edit', 'payroll.notes', 'payroll.companies',
      'payroll.pct', 'payroll.history_manage', 'payroll.settings', 'payroll.users', 'payroll.audit',
      'payroll.import', 'payroll.tax', 'payroll.tax_reveal', 'payroll.tax_finalize']
    when 'manager' then array['payroll.read', 'payroll.history', 'payroll.edit', 'payroll.notes']
    when 'viewer' then array['payroll.read', 'payroll.history']
  end
$$;

-- ---------------------------------------------------------------- encryption key (generated here, kept in Vault)
do $$
begin
  if not exists (select 1 from vault.secrets where name = 'pay_tin_key') then
    perform vault.create_secret(encode(extensions.gen_random_bytes(32), 'hex'), 'pay_tin_key', 'Encrypts taxpayer identification numbers (payments website)');
  end if;
end $$;

create function pay.tin_key() returns text
language sql stable security definer
set search_path = ''
as $$ select decrypted_secret from vault.decrypted_secrets where name = 'pay_tin_key' $$;
revoke all on function pay.tin_key() from public, anon, authenticated;

create table pay.tax_secret (
  owner_kind text not null check (owner_kind in ('contractor', 'payer', 'form')),
  owner_id uuid not null,
  tenant_id uuid not null references app.tenant,
  enc bytea not null,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  primary key (owner_kind, owner_id)
);
alter table pay.tax_secret enable row level security;
alter table pay.tax_secret force row level security;
revoke all on pay.tax_secret from public, anon, authenticated;  -- no policy, no grant: functions only

-- 123-45-6789 / 12-3456789 -> digits; refuses anything that isn't nine digits.
create function pay.tin_digits(p text) returns text
language plpgsql immutable
set search_path = ''
as $$
declare d text := regexp_replace(coalesce(p, ''), '[^0-9]', '', 'g');
begin
  if length(d) <> 9 then raise exception 'A taxpayer identification number has 9 digits.' using errcode = '22023'; end if;
  if d ~ '^0{9}$' or d ~ '^(\d)\1{8}$' then raise exception 'That number isn''t a valid TIN.' using errcode = '22023'; end if;
  return d;
end $$;

-- ---------------------------------------------------------------- tax rules per year
create table pay.tax_rule (
  tenant_id uuid not null default app.current_tenant_id() references app.tenant,
  tax_year int not null check (tax_year between 2020 and 2100),
  form text not null default '1099-NEC' check (form in ('1099-NEC', '1099-MISC')),
  threshold numeric(12,2) not null,                       -- report when payments to a person reach this
  irs_due date,                                           -- file with the IRS by
  recipient_due date,                                     -- give the recipient their copy by
  efile_required_at int not null default 10,              -- e-filing required at this many information returns
  excluded_methods text[] not null default array['card', 'payment_app'],  -- reported by the card/app company on 1099-K
  exempt_classifications text[] not null default array['c_corp', 's_corp', 'llc_c', 'llc_s'],
  notes text,
  source_url text,
  updated_at timestamptz not null default now(),
  primary key (tenant_id, tax_year, form)
);

create function pay.tax_seed(p_tenant uuid) returns void
language sql security definer
set search_path = ''
as $$
  insert into pay.tax_rule (tenant_id, tax_year, form, threshold, irs_due, recipient_due, notes, source_url) values
    (p_tenant, 2025, '1099-NEC', 600, '2026-02-02', '2026-02-02',
     'Payments made before 2026: $600. Jan 31, 2026 is a Saturday, so the due date moves to Monday Feb 2.',
     'https://www.irs.gov/instructions/i1099mec'),
    (p_tenant, 2026, '1099-NEC', 2000, '2027-02-01', '2027-02-01',
     'Payments made in 2026: $2,000 (One Big Beautiful Bill Act). Indexed for inflation from 2027; check Pub. 1099 each year. Jan 31, 2027 is a Sunday, so the due date moves to Monday Feb 1.',
     'https://www.irs.gov/instructions/i1099mec')
  on conflict do nothing;
$$;
revoke all on function pay.tax_seed(uuid) from public, anon, authenticated;
select pay.tax_seed(id) from app.tenant;
create function pay.tenant_tax_seed() returns trigger
language plpgsql security definer
set search_path = ''
as $$ begin perform pay.tax_seed(new.id); return new; end $$;
create trigger tenant_tax_seed after insert on app.tenant for each row execute function pay.tenant_tax_seed();

-- ---------------------------------------------------------------- payer (your own company) and contractors
create table pay.tax_payer (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null default app.current_tenant_id() references app.tenant,
  legal_name text not null check (btrim(legal_name) <> ''),
  dba text,
  tin_last4 text check (tin_last4 ~ '^\d{4}$'),
  address1 text, address2 text, city text, state text, zip text, phone text, email text,
  is_default boolean not null default false,
  created_at timestamptz not null default now()
);
create unique index tax_payer_default_uq on pay.tax_payer (tenant_id) where is_default;

-- Which payer pays the drivers of a company. Null: the default payer. Payments are totalled per payer.
alter table pay.company add column payer_id uuid references pay.tax_payer on delete set null;

create table pay.contractor (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null default app.current_tenant_id() references app.tenant,
  legal_name text not null check (btrim(legal_name) <> ''),
  business_name text,
  tax_classification text check (tax_classification in ('individual', 'c_corp', 's_corp', 'partnership', 'trust_estate',
                                                        'llc_c', 'llc_s', 'llc_p', 'other')),
  payee_type text not null default 'contractor' check (payee_type in ('contractor', 'employee', 'not_reportable')),
  tin_type text check (tin_type in ('SSN', 'EIN', 'ITIN')),
  tin_last4 text check (tin_last4 ~ '^\d{4}$'),
  address1 text, address2 text, city text, state text, zip text,
  email text, phone text,
  w9_status text not null default 'missing' check (w9_status in ('missing', 'requested', 'received')),
  w9_signed_on date,
  w9_received_on date,
  w9_file text,                                -- path in bucket tax-documents
  backup_withholding boolean not null default false,
  exempt_payee_code text,
  notes text,
  active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- One person can drive for several companies; each of those driver records points to the same contractor.
create table pay.contractor_driver (
  driver_id uuid primary key references pay.driver on delete cascade,
  contractor_id uuid not null references pay.contractor on delete cascade,
  tenant_id uuid not null default app.current_tenant_id() references app.tenant
);
create index contractor_driver_c_idx on pay.contractor_driver (contractor_id);

create table pay.tax_adjustment (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null default app.current_tenant_id() references app.tenant,
  contractor_id uuid not null references pay.contractor,
  company_id uuid references pay.company,
  tax_year int not null,
  adj_date date not null,
  amount numeric(12,2) not null check (amount <> 0),       -- negative for a refund or reversal
  kind text not null check (kind in ('refund', 'reversal', 'correction', 'other_payment')),
  method text check (method in ('cash', 'check', 'ach', 'zelle', 'wire', 'card', 'payment_app', 'other')),
  reason text not null check (btrim(reason) <> ''),
  created_at timestamptz not null default now(),
  created_by uuid default auth.uid()
);

create table pay.tax_form (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null default app.current_tenant_id() references app.tenant,
  tax_year int not null,
  form text not null default '1099-NEC',
  payer_id uuid not null references pay.tax_payer,
  contractor_id uuid not null references pay.contractor,
  status text not null default 'draft' check (status in ('draft', 'reviewed', 'finalized', 'void')),
  corrected_of uuid references pay.tax_form,
  box1 numeric(12,2) not null default 0,                   -- nonemployee compensation
  box4 numeric(12,2) not null default 0,                   -- federal income tax withheld
  state_code text, state_payer_no text, state_income numeric(12,2), state_tax numeric(12,2),
  payer_snapshot jsonb not null,
  recipient_snapshot jsonb not null,                       -- name, address, TIN type and last 4
  calc jsonb not null,                                     -- every payment and adjustment counted, with totals
  prepared_at timestamptz not null default now(), prepared_by uuid,
  reviewed_at timestamptz, reviewed_by uuid,
  finalized_at timestamptz, finalized_by uuid,
  pdf_path text,                                           -- copy kept in bucket tax-documents
  delivered_on date, delivered_method text,
  filing_status text not null default 'not_filed' check (filing_status in ('not_filed', 'submitted', 'accepted', 'rejected')),
  filed_via text, filing_confirmation text, filed_on date, filing_recorded_by uuid,
  notes text
);
create unique index tax_form_open_uq on pay.tax_form (tenant_id, tax_year, form, payer_id, contractor_id)
  where status in ('draft', 'reviewed') ;

create function pay.tax_form_protect() returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if tg_op = 'DELETE' then
    if old.status in ('finalized') then raise exception 'A finalized form is kept permanently.' using errcode = '23001'; end if;
    return old;
  end if;
  if old.status = 'finalized' then
    -- Only delivery, filing, the stored copy and voiding (by a correction) may change.
    if (to_jsonb(new) - array['pdf_path', 'delivered_on', 'delivered_method', 'filing_status', 'filed_via', 'filing_confirmation',
                              'filed_on', 'filing_recorded_by', 'notes'])
       is distinct from (to_jsonb(old) - array['pdf_path', 'delivered_on', 'delivered_method', 'filing_status', 'filed_via',
                              'filing_confirmation', 'filed_on', 'filing_recorded_by', 'notes']) then
      raise exception 'A finalized form can''t be changed. Prepare a corrected form instead.' using errcode = '23001';
    end if;
  end if;
  return new;
end $$;
create trigger tax_form_protect before update or delete on pay.tax_form for each row execute function pay.tax_form_protect();

create function pay.contractor_touch() returns trigger
language plpgsql
set search_path = ''
as $$ begin new.updated_at := now(); return new; end $$;
create trigger contractor_touch before update on pay.contractor for each row execute function pay.contractor_touch();

-- ---------------------------------------------------------------- RLS
do $$
declare tbl text;
begin
  foreach tbl in array array['tax_rule', 'tax_payer', 'contractor', 'contractor_driver', 'tax_adjustment', 'tax_form'] loop
    execute format('alter table pay.%I enable row level security', tbl);
    execute format('alter table pay.%I force row level security', tbl);
    execute format($f$create policy %1$s_read on pay.%1$s for select to authenticated
      using (tenant_id = (select app.current_tenant_id()) and (select app.has_permission('payroll.tax')))$f$, tbl);
  end loop;
  foreach tbl in array array['tax_rule', 'tax_payer', 'contractor', 'contractor_driver', 'tax_adjustment'] loop
    execute format($f$create policy %1$s_write on pay.%1$s for all to authenticated
      using (tenant_id = (select app.current_tenant_id()) and (select app.has_permission('payroll.tax')))
      with check (tenant_id = (select app.current_tenant_id()) and (select app.has_permission('payroll.tax')))$f$, tbl);
  end loop;
end $$;
grant select, insert, update, delete on pay.tax_rule, pay.tax_payer, pay.contractor, pay.contractor_driver, pay.tax_adjustment to authenticated;
-- The last four digits are set only together with the encrypted number (by pay.set_tin).
create function pay.tin_last4_guard() returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if current_user = 'authenticated' and (tg_op = 'INSERT' and new.tin_last4 is not null
       or tg_op = 'UPDATE' and new.tin_last4 is distinct from old.tin_last4) then
    raise exception 'Set the TIN with the TIN field.' using errcode = '42501';
  end if;
  return new;
end $$;
create trigger tin_last4_guard before insert or update on pay.contractor for each row execute function pay.tin_last4_guard();
create trigger tin_last4_guard before insert or update on pay.tax_payer for each row execute function pay.tin_last4_guard();
grant select on pay.tax_form to authenticated;  -- forms change only through the functions below

-- Audit every tax change (the encrypted number never enters the log).
create function pay.audit_tax() returns trigger
language plpgsql security definer
set search_path = ''
as $$
declare
  o jsonb := case when tg_op = 'INSERT' then '{}'::jsonb else to_jsonb(old) end;
  n jsonb := case when tg_op = 'DELETE' then '{}'::jsonb else to_jsonb(new) end;
  r jsonb := case when tg_op = 'DELETE' then to_jsonb(old) else to_jsonb(new) end;
  diff jsonb; lbl text;
begin
  select jsonb_object_agg(k, jsonb_build_array(o -> k, n -> k)) into diff
    from (select jsonb_object_keys(o || n) k) s
   where k not in ('id', 'tenant_id', 'created_at', 'updated_at', 'calc', 'payer_snapshot', 'recipient_snapshot')
     and (o -> k) is distinct from (n -> k);
  if tg_op = 'UPDATE' and diff is null then return null; end if;
  lbl := case tg_table_name
    when 'contractor' then r ->> 'legal_name'
    when 'tax_payer' then 'Payer · ' || (r ->> 'legal_name')
    when 'tax_rule' then 'Tax rule ' || (r ->> 'tax_year') || ' ' || (r ->> 'form')
    when 'tax_form' then (r ->> 'form') || ' ' || (r ->> 'tax_year') || ' · ' || coalesce((select legal_name from pay.contractor where id = (r ->> 'contractor_id')::uuid), '')
    when 'tax_adjustment' then 'Adjustment ' || (r ->> 'tax_year') || ' · ' || coalesce((select legal_name from pay.contractor where id = (r ->> 'contractor_id')::uuid), '')
    when 'contractor_driver' then 'Driver link · ' || coalesce((select legal_name from pay.contractor where id = (r ->> 'contractor_id')::uuid), '')
    end;
  perform pay.audit((r ->> 'tenant_id')::uuid, 'payroll_tax', coalesce(r ->> 'id', r ->> 'driver_id', r ->> 'tenant_id')::uuid,
    'PayrollTax' || replace(initcap(replace(tg_table_name, 'tax_', '')), '_', '') || case tg_op when 'INSERT' then 'Added' when 'UPDATE' then 'Edited' else 'Deleted' end,
    lbl, coalesce(diff, '{}'));
  return null;
end $$;
revoke all on function pay.tin_last4_guard(), pay.audit_tax(), pay.tax_form_protect(), pay.contractor_touch(), pay.tenant_tax_seed() from public, anon, authenticated;
do $$
declare tbl text;
begin
  foreach tbl in array array['tax_rule', 'tax_payer', 'contractor', 'contractor_driver', 'tax_adjustment', 'tax_form'] loop
    execute format('create trigger zz_audit after insert or update or delete on pay.%I for each row execute function pay.audit_tax()', tbl);
  end loop;
end $$;

-- ---------------------------------------------------------------- TINs
create function pay.set_tin(p_kind text, p_id uuid, p_tin text, p_type text default null) returns text
language plpgsql security definer
set search_path = ''
as $$
declare t uuid := app.current_tenant_id(); d text; tbl text;
begin
  perform pay.need('payroll.tax');
  if p_kind = 'contractor' then
    if not exists (select 1 from pay.contractor where id = p_id and tenant_id = t) then raise exception 'Not found.' using errcode = 'P0002'; end if;
  elsif p_kind = 'payer' then
    if not exists (select 1 from pay.tax_payer where id = p_id and tenant_id = t) then raise exception 'Not found.' using errcode = 'P0002'; end if;
  else raise exception 'invalid kind' using errcode = '22023'; end if;

  if nullif(btrim(p_tin), '') is null then
    delete from pay.tax_secret where owner_kind = p_kind and owner_id = p_id;
    if p_kind = 'contractor' then update pay.contractor set tin_last4 = null, tin_type = coalesce(p_type, tin_type) where id = p_id;
    else update pay.tax_payer set tin_last4 = null where id = p_id; end if;
    perform pay.audit(t, 'payroll_tax', p_id, 'PayrollTaxTinRemoved', p_kind);
    return null;
  end if;
  d := pay.tin_digits(p_tin);
  insert into pay.tax_secret (owner_kind, owner_id, tenant_id, enc, updated_by)
  values (p_kind, p_id, t, extensions.pgp_sym_encrypt(d, pay.tin_key()), app.current_user_id())
  on conflict (owner_kind, owner_id) do update set enc = excluded.enc, updated_at = now(), updated_by = excluded.updated_by;
  if p_kind = 'contractor' then
    update pay.contractor set tin_last4 = right(d, 4), tin_type = coalesce(p_type, tin_type) where id = p_id;
  else
    update pay.tax_payer set tin_last4 = right(d, 4) where id = p_id;
  end if;
  perform pay.audit(t, 'payroll_tax', p_id, 'PayrollTaxTinSet', p_kind || ' · ending ' || right(d, 4));
  return right(d, 4);
end $$;

-- The full number, for printing a recipient copy or for the accountant. Every reveal is logged.
create function pay.reveal_tin(p_kind text, p_id uuid, p_reason text) returns text
language plpgsql security definer
set search_path = ''
as $$
declare t uuid := app.current_tenant_id(); d text;
begin
  perform pay.need('payroll.tax');
  perform pay.need('payroll.tax_reveal');
  if coalesce(btrim(p_reason), '') = '' then raise exception 'Say why the full number is needed.' using errcode = '22023'; end if;
  select extensions.pgp_sym_decrypt(enc, pay.tin_key()) into d from pay.tax_secret
   where owner_kind = p_kind and owner_id = p_id and tenant_id = t;
  perform pay.audit(t, 'payroll_tax', p_id, 'PayrollTaxTinRevealed', p_kind || coalesce(' · ending ' || right(d, 4), ' · none on file'),
    jsonb_build_object('reason', jsonb_build_array(null, p_reason)));
  return d;
end $$;

-- ---------------------------------------------------------------- yearly payments
-- Every driver payment and adjustment for a tax year, with whether it counts toward a 1099 and why.
-- Payment date: Date Paid if entered, otherwise the week's pay day, otherwise the last day of the week (flagged).
create function pay.tax_payments(p_year int, p_contractor uuid default null) returns table (
  source text, ref_id uuid, contractor_id uuid, driver_id uuid, company_id uuid, payer_id uuid, week_start date,
  pay_date date, date_basis text, truck_number text, driver_name text, amount numeric, method text,
  reportable boolean, reason text)
language plpgsql stable security definer
set search_path = ''
as $$
#variable_conflict use_column
declare t uuid := app.current_tenant_id(); rule pay.tax_rule; dflt uuid;
begin
  perform pay.need('payroll.tax');
  select * into rule from pay.tax_rule where tenant_id = t and tax_year = p_year and form = '1099-NEC';
  select id into dflt from pay.tax_payer where tenant_id = t and is_default;
  return query
  with lines as (
    select 'line'::text as source, l.id as ref_id, cd.contractor_id, l.driver_id, l.company_id,
           coalesce(c.payer_id, dflt) as payer_id, w.week_start,
           coalesce(l.paid_date, w.pay_date, w.week_end) as pay_date,
           case when l.paid_date is not null then 'date_paid' when w.pay_date is not null then 'week_pay_day' else 'week_end_assumed' end as date_basis,
           l.truck_number, l.driver_name, coalesce(l.paid_amount, 0)::numeric as amount, l.paid_method as method,
           c.kind as company_kind
      from pay.line l
      join pay.week w on w.id = l.week_id
      join pay.company c on c.id = l.company_id
      left join pay.contractor_driver cd on cd.driver_id = l.driver_id
     where l.tenant_id = t and coalesce(l.paid_amount, 0) <> 0
       and extract(year from coalesce(l.paid_date, w.pay_date, w.week_end)) = p_year
       and (p_contractor is null or cd.contractor_id = p_contractor)
    union all
    select 'adjustment', a.id, a.contractor_id, null, a.company_id, coalesce(c.payer_id, dflt), null, a.adj_date, 'adjustment_date',
           null, null, a.amount, a.method, c.kind
      from pay.tax_adjustment a left join pay.company c on c.id = a.company_id
     where a.tenant_id = t and a.tax_year = p_year and (p_contractor is null or a.contractor_id = p_contractor)
  )
  select x.source, x.ref_id, x.contractor_id, x.driver_id, x.company_id, x.payer_id, x.week_start, x.pay_date, x.date_basis,
         x.truck_number, x.driver_name, x.amount, x.method,
         (x.contractor_id is not null and k.payee_type = 'contractor'
          and not (coalesce(x.method, '') = any (coalesce(rule.excluded_methods, '{}')))
          and not (coalesce(k.tax_classification, '') = any (coalesce(rule.exempt_classifications, '{}')))) as reportable,
         case
           when x.contractor_id is null then 'Not linked to a contractor profile yet'
           when k.payee_type = 'employee' then 'Employee (W-2), not a 1099 payment'
           when k.payee_type = 'not_reportable' then 'Marked not reportable on the profile'
           when coalesce(x.method, '') = any (coalesce(rule.excluded_methods, '{}')) then 'Paid by card or payment app (reported on 1099-K by that company)'
           when coalesce(k.tax_classification, '') = any (coalesce(rule.exempt_classifications, '{}')) then 'Corporation (generally exempt)'
           else 'Counts toward 1099-NEC box 1' end as reason
    from lines x left join pay.contractor k on k.id = x.contractor_id;
end $$;

-- ---------------------------------------------------------------- 1099 workflow
create function pay.tax_prepare(p_year int, p_contractor uuid, p_payer uuid default null) returns uuid
language plpgsql security definer
set search_path = ''
as $$
declare
  t uuid := app.current_tenant_id(); k pay.contractor; p pay.tax_payer; rule pay.tax_rule; fid uuid; f pay.tax_form; v_calc jsonb; v_total numeric;
begin
  perform pay.need('payroll.tax');
  select * into rule from pay.tax_rule where tenant_id = t and tax_year = p_year and form = '1099-NEC';
  if rule.tax_year is null then raise exception 'There is no 1099-NEC rule for %. Add it under Tax rules first.', p_year using errcode = '22023'; end if;
  select * into k from pay.contractor where id = p_contractor and tenant_id = t;
  if k.id is null then raise exception 'Contractor not found.' using errcode = 'P0002'; end if;
  select * into p from pay.tax_payer where tenant_id = t and id = coalesce(p_payer, (select id from pay.tax_payer where tenant_id = t and is_default));
  if p.id is null then raise exception 'Set up your company (the payer) first.' using errcode = '22023'; end if;

  with pm as (select * from pay.tax_payments(p_year, p_contractor) x where x.payer_id = p.id)
  select jsonb_build_object(
      'payments', coalesce((select jsonb_agg(jsonb_build_object('source', source, 'id', ref_id, 'company_id', company_id,
                    'company', (select name from pay.company where id = pm.company_id), 'week_start', week_start, 'pay_date', pay_date,
                    'date_basis', date_basis, 'truck', truck_number, 'driver_name', driver_name, 'amount', amount, 'method', method,
                    'reportable', reportable, 'reason', reason) order by pay_date, source) from pm), '[]'),
      'by_company', coalesce((select jsonb_object_agg(coalesce(cn, '(none)'), s) from
                    (select (select name from pay.company where id = pm.company_id) cn, sum(amount) s from pm where reportable group by 1) q), '{}'),
      'by_month', coalesce((select jsonb_object_agg(m, s) from (select to_char(pay_date, 'YYYY-MM') m, sum(amount) s from pm where reportable group by 1) q), '{}'),
      'reportable_total', coalesce((select sum(amount) from pm where reportable), 0),
      'excluded_total', coalesce((select sum(amount) from pm where not reportable), 0),
      'assumed_dates', (select count(*) from pm where date_basis = 'week_end_assumed'),
      'threshold', rule.threshold, 'rule', to_jsonb(rule), 'computed_at', now())
    into v_calc;
  v_total := (v_calc ->> 'reportable_total')::numeric;

  select * into f from pay.tax_form where tenant_id = t and tax_year = p_year and form = '1099-NEC' and payer_id = p.id
     and contractor_id = k.id and status in ('draft', 'reviewed') for update;
  if f.id is null then
    insert into pay.tax_form (tenant_id, tax_year, payer_id, contractor_id, box1, payer_snapshot, recipient_snapshot, calc, prepared_by,
                              corrected_of)
    values (t, p_year, p.id, k.id, v_total, to_jsonb(p), jsonb_build_object('legal_name', k.legal_name, 'business_name', k.business_name,
              'address1', k.address1, 'address2', k.address2, 'city', k.city, 'state', k.state, 'zip', k.zip,
              'tin_type', k.tin_type, 'tin_last4', k.tin_last4, 'tax_classification', k.tax_classification), v_calc, app.current_user_id(),
            (select id from pay.tax_form where tenant_id = t and tax_year = p_year and payer_id = p.id and contractor_id = k.id and status = 'finalized'
              order by finalized_at desc limit 1))
    returning id into fid;
  else
    update pay.tax_form set box1 = v_total, payer_snapshot = to_jsonb(p), status = 'draft', reviewed_at = null, reviewed_by = null,
           recipient_snapshot = jsonb_build_object('legal_name', k.legal_name, 'business_name', k.business_name,
              'address1', k.address1, 'address2', k.address2, 'city', k.city, 'state', k.state, 'zip', k.zip,
              'tin_type', k.tin_type, 'tin_last4', k.tin_last4, 'tax_classification', k.tax_classification),
           calc = v_calc, prepared_at = now(), prepared_by = app.current_user_id()
     where id = f.id returning id into fid;
  end if;
  return fid;
end $$;

-- What still blocks a form from being finalized.
create function pay.tax_form_problems(p_form uuid) returns text[]
language sql stable security definer
set search_path = ''
as $$
  select array_remove(array[
    case when not exists (select 1 from pay.tax_secret s where s.owner_kind = 'contractor' and s.owner_id = f.contractor_id) then 'Recipient TIN is missing' end,
    case when not exists (select 1 from pay.tax_secret s where s.owner_kind = 'payer' and s.owner_id = f.payer_id) then 'Payer EIN is missing' end,
    case when coalesce(f.recipient_snapshot ->> 'address1', '') = '' or coalesce(f.recipient_snapshot ->> 'city', '') = ''
           or coalesce(f.recipient_snapshot ->> 'state', '') = '' or coalesce(f.recipient_snapshot ->> 'zip', '') = '' then 'Recipient address is incomplete' end,
    case when coalesce(f.payer_snapshot ->> 'address1', '') = '' then 'Payer address is incomplete' end,
    case when k.w9_status <> 'received' then 'W-9 not received' end,
    case when k.tax_classification is null then 'Tax classification not set' end,
    case when f.box1 <= 0 then 'Nothing to report' end
  ], null)
  from pay.tax_form f join pay.contractor k on k.id = f.contractor_id
  where f.id = p_form and f.tenant_id = app.current_tenant_id();
$$;

create function pay.tax_set_status(p_form uuid, p_status text, p_note text default null) returns void
language plpgsql security definer
set search_path = ''
as $$
declare f pay.tax_form; probs text[];
begin
  perform pay.need('payroll.tax');
  select * into f from pay.tax_form where id = p_form and tenant_id = app.current_tenant_id() for update;
  if f.id is null then raise exception 'Form not found.' using errcode = 'P0002'; end if;
  if p_status = 'reviewed' and f.status = 'draft' then
    update pay.tax_form set status = 'reviewed', reviewed_at = now(), reviewed_by = app.current_user_id(), notes = coalesce(p_note, notes) where id = f.id;
  elsif p_status = 'draft' and f.status = 'reviewed' then
    update pay.tax_form set status = 'draft', reviewed_at = null, reviewed_by = null where id = f.id;
  elsif p_status = 'finalized' and f.status = 'reviewed' then
    perform pay.need('payroll.tax_finalize');
    probs := pay.tax_form_problems(f.id);
    if cardinality(probs) > 0 then raise exception 'Can''t finalize yet: %', array_to_string(probs, '; ') using errcode = '22023'; end if;
    -- Freeze the recipient's number with the form, so a later profile change can't alter a finalized form.
    insert into pay.tax_secret (owner_kind, owner_id, tenant_id, enc, updated_by)
    select 'form', f.id, f.tenant_id, s.enc, app.current_user_id() from pay.tax_secret s
     where s.owner_kind = 'contractor' and s.owner_id = f.contractor_id
    on conflict (owner_kind, owner_id) do update set enc = excluded.enc;
    update pay.tax_form set status = 'finalized', finalized_at = now(), finalized_by = app.current_user_id(), notes = coalesce(p_note, notes) where id = f.id;
  elsif p_status = 'void' and f.status in ('draft', 'reviewed') then
    update pay.tax_form set status = 'void', notes = coalesce(p_note, notes) where id = f.id;
  else
    raise exception 'A % form can''t be changed to %.', f.status, p_status using errcode = '22023';
  end if;
end $$;

create function pay.tax_record_delivery(p_form uuid, p_on date, p_method text) returns void
language plpgsql security definer
set search_path = ''
as $$
begin
  perform pay.need('payroll.tax_finalize');
  update pay.tax_form set delivered_on = p_on, delivered_method = nullif(btrim(p_method), '')
   where id = p_form and tenant_id = app.current_tenant_id() and status = 'finalized';
  if not found then raise exception 'Only a finalized form can be marked as given to the recipient.' using errcode = '22023'; end if;
end $$;

-- Filing happens outside this website (IRS IRIS, FIRE, or a filing service). This only records what happened.
create function pay.tax_record_filing(p_form uuid, p_status text, p_via text, p_confirmation text, p_on date) returns void
language plpgsql security definer
set search_path = ''
as $$
begin
  perform pay.need('payroll.tax_finalize');
  if p_status not in ('not_filed', 'submitted', 'accepted', 'rejected') then raise exception 'invalid filing status' using errcode = '22023'; end if;
  if p_status in ('submitted', 'accepted') and (coalesce(btrim(p_via), '') = '' or coalesce(btrim(p_confirmation), '') = '' or p_on is null) then
    raise exception 'Enter where it was filed, the confirmation or receipt ID it gave you, and the date.' using errcode = '22023';
  end if;
  update pay.tax_form set filing_status = p_status, filed_via = nullif(btrim(p_via), ''), filing_confirmation = nullif(btrim(p_confirmation), ''),
         filed_on = p_on, filing_recorded_by = app.current_user_id()
   where id = p_form and tenant_id = app.current_tenant_id() and status = 'finalized';
  if not found then raise exception 'Only a finalized form can be filed.' using errcode = '22023'; end if;
end $$;

create function pay.tax_set_pdf(p_form uuid, p_path text) returns void
language plpgsql security definer
set search_path = ''
as $$
begin
  perform pay.need('payroll.tax');
  update pay.tax_form set pdf_path = p_path where id = p_form and tenant_id = app.current_tenant_id() and status = 'finalized' and pdf_path is null;
end $$;

do $$
declare f record;
begin
  for f in select p.oid::regprocedure as sig from pg_proc p join pg_namespace n on n.oid = p.pronamespace
            where n.nspname = 'pay' and p.proname in ('set_tin', 'reveal_tin', 'tax_payments', 'tax_prepare', 'tax_form_problems',
              'tax_set_status', 'tax_record_delivery', 'tax_record_filing', 'tax_set_pdf', 'tin_digits') loop
    execute format('revoke all on function %s from public, anon', f.sig);
    execute format('grant execute on function %s to authenticated', f.sig);
  end loop;
end $$;

-- ---------------------------------------------------------------- W-9s and kept copies of forms
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('tax-documents', 'tax-documents', false, 10485760, array['application/pdf', 'image/jpeg', 'image/png', 'image/heic'])
on conflict (id) do nothing;
-- Path <tenant_id>/w9/<contractor_id>/<file> or <tenant_id>/forms/<year>/<form_id>.pdf.
create policy tax_documents_read on storage.objects for select to authenticated
  using (bucket_id = 'tax-documents' and (storage.foldername(name))[1] = (select app.current_tenant_id())::text
         and (select app.has_permission('payroll.tax')));
create policy tax_documents_insert on storage.objects for insert to authenticated
  with check (bucket_id = 'tax-documents' and (storage.foldername(name))[1] = (select app.current_tenant_id())::text
              and (select app.has_permission('payroll.tax')));
-- W-9s can be replaced; kept copies of finalized forms can't be removed.
create policy tax_documents_delete on storage.objects for delete to authenticated
  using (bucket_id = 'tax-documents' and (storage.foldername(name))[1] = (select app.current_tenant_id())::text
         and (storage.foldername(name))[2] = 'w9' and (select app.has_permission('payroll.tax')));
