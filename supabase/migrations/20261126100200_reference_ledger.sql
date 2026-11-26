-- Fleet, vendors, chart of accounts, categories, tax, periods and the double-entry ledger (ADR 0009).

create table app.unit (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references app.tenant,
  branch_id uuid not null,
  unit_number text not null check (length(btrim(unit_number)) between 1 and 50),
  kind app.unit_kind not null default 'other',
  vin text,
  plate text,
  plate_state text,
  make text,
  model text,
  model_year smallint check (model_year between 1950 and 2100),
  status app.unit_status not null default 'active',
  needs_review boolean not null default false,
  created_at timestamptz not null default now(),
  created_by uuid not null,
  updated_at timestamptz,
  updated_by uuid,
  unique (tenant_id, id),
  foreign key (tenant_id, branch_id) references app.branch (tenant_id, id)
);
create unique index unit_number_uq on app.unit (tenant_id, lower(unit_number));

create table app.vendor (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references app.tenant,
  name text not null check (length(btrim(name)) between 1 and 200),
  kind app.vendor_kind not null default 'other',
  phone text,
  email text,
  tax_id text,
  payment_terms_days smallint not null default 0 check (payment_terms_days between 0 and 365),
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  created_by uuid not null,
  updated_at timestamptz,
  updated_by uuid,
  unique (tenant_id, id)
);
create unique index vendor_name_uq on app.vendor (tenant_id, lower(name));

create table app.account (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references app.tenant,
  code text not null,
  name_en text not null,
  name_ar text not null,
  type app.account_type not null,
  system_key text,
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  created_by uuid not null,
  unique (tenant_id, code),
  unique (tenant_id, id)
);
create unique index account_system_key_uq on app.account (tenant_id, system_key) where system_key is not null;

create table app.expense_category (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references app.tenant,
  key text not null check (key ~ '^[a-z0-9_]+$'),
  "group" app.category_group not null,
  name_en text not null,
  name_ar text not null,
  expense_account_id uuid not null,
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  created_by uuid not null,
  unique (tenant_id, key),
  unique (tenant_id, id),
  foreign key (tenant_id, expense_account_id) references app.account (tenant_id, id)
);

create table app.tax_rate (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references app.tenant,
  name text not null,
  rate_bp int not null check (rate_bp between 0 and 10000),
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  created_by uuid not null,
  unique (tenant_id, id)
);

create table app.payment_method_account (
  tenant_id uuid not null references app.tenant,
  method app.payment_method not null,
  account_id uuid not null,
  primary key (tenant_id, method),
  foreign key (tenant_id, account_id) references app.account (tenant_id, id)
);

create table app.period (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references app.tenant,
  name text not null,
  starts_on date not null,
  ends_on date not null,
  status app.period_status not null default 'open',
  closed_by uuid,
  closed_at timestamptz,
  created_at timestamptz not null default now(),
  created_by uuid not null,
  check (ends_on >= starts_on),
  exclude using gist (tenant_id with =, daterange(starts_on, ends_on, '[]') with &&)
);

-- ---------------------------------------------------------------- ledger
create table app.journal_entry (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references app.tenant,
  branch_id uuid not null,
  posting_date date not null,
  currency char(3) not null references app.currency,
  source_event_seq bigint,
  memo text not null,
  reverses_entry_id uuid unique references app.journal_entry,
  created_at timestamptz not null default now(),
  created_by uuid not null,
  unique (tenant_id, id),
  foreign key (tenant_id, branch_id) references app.branch (tenant_id, id)
);

create table app.journal_line (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null,
  entry_id uuid not null,
  line_no smallint not null check (line_no >= 1),
  account_id uuid not null,
  debit_minor bigint not null default 0 check (debit_minor >= 0),
  credit_minor bigint not null default 0 check (credit_minor >= 0),
  unit_id uuid,
  vendor_id uuid,
  expense_id uuid,
  check ((debit_minor > 0) <> (credit_minor > 0)),
  unique (entry_id, line_no),
  foreign key (tenant_id, entry_id) references app.journal_entry (tenant_id, id),
  foreign key (tenant_id, account_id) references app.account (tenant_id, id),
  foreign key (tenant_id, unit_id) references app.unit (tenant_id, id),
  foreign key (tenant_id, vendor_id) references app.vendor (tenant_id, id)
);
create index on app.journal_line (tenant_id, account_id);
create index on app.journal_line (tenant_id, expense_id);
create index on app.journal_line (tenant_id, unit_id);

-- Σ debit = Σ credit per entry, checked at commit (deferred), and an entry has ≥ 2 lines.
create function app.journal_entry_balanced() returns trigger
language plpgsql
set search_path = ''
as $$
declare
  d bigint; c bigint; n int; eid uuid;
begin
  if tg_table_name = 'journal_entry' then
    eid := (to_jsonb(new) ->> 'id')::uuid;
  else
    eid := (to_jsonb(new) ->> 'entry_id')::uuid;
  end if;
  select coalesce(sum(debit_minor), 0), coalesce(sum(credit_minor), 0), count(*)
    into d, c, n from app.journal_line where entry_id = eid;
  if n < 2 or d <> c then
    raise exception 'journal entry % is not balanced (debit %, credit %, lines %)', eid, d, c, n
      using errcode = '23514';
  end if;
  return null;
end $$;

create constraint trigger journal_line_balanced after insert on app.journal_line
  deferrable initially deferred for each row execute function app.journal_entry_balanced();
create constraint trigger journal_entry_balanced after insert on app.journal_entry
  deferrable initially deferred for each row execute function app.journal_entry_balanced();

create trigger journal_entry_immutable before update or delete on app.journal_entry
  for each row execute function app.forbid_change();
create trigger journal_line_immutable before update or delete on app.journal_line
  for each row execute function app.forbid_change();

-- No postings into a closed period.
create function app.journal_entry_period_open() returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if exists (select 1 from app.period p
              where p.tenant_id = new.tenant_id and p.status = 'closed'
                and new.posting_date between p.starts_on and p.ends_on) then
    raise exception 'posting date % falls in a closed period', new.posting_date using errcode = '23514';
  end if;
  return new;
end $$;
create trigger journal_entry_period_open before insert on app.journal_entry
  for each row execute function app.journal_entry_period_open();

-- Periods: only open → closed, never reopened or edited after closing.
create function app.period_guard() returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if tg_op = 'DELETE' then
    raise exception 'periods cannot be deleted' using errcode = '42501';
  end if;
  if old.status = 'closed' then
    raise exception 'closed periods are final' using errcode = '23514';
  end if;
  if new.starts_on <> old.starts_on or new.ends_on <> old.ends_on or new.tenant_id <> old.tenant_id then
    raise exception 'period dates cannot change' using errcode = '23514';
  end if;
  return new;
end $$;
create trigger period_guard before update or delete on app.period
  for each row execute function app.period_guard();

-- ---------------------------------------------------------------- RLS
alter table app.unit enable row level security;                   alter table app.unit force row level security;
alter table app.vendor enable row level security;                 alter table app.vendor force row level security;
alter table app.account enable row level security;                alter table app.account force row level security;
alter table app.expense_category enable row level security;       alter table app.expense_category force row level security;
alter table app.tax_rate enable row level security;               alter table app.tax_rate force row level security;
alter table app.payment_method_account enable row level security; alter table app.payment_method_account force row level security;
alter table app.period enable row level security;                 alter table app.period force row level security;
alter table app.journal_entry enable row level security;          alter table app.journal_entry force row level security;
alter table app.journal_line enable row level security;           alter table app.journal_line force row level security;

create policy unit_read on app.unit for select to authenticated
  using (tenant_id = app.current_tenant_id() and app.can_see_branch(branch_id));
create policy vendor_read on app.vendor for select to authenticated using (tenant_id = app.current_tenant_id());
create policy account_read on app.account for select to authenticated using (tenant_id = app.current_tenant_id());
create policy category_read on app.expense_category for select to authenticated using (tenant_id = app.current_tenant_id());
create policy tax_rate_read on app.tax_rate for select to authenticated using (tenant_id = app.current_tenant_id());
create policy pma_read on app.payment_method_account for select to authenticated using (tenant_id = app.current_tenant_id());
create policy period_read on app.period for select to authenticated using (tenant_id = app.current_tenant_id());
create policy journal_entry_read on app.journal_entry for select to authenticated
  using (tenant_id = app.current_tenant_id() and app.has_permission('report.read') and app.can_see_branch(branch_id));
create policy journal_line_read on app.journal_line for select to authenticated
  using (tenant_id = app.current_tenant_id() and app.has_permission('report.read')
         and exists (select 1 from app.journal_entry je where je.id = entry_id and app.can_see_branch(je.branch_id)));

grant select on app.unit, app.vendor, app.account, app.expense_category, app.tax_rate,
  app.payment_method_account, app.period, app.journal_entry, app.journal_line to authenticated;
