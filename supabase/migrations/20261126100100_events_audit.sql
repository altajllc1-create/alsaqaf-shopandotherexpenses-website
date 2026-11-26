-- Event log = audit trail (ADRs 0004, 0008), delivery offsets (ADR 0010), idempotency, alerts.

create table app.domain_event (
  tenant_id uuid not null references app.tenant,
  seq bigint not null,
  id uuid not null default gen_random_uuid() unique,
  stream_type text not null,
  stream_id uuid not null,
  stream_version int not null check (stream_version >= 1),
  event_type text not null check (event_type ~ '^[A-Z][A-Za-z]+$'),
  event_version smallint not null default 1,
  payload jsonb not null default '{}'::jsonb,
  actor_id uuid,
  request_id text,
  occurred_at timestamptz not null default now(),
  before_hash text,
  after_hash text,
  prev_hash text not null,
  hash text not null,
  primary key (tenant_id, seq),
  unique (tenant_id, stream_type, stream_id, stream_version)
);
create index on app.domain_event (tenant_id, stream_id);
create index on app.domain_event (tenant_id, event_type, occurred_at);

create table app.event_chain_head (
  tenant_id uuid primary key references app.tenant,
  last_seq bigint not null default 0,
  last_hash text not null default repeat('0', 64)
);

create function app.event_hash_input(e app.domain_event) returns text
language sql immutable
set search_path = ''
as $$
  select jsonb_build_object(
    'tenant_id', e.tenant_id, 'seq', e.seq, 'id', e.id,
    'stream_type', e.stream_type, 'stream_id', e.stream_id, 'stream_version', e.stream_version,
    'event_type', e.event_type, 'event_version', e.event_version, 'payload', e.payload,
    'actor_id', e.actor_id, 'request_id', e.request_id,
    'occurred_at', to_char(e.occurred_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
    'before_hash', e.before_hash, 'after_hash', e.after_hash, 'prev_hash', e.prev_hash)::text
$$;

-- Assign seq and chain the hash; the head row lock makes the chain linear per tenant.
create function app.domain_event_chain() returns trigger
language plpgsql
set search_path = ''
as $$
declare
  h app.event_chain_head;
begin
  insert into app.event_chain_head (tenant_id) values (new.tenant_id) on conflict do nothing;
  select * into h from app.event_chain_head where tenant_id = new.tenant_id for update;
  new.seq := h.last_seq + 1;
  new.prev_hash := h.last_hash;
  new.occurred_at := coalesce(new.occurred_at, now());
  new.hash := encode(extensions.digest(new.prev_hash || app.event_hash_input(new), 'sha256'), 'hex');
  update app.event_chain_head set last_seq = new.seq, last_hash = new.hash where tenant_id = new.tenant_id;
  return new;
end $$;

create trigger domain_event_chain before insert on app.domain_event
  for each row execute function app.domain_event_chain();

create function app.forbid_change() returns trigger
language plpgsql
set search_path = ''
as $$
begin
  raise exception '% is append-only', tg_table_name using errcode = '42501';
end $$;

create trigger domain_event_immutable before update or delete on app.domain_event
  for each row execute function app.forbid_change();
create trigger domain_event_no_truncate before truncate on app.domain_event
  for each statement execute function app.forbid_change();

create function app.domain_event_notify() returns trigger
language plpgsql
set search_path = ''
as $$
begin
  perform pg_notify('app_events', json_build_object('tenant_id', new.tenant_id, 'seq', new.seq)::text);
  return null;
end $$;
create trigger domain_event_notify after insert on app.domain_event
  for each row execute function app.domain_event_notify();

-- Append one event to a stream, at the next stream version. Used by command functions only.
create function app.append_event(
  p_tenant uuid, p_stream_type text, p_stream_id uuid, p_event_type text, p_payload jsonb,
  p_before jsonb default null, p_after jsonb default null
) returns app.domain_event
language plpgsql
set search_path = ''
as $$
declare
  v int;
  e app.domain_event;
begin
  select coalesce(max(stream_version), 0) + 1 into v
  from app.domain_event
  where tenant_id = p_tenant and stream_type = p_stream_type and stream_id = p_stream_id;

  insert into app.domain_event (tenant_id, seq, stream_type, stream_id, stream_version, event_type,
                                payload, actor_id, request_id, before_hash, after_hash, prev_hash, hash)
  values (p_tenant, 0, p_stream_type, p_stream_id, v, p_event_type, coalesce(p_payload, '{}'::jsonb),
          app.current_user_id(),
          nullif(current_setting('request.headers', true), '')::jsonb ->> 'x-request-id',
          case when p_before is null then null else encode(extensions.digest(p_before::text, 'sha256'), 'hex') end,
          case when p_after is null then null else encode(extensions.digest(p_after::text, 'sha256'), 'hex') end,
          '', '')
  returning * into e;
  return e;
end $$;

-- Recompute a tenant's chain; returns the first broken seq, or NULL if intact.
create function app.verify_event_chain(p_tenant uuid) returns bigint
language plpgsql stable
set search_path = ''
as $$
declare
  e app.domain_event;
  prev text := repeat('0', 64);
  expected bigint := 1;
begin
  for e in select * from app.domain_event where tenant_id = p_tenant order by seq loop
    if e.seq <> expected or e.prev_hash <> prev
       or e.hash <> encode(extensions.digest(prev || app.event_hash_input(e), 'sha256'), 'hex') then
      return e.seq;
    end if;
    prev := e.hash;
    expected := expected + 1;
  end loop;
  return null;
end $$;

create table app.event_consumer (
  name text not null,
  tenant_id uuid not null references app.tenant,
  last_seq bigint not null default 0,
  updated_at timestamptz not null default now(),
  primary key (name, tenant_id)
);

create table app.event_dead_letter (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references app.tenant,
  consumer text not null,
  seq bigint not null,
  error text not null,
  attempts int not null,
  failed_at timestamptz not null default now()
);

create table app.idempotency_key (
  tenant_id uuid not null references app.tenant,
  user_id uuid not null,
  key text not null check (length(key) between 8 and 200),
  command text not null,
  request_hash text not null,
  response jsonb not null,
  created_at timestamptz not null default now(),
  primary key (tenant_id, user_id, key)
);

create table app.rate_limit_bucket (
  tenant_id uuid not null references app.tenant,
  user_id uuid not null,
  bucket text not null,
  tokens numeric not null,
  refilled_at timestamptz not null default now(),
  primary key (tenant_id, user_id, bucket)
);

create table app.integrity_alert (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references app.tenant,
  kind text not null,
  details jsonb not null default '{}'::jsonb,
  raised_at timestamptz not null default now(),
  acknowledged_by uuid,
  acknowledged_at timestamptz
);

alter table app.domain_event enable row level security;      alter table app.domain_event force row level security;
alter table app.event_chain_head enable row level security;  alter table app.event_chain_head force row level security;
alter table app.event_consumer enable row level security;    alter table app.event_consumer force row level security;
alter table app.event_dead_letter enable row level security; alter table app.event_dead_letter force row level security;
alter table app.idempotency_key enable row level security;   alter table app.idempotency_key force row level security;
alter table app.rate_limit_bucket enable row level security; alter table app.rate_limit_bucket force row level security;
alter table app.integrity_alert enable row level security;   alter table app.integrity_alert force row level security;

-- Audit readers see all events; everyone else sees events on expenses they can see (policy in a later migration).
create policy domain_event_audit_read on app.domain_event for select to authenticated
  using (tenant_id = app.current_tenant_id() and app.has_permission('audit.read'));
create policy integrity_alert_read on app.integrity_alert for select to authenticated
  using (tenant_id = app.current_tenant_id() and app.has_permission('audit.read'));
-- event_chain_head, event_consumer, event_dead_letter, idempotency_key, rate_limit_bucket: no client policy (deny).

grant select on app.domain_event, app.integrity_alert to authenticated;
