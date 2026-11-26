-- Expenses, lines, receipts, recurring templates, payments and allocations.

create table app.expense_number_seq (
  tenant_id uuid primary key references app.tenant,
  last_value bigint not null default 0
);

create table app.expense (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references app.tenant,
  branch_id uuid not null,
  number text not null,
  status app.expense_status not null default 'draft',
  expense_date date not null,
  vendor_id uuid,
  unit_id uuid,
  currency char(3) not null references app.currency,
  subtotal_minor bigint not null default 0 check (subtotal_minor >= 0),
  tax_minor bigint not null default 0 check (tax_minor >= 0),
  total_minor bigint not null default 0 check (total_minor >= 0),
  paid_minor bigint not null default 0,
  description text not null check (length(btrim(description)) between 1 and 2000),
  submitted_at timestamptz, submitted_by uuid,
  approved_at timestamptz,  approved_by uuid, self_approved boolean,
  rejected_at timestamptz,  rejected_by uuid, rejection_reason text,
  voided_at timestamptz,    voided_by uuid,   void_reason text,
  version int not null default 1,
  legacy_id bigint,
  created_at timestamptz not null default now(),
  created_by uuid not null,
  updated_at timestamptz,
  updated_by uuid,
  unique (tenant_id, number),
  unique (tenant_id, id),
  unique (tenant_id, legacy_id),
  check (total_minor = subtotal_minor + tax_minor),
  check (paid_minor between 0 and total_minor),
  check (status = 'voided' or (status = 'paid') = (paid_minor = total_minor and total_minor > 0)),
  check (status = 'voided' or paid_minor = 0 or status in ('partially_paid', 'paid')),
  check (status <> 'partially_paid' or (paid_minor > 0 and paid_minor < total_minor)),
  foreign key (tenant_id, branch_id) references app.branch (tenant_id, id),
  foreign key (tenant_id, vendor_id) references app.vendor (tenant_id, id),
  foreign key (tenant_id, unit_id) references app.unit (tenant_id, id)
);
create index on app.expense (tenant_id, status, expense_date);
create index on app.expense (tenant_id, branch_id, expense_date desc);
create index on app.expense (tenant_id, created_by);

alter table app.journal_line
  add foreign key (tenant_id, expense_id) references app.expense (tenant_id, id);

create table app.expense_line (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null,
  expense_id uuid not null,
  line_no smallint not null check (line_no between 1 and 200),
  category_id uuid not null,
  unit_id uuid,
  description text,
  quantity numeric(18,4) not null default 1 check (quantity > 0),
  unit_price_minor bigint not null check (unit_price_minor >= 0),
  tax_rate_id uuid,
  net_minor bigint not null check (net_minor >= 0),
  tax_minor bigint not null default 0 check (tax_minor >= 0),
  total_minor bigint not null,
  check (total_minor = net_minor + tax_minor),
  unique (expense_id, line_no),
  foreign key (tenant_id, expense_id) references app.expense (tenant_id, id) on delete cascade,
  foreign key (tenant_id, category_id) references app.expense_category (tenant_id, id),
  foreign key (tenant_id, unit_id) references app.unit (tenant_id, id),
  foreign key (tenant_id, tax_rate_id) references app.tax_rate (tenant_id, id)
);

create table app.attachment (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null,
  expense_id uuid not null,
  storage_key text not null unique,
  file_name text not null,
  content_type text not null check (content_type in ('image/jpeg', 'image/png', 'image/heic', 'application/pdf')),
  byte_size int not null check (byte_size between 1 and 10485760),
  sha256 text check (sha256 ~ '^[0-9a-f]{64}$'),
  uploaded_by uuid not null,
  uploaded_at timestamptz not null default now(),
  foreign key (tenant_id, expense_id) references app.expense (tenant_id, id)
);

create table app.recurring_expense (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references app.tenant,
  branch_id uuid not null,
  template jsonb not null check (jsonb_typeof(template) = 'object'),
  cadence app.cadence not null,
  next_run_on date not null,
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  created_by uuid not null,
  foreign key (tenant_id, branch_id) references app.branch (tenant_id, id)
);

create table app.payment (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references app.tenant,
  branch_id uuid not null,
  vendor_id uuid,
  method app.payment_method not null,
  reference text,
  paid_on date not null,
  currency char(3) not null references app.currency,
  amount_minor bigint not null check (amount_minor > 0),
  journal_entry_id uuid,
  voided_at timestamptz, voided_by uuid, void_reason text,
  created_at timestamptz not null default now(),
  created_by uuid not null,
  unique (tenant_id, id),
  foreign key (tenant_id, branch_id) references app.branch (tenant_id, id),
  foreign key (tenant_id, vendor_id) references app.vendor (tenant_id, id)
);

create table app.payment_allocation (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null,
  payment_id uuid not null,
  expense_id uuid not null,
  amount_minor bigint not null check (amount_minor > 0),
  unique (payment_id, expense_id),
  foreign key (tenant_id, payment_id) references app.payment (tenant_id, id),
  foreign key (tenant_id, expense_id) references app.expense (tenant_id, id)
);
create index on app.payment_allocation (tenant_id, expense_id);

-- Σ allocations = payment amount, at commit.
create function app.payment_fully_allocated() returns trigger
language plpgsql
set search_path = ''
as $$
declare
  pid uuid := (to_jsonb(new) ->> case when tg_table_name = 'payment' then 'id' else 'payment_id' end)::uuid;
  amt bigint; alloc bigint;
begin
  select amount_minor into amt from app.payment where id = pid;
  select coalesce(sum(amount_minor), 0) into alloc from app.payment_allocation where payment_id = pid;
  if amt is distinct from alloc then
    raise exception 'payment % allocates % of %', pid, alloc, amt using errcode = '23514';
  end if;
  return null;
end $$;
create constraint trigger payment_allocated after insert on app.payment
  deferrable initially deferred for each row execute function app.payment_fully_allocated();
create constraint trigger payment_allocation_sum after insert on app.payment_allocation
  deferrable initially deferred for each row execute function app.payment_fully_allocated();

create trigger payment_allocation_immutable before update or delete on app.payment_allocation
  for each row execute function app.forbid_change();

-- ---------------------------------------------------------------- state machine guard
create table app.allowed_transition (
  from_status app.expense_status not null,
  to_status app.expense_status not null,
  primary key (from_status, to_status)
);
insert into app.allowed_transition values
  ('draft', 'submitted'), ('draft', 'voided'),
  ('submitted', 'approved'), ('submitted', 'rejected'), ('submitted', 'voided'),
  ('rejected', 'draft'), ('rejected', 'voided'),
  ('approved', 'partially_paid'), ('approved', 'paid'), ('approved', 'voided'),
  ('partially_paid', 'partially_paid'), ('partially_paid', 'paid'),
  -- payment void reopens the balance
  ('paid', 'partially_paid'), ('paid', 'approved'), ('partially_paid', 'approved');

create function app.expense_guard() returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if tg_op = 'DELETE' then
    raise exception 'expenses cannot be deleted; void them instead' using errcode = '42501';
  end if;
  if new.status <> old.status
     and not exists (select 1 from app.allowed_transition
                      where from_status = old.status and to_status = new.status) then
    raise exception 'illegal expense transition % -> %', old.status, new.status using errcode = '23514';
  end if;
  if old.status not in ('draft', 'rejected')
     and (new.subtotal_minor, new.tax_minor, new.total_minor, new.expense_date, new.vendor_id, new.unit_id, new.branch_id, new.currency)
         is distinct from
         (old.subtotal_minor, old.tax_minor, old.total_minor, old.expense_date, old.vendor_id, old.unit_id, old.branch_id, old.currency) then
    raise exception 'expense % is no longer editable', old.number using errcode = '23514';
  end if;
  new.version := old.version + 1;
  return new;
end $$;
create trigger expense_guard before update or delete on app.expense
  for each row execute function app.expense_guard();

create function app.expense_line_guard() returns trigger
language plpgsql
set search_path = ''
as $$
declare
  s app.expense_status;
begin
  select status into s from app.expense where id = coalesce(new.expense_id, old.expense_id);
  if s is not null and s not in ('draft', 'rejected') then
    raise exception 'lines of a submitted expense cannot change' using errcode = '23514';
  end if;
  return coalesce(new, old);
end $$;
create trigger expense_line_guard before insert or update or delete on app.expense_line
  for each row execute function app.expense_line_guard();

-- ---------------------------------------------------------------- reporting projection
create table app.report_spend_daily (
  tenant_id uuid not null references app.tenant,
  branch_id uuid not null,
  day date not null,
  category_id uuid not null,
  unit_id uuid,
  vendor_id uuid,
  amount_minor bigint not null
);
create unique index report_spend_daily_uq on app.report_spend_daily
  (tenant_id, branch_id, day, category_id, coalesce(unit_id, '00000000-0000-0000-0000-000000000000'::uuid),
   coalesce(vendor_id, '00000000-0000-0000-0000-000000000000'::uuid));

-- ---------------------------------------------------------------- RLS
alter table app.expense_number_seq enable row level security; alter table app.expense_number_seq force row level security;
alter table app.expense enable row level security;            alter table app.expense force row level security;
alter table app.expense_line enable row level security;       alter table app.expense_line force row level security;
alter table app.attachment enable row level security;         alter table app.attachment force row level security;
alter table app.recurring_expense enable row level security;  alter table app.recurring_expense force row level security;
alter table app.payment enable row level security;            alter table app.payment force row level security;
alter table app.payment_allocation enable row level security; alter table app.payment_allocation force row level security;
alter table app.allowed_transition enable row level security; alter table app.allowed_transition force row level security;
alter table app.report_spend_daily enable row level security; alter table app.report_spend_daily force row level security;

create function app.can_read_expense(e_tenant uuid, e_branch uuid, e_creator uuid) returns boolean
language sql stable security definer
set search_path = ''
as $$
  select e_tenant = app.current_tenant_id() and app.can_see_branch(e_branch)
     and (app.has_permission('expense.read_all')
          or (app.has_permission('expense.read_own') and e_creator = app.current_user_id()))
$$;
grant execute on function app.can_read_expense(uuid, uuid, uuid) to authenticated, app_commands;

create policy expense_read on app.expense for select to authenticated
  using (app.can_read_expense(tenant_id, branch_id, created_by));
create policy expense_line_read on app.expense_line for select to authenticated
  using (exists (select 1 from app.expense e where e.id = expense_id));
create policy attachment_read on app.attachment for select to authenticated
  using (exists (select 1 from app.expense e where e.id = expense_id));
create policy recurring_read on app.recurring_expense for select to authenticated
  using (tenant_id = app.current_tenant_id() and app.can_see_branch(branch_id) and app.has_permission('expense.read_all'));
create policy payment_read on app.payment for select to authenticated
  using (tenant_id = app.current_tenant_id() and app.can_see_branch(branch_id)
         and (app.has_permission('report.read') or app.has_permission('payment.record')
              or app.has_permission('expense.read_all')));
create policy payment_allocation_read on app.payment_allocation for select to authenticated
  using (exists (select 1 from app.payment p where p.id = payment_id));
create policy allowed_transition_read on app.allowed_transition for select to authenticated using (true);
create policy report_spend_read on app.report_spend_daily for select to authenticated
  using (tenant_id = app.current_tenant_id() and app.has_permission('report.read') and app.can_see_branch(branch_id));

-- Expense history timeline for anyone who can read the expense.
create policy domain_event_expense_read on app.domain_event for select to authenticated
  using (tenant_id = app.current_tenant_id() and stream_type = 'expense'
         and exists (select 1 from app.expense e where e.id = stream_id));

grant select on app.expense, app.expense_line, app.attachment, app.recurring_expense, app.payment,
  app.payment_allocation, app.allowed_transition, app.report_spend_daily to authenticated;
