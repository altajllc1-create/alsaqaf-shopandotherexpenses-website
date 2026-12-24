-- Online driver applications for FAST HAWKS LLC (English / Arabic), managed in Drivers & Fleet -> Driver Applications.
-- Additive only: nothing here touches fleet.driver until an administrator approves an application and presses
-- "Add to driver list".
--
-- The public form never talks to these tables. It calls the `apply` Edge Function, which uses the service role.
-- Signed-in owners and managers read through RLS and change things only through the functions below.
-- Photos sit in a private bucket with NO storage policies: the only way to one is the `application-file`
-- Edge Function, which checks the caller's role and records who opened it.

insert into app.permission (key, description) values
  ('applications.manage', 'View and manage online driver applications');
insert into app.role_permission (role_id, permission_key)
select id, 'applications.manage' from app.role where tenant_id is null and key in ('owner', 'manager')
on conflict do nothing;

grant usage on schema fleet to service_role;

create function fleet.actor_name() returns text
language sql stable security definer set search_path = ''
as $$
  select coalesce((select nullif(btrim(p.display_name), '') from app.user_profile p where p.user_id = auth.uid()),
                  (select u.email from auth.users u where u.id = auth.uid()))
$$;
revoke all on function fleet.actor_name() from public, anon, authenticated;

-- The public form has no signed-in company, so its applications go to ALSAQQAF, which runs FAST HAWKS hiring.
create function fleet.application_tenant() returns uuid
language sql stable security definer set search_path = ''
as $$ select id from app.tenant where name ilike 'ALSAQQAF LOGISTICS%' order by created_at limit 1 $$;
revoke all on function fleet.application_tenant() from public, anon, authenticated;

-- ---------------------------------------------------------------- tables
create type fleet.application_status as enum ('new', 'under_review', 'approved', 'rejected');
create type fleet.application_doc as enum ('cdl_front', 'cdl_back', 'medical_front', 'medical_back', 'ssn_card');

-- One per opened form. Holds photos until the form is submitted; unfinished ones are removed after two days.
create table fleet.application_session (
  id uuid primary key default gen_random_uuid(),
  token_hash text not null,
  ip_hash text not null,
  uploads int not null default 0,
  created_at timestamptz not null default now()
);
create index application_session_created_idx on fleet.application_session (created_at);

create table fleet.application_document (
  id uuid primary key default gen_random_uuid(),
  session_id uuid not null references fleet.application_session on delete cascade,
  kind fleet.application_doc not null,
  path text not null,
  mime text not null check (mime in ('image/jpeg', 'image/png', 'image/webp')),
  size int not null,
  sha256 text not null,
  uploaded_at timestamptz not null default now(),
  unique (session_id, kind)
);

create table fleet.application (
  id uuid primary key references fleet.application_session,
  tenant_id uuid not null references app.tenant,
  reference text not null unique,
  status fleet.application_status not null default 'new',
  full_name text not null check (length(btrim(full_name)) between 3 and 120),
  phone text not null,
  email text not null,
  address text not null check (length(address) <= 300),
  cdl_number text not null check (length(cdl_number) <= 30),
  cdl_state text not null check (cdl_state ~ '^[A-Z]{2}$'),
  cdl_expiration date not null,
  date_of_birth date not null,
  experience text check (length(experience) <= 2000),
  no_medical_card boolean not null default false,
  language text not null check (language in ('en', 'ar')),
  signature_png text not null,
  signer_ip text,
  signer_agent text,
  driver_id uuid references fleet.driver on delete set null,
  submitted_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index application_submitted_idx on fleet.application (submitted_at desc);
-- No second open application for the same CDL.
create unique index application_open_cdl_uq on fleet.application (tenant_id, cdl_state, (regexp_replace(upper(cdl_number), '[^A-Z0-9]', '', 'g')))
  where status in ('new', 'under_review');
create trigger application_touch before update on fleet.application for each row execute function fleet.touch();

-- Exactly what was on screen when the driver signed, word for word.
create table fleet.application_signature (
  application_id uuid not null references fleet.application on delete cascade,
  doc text not null,
  position int not null,
  version text not null,
  title text not null,
  body text not null,
  title_ar text,
  body_ar text,
  signed_name text not null,
  signed_at timestamptz not null,
  primary key (application_id, doc)
);

create table fleet.application_note (
  id uuid primary key default gen_random_uuid(),
  application_id uuid not null references fleet.application on delete cascade,
  body text not null check (length(btrim(body)) between 1 and 5000),
  author_name text,
  created_by uuid,
  created_at timestamptz not null default now()
);
create index application_note_idx on fleet.application_note (application_id, created_at desc);

create table fleet.application_event (
  id bigint generated always as identity primary key,
  application_id uuid not null references fleet.application on delete cascade,
  action text not null,      -- submitted | status | document_viewed | document_downloaded | driver_added
  detail text,
  actor_id uuid,
  actor_name text,
  at timestamptz not null default now()
);
create index application_event_idx on fleet.application_event (application_id, at desc);

-- ---------------------------------------------------------------- public form (called by the Edge Function only)
create function fleet.application_start(p_token_hash text, p_ip_hash text) returns uuid
language plpgsql security definer set search_path = ''
as $$
declare v uuid;
begin
  if (select count(*) from fleet.application_session where ip_hash = p_ip_hash and created_at > now() - interval '1 hour') >= 15
     or (select count(*) from fleet.application_session where created_at > now() - interval '1 day') >= 1000 then
    raise exception 'rate_limited';
  end if;
  insert into fleet.application_session (token_hash, ip_hash) values (p_token_hash, p_ip_hash) returning id into v;
  return v;
end $$;

-- Counts the upload and says whether this form may still receive photos.
create function fleet.application_claim_upload(p_session uuid, p_token_hash text) returns boolean
language sql security definer set search_path = ''
as $$
  with u as (
    update fleet.application_session s set uploads = uploads + 1
     where s.id = p_session and s.token_hash = p_token_hash and s.uploads < 40 and s.created_at > now() - interval '1 day'
       and not exists (select 1 from fleet.application a where a.id = s.id)
    returning 1)
  select exists (select 1 from u)
$$;

create function fleet.application_submit(p_session uuid, p_token_hash text, p jsonb, p_signatures jsonb, p_ip text, p_agent text)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  ref text;
  alphabet constant text := '23456789ABCDEFGHJKMNPQRSTVWXYZ';
  kinds fleet.application_doc[];
  constraint_name text;
begin
  -- Lock the form, so a double tap waits here and then gets the same reference number back.
  perform 1 from fleet.application_session
    where id = p_session and token_hash = p_token_hash and created_at > now() - interval '1 day' for update;
  if not found then raise exception 'session_expired'; end if;
  select reference into ref from fleet.application where id = p_session;
  if ref is not null then return jsonb_build_object('reference', ref, 'repeat', true); end if;

  select coalesce(array_agg(kind), '{}') into kinds from fleet.application_document where session_id = p_session;
  if not kinds @> array['cdl_front', 'cdl_back', 'ssn_card']::fleet.application_doc[]
     or not (coalesce((p ->> 'no_medical_card')::boolean, false) or 'medical_front' = any (kinds)) then
    raise exception 'documents_missing';
  end if;

  loop
    select 'FH-' || to_char(now() at time zone 'America/New_York', 'YYMMDD') || '-' ||
           string_agg(substr(alphabet, 1 + get_byte(extensions.gen_random_bytes(1), 0) % length(alphabet), 1), '')
      into ref from generate_series(1, 5);
    exit when not exists (select 1 from fleet.application where reference = ref);
  end loop;

  begin
    insert into fleet.application (id, tenant_id, reference, full_name, phone, email, address, cdl_number, cdl_state, cdl_expiration,
                                    date_of_birth, experience, no_medical_card, language, signature_png, signer_ip, signer_agent)
    values (p_session, fleet.application_tenant(), ref, p ->> 'full_name', p ->> 'phone', p ->> 'email', p ->> 'address', p ->> 'cdl_number', p ->> 'cdl_state',
            (p ->> 'cdl_expiration')::date, (p ->> 'date_of_birth')::date, nullif(p ->> 'experience', ''),
            coalesce((p ->> 'no_medical_card')::boolean, false), p ->> 'language', p ->> 'signature_png', p_ip, p_agent);
  exception when unique_violation then
    get stacked diagnostics constraint_name = constraint_name;
    if constraint_name = 'application_open_cdl_uq' then raise exception 'already_applied'; end if;
    raise;
  end;

  insert into fleet.application_signature (application_id, doc, position, version, title, body, title_ar, body_ar, signed_name, signed_at)
  select p_session, s.doc, s.position, s.version, s.title, s.body, s.title_ar, s.body_ar, p ->> 'full_name', s.signed_at
    from jsonb_to_recordset(p_signatures) as s(doc text, position int, version text, title text, body text, title_ar text, body_ar text, signed_at timestamptz);
  insert into fleet.application_event (application_id, action, actor_name) values (p_session, 'submitted', p ->> 'full_name');
  return jsonb_build_object('reference', ref, 'repeat', false);
end $$;

-- ---------------------------------------------------------------- administrators
create function fleet.application_set_status(p_id uuid, p_status fleet.application_status) returns void
language plpgsql security definer set search_path = ''
as $$
declare old fleet.application_status;
begin
  if not app.has_permission('applications.manage') then raise exception 'permission denied' using errcode = '42501'; end if;
  select status into old from fleet.application where id = p_id and tenant_id = app.current_tenant_id() for update;
  if not found then raise exception 'That application was not found.'; end if;
  if old = p_status then return; end if;
  begin
    update fleet.application set status = p_status where id = p_id;
  exception when unique_violation then
    raise exception 'This applicant already has another open application with the same CDL number.';
  end;
  insert into fleet.application_event (application_id, action, detail, actor_id, actor_name)
  values (p_id, 'status', old || ' > ' || p_status, auth.uid(), fleet.actor_name());
end $$;

create function fleet.application_add_driver(p_id uuid) returns uuid
language plpgsql security definer set search_path = ''
as $$
declare a fleet.application; v uuid; other text;
begin
  if not app.has_permission('applications.manage') or not app.has_permission('fleet.manage') then
    raise exception 'permission denied' using errcode = '42501';
  end if;
  select * into a from fleet.application where id = p_id and tenant_id = app.current_tenant_id() for update;
  if not found then raise exception 'That application was not found.'; end if;
  if a.status <> 'approved' then raise exception 'Approve the application first.'; end if;
  if a.driver_id is not null then raise exception 'This applicant is already on the driver list.'; end if;
  select name into other from fleet.driver
    where tenant_id = a.tenant_id and cdl_state = a.cdl_state
      and regexp_replace(upper(cdl_number), '[^A-Z0-9]', '', 'g') = regexp_replace(upper(a.cdl_number), '[^A-Z0-9]', '', 'g') limit 1;
  if other is not null then raise exception 'A driver with this CDL number is already on the driver list: %.', other; end if;
  insert into fleet.driver (name, phone, cdl_number, cdl_state, cdl_expiration, date_of_birth, application)
  values (a.full_name, a.phone, a.cdl_number, a.cdl_state, a.cdl_expiration, a.date_of_birth, 'complete') returning id into v;
  update fleet.application set driver_id = v where id = p_id;
  insert into fleet.application_event (application_id, action, actor_id, actor_name) values (p_id, 'driver_added', auth.uid(), fleet.actor_name());
  return v;
end $$;

-- Checks the caller may open this photo, records it, and tells the Edge Function where it is.
create function fleet.application_open_document(p_document uuid, p_download boolean) returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare d record;
begin
  if not app.has_permission('applications.manage') then raise exception 'permission denied' using errcode = '42501'; end if;
  select x.*, a.reference into d from fleet.application_document x join fleet.application a on a.id = x.session_id where x.id = p_document and a.tenant_id = app.current_tenant_id();
  if not found then raise exception 'That document was not found.'; end if;
  if d.kind = 'ssn_card' and not app.has_permission('driver.ssn') then raise exception 'permission denied' using errcode = '42501'; end if;
  insert into fleet.application_event (application_id, action, detail, actor_id, actor_name)
  values (d.session_id, case when p_download then 'document_downloaded' else 'document_viewed' end, d.kind::text, auth.uid(), fleet.actor_name());
  return jsonb_build_object('path', d.path, 'mime', d.mime);
end $$;

create function fleet.application_note_stamp() returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  new.created_at := now(); new.created_by := auth.uid(); new.author_name := fleet.actor_name();
  return new;
end $$;
create trigger application_note_stamp before insert on fleet.application_note for each row execute function fleet.application_note_stamp();

-- ---------------------------------------------------------------- access
-- Nobody signed in can edit or delete an application, its signatures or its history: records are kept.
do $$
declare t text;
begin
  foreach t in array array['application_session', 'application_document', 'application', 'application_signature', 'application_note', 'application_event'] loop
    execute format('alter table fleet.%I enable row level security', t);
    execute format('revoke all on fleet.%I from anon, authenticated', t);
    execute format('grant select, insert, update, delete on fleet.%I to service_role', t);
  end loop;
  foreach t in array array['application_signature', 'application_note', 'application_event'] loop
    execute format('create policy %1$s_read on fleet.%1$I for select to authenticated using (app.has_permission(''applications.manage'') and exists (select 1 from fleet.application a where a.id = application_id))', t);
    execute format('grant select on fleet.%I to authenticated', t);
  end loop;
end $$;
create policy application_read on fleet.application for select to authenticated
  using (tenant_id = app.current_tenant_id() and app.has_permission('applications.manage'));
grant select on fleet.application to authenticated;
create policy application_document_read on fleet.application_document for select to authenticated
  using (app.has_permission('applications.manage') and exists (select 1 from fleet.application a where a.id = session_id));
grant select (id, session_id, kind, mime, size, uploaded_at) on fleet.application_document to authenticated;
create policy application_note_insert on fleet.application_note for insert to authenticated
  with check (app.has_permission('applications.manage') and exists (select 1 from fleet.application a where a.id = application_id));
grant insert (application_id, body) on fleet.application_note to authenticated;

revoke all on function fleet.application_start(text, text), fleet.application_claim_upload(uuid, text),
  fleet.application_submit(uuid, text, jsonb, jsonb, text, text), fleet.application_note_stamp() from public, anon, authenticated;
grant execute on function fleet.application_start(text, text), fleet.application_claim_upload(uuid, text),
  fleet.application_submit(uuid, text, jsonb, jsonb, text, text) to service_role;
revoke all on function fleet.application_set_status(uuid, fleet.application_status), fleet.application_add_driver(uuid),
  fleet.application_open_document(uuid, boolean) from public, anon;
grant execute on function fleet.application_set_status(uuid, fleet.application_status), fleet.application_add_driver(uuid),
  fleet.application_open_document(uuid, boolean) to authenticated;

-- ---------------------------------------------------------------- private photo storage (no policies on purpose)
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('applications', 'applications', false, 8388608, array['image/jpeg', 'image/png', 'image/webp'])
on conflict (id) do update set public = false;

-- Owners and managers can correct an application and add or replace its photos.
-- Nothing the driver sent is lost: old answers go into the history, old photos into application_document_old.
-- What the driver signed (application_signature, signature_png) still cannot be changed by anyone.

create table fleet.application_document_old (
  id uuid primary key,
  session_id uuid not null references fleet.application_session on delete cascade,
  kind fleet.application_doc not null,
  path text not null,
  mime text not null,
  size int not null,
  sha256 text not null,
  uploaded_at timestamptz not null,
  replaced_at timestamptz not null default now(),
  replaced_by text
);
create index application_document_old_idx on fleet.application_document_old (session_id, replaced_at desc);
alter table fleet.application_document_old enable row level security;
revoke all on fleet.application_document_old from anon, authenticated;
grant select, insert, update, delete on fleet.application_document_old to service_role;
create policy application_document_old_read on fleet.application_document_old for select to authenticated
  using (app.has_permission('applications.manage') and exists (select 1 from fleet.application a where a.id = session_id));
grant select (id, session_id, kind, mime, size, uploaded_at, replaced_at, replaced_by) on fleet.application_document_old to authenticated;

create function fleet.application_update(p_id uuid, p jsonb) returns void
language plpgsql security definer set search_path = ''
as $$
declare
  a fleet.application; b fleet.application;
  o jsonb; n jsonb; changes jsonb := '[]'; k text;
  allowed constant text[] := array['full_name', 'phone', 'email', 'address', 'cdl_number', 'cdl_state', 'cdl_expiration', 'date_of_birth', 'experience', 'no_medical_card'];
begin
  if not app.has_permission('applications.manage') then raise exception 'permission denied' using errcode = '42501'; end if;
  select * into a from fleet.application where id = p_id and tenant_id = app.current_tenant_id() for update;
  if not found then raise exception 'That application was not found.'; end if;
  for k in select jsonb_object_keys(p) loop
    if not k = any (allowed) then raise exception 'permission denied' using errcode = '42501'; end if;
  end loop;
  b := jsonb_populate_record(a, p);
  if length(regexp_replace(coalesce(b.phone, ''), '\D', '', 'g')) <> 10 or coalesce(b.email, '') !~ '^[^\s@]+@[^\s@]+\.[^\s@]+$'
     or length(btrim(coalesce(b.address, ''))) < 8 or length(btrim(coalesce(b.cdl_number, ''))) < 4 then
    raise exception 'Some of the information is missing or not valid.';
  end if;
  begin
    update fleet.application set full_name = btrim(b.full_name), phone = b.phone, email = b.email, address = btrim(b.address),
      cdl_number = btrim(b.cdl_number), cdl_state = b.cdl_state, cdl_expiration = b.cdl_expiration, date_of_birth = b.date_of_birth,
      experience = nullif(btrim(b.experience), ''), no_medical_card = coalesce(b.no_medical_card, false)
    where id = p_id returning * into b;
  exception when unique_violation then
    raise exception 'This applicant already has another open application with the same CDL number.';
  end;
  o := to_jsonb(a); n := to_jsonb(b);
  foreach k in array allowed loop
    if o -> k is distinct from n -> k then changes := changes || jsonb_build_array(jsonb_build_array(k, o -> k, n -> k)); end if;
  end loop;
  if changes <> '[]' then
    insert into fleet.application_event (application_id, action, detail, actor_id, actor_name)
    values (p_id, 'edited', changes::text, auth.uid(), fleet.actor_name());
  end if;
end $$;

-- Step 1 of a photo change, called as the signed-in person: may they, and who are they?
create function fleet.application_may_replace(p_id uuid, p_kind fleet.application_doc) returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
begin
  if not app.has_permission('applications.manage') or (p_kind = 'ssn_card' and not app.has_permission('driver.ssn'))
     or not exists (select 1 from fleet.application where id = p_id and tenant_id = app.current_tenant_id()) then
    raise exception 'permission denied' using errcode = '42501';
  end if;
  return jsonb_build_object('id', auth.uid(), 'name', fleet.actor_name());
end $$;

-- Step 2, called only by the Edge Function after the photo is stored. (Never open to people directly: a chosen
-- file path could otherwise be used to reach a Social Security card.)
create function fleet.application_save_document(p_id uuid, p_kind fleet.application_doc, p_path text, p_mime text, p_size int, p_sha256 text, p_actor uuid, p_actor_name text)
returns void
language plpgsql security definer set search_path = ''
as $$
declare had boolean;
begin
  perform 1 from fleet.application where id = p_id for update;
  if not found then raise exception 'That application was not found.'; end if;
  with gone as (delete from fleet.application_document where session_id = p_id and kind = p_kind returning *)
  insert into fleet.application_document_old (id, session_id, kind, path, mime, size, sha256, uploaded_at, replaced_by)
    select id, session_id, kind, path, mime, size, sha256, uploaded_at, p_actor_name from gone;
  had := found;
  insert into fleet.application_document (session_id, kind, path, mime, size, sha256) values (p_id, p_kind, p_path, p_mime, p_size, p_sha256);
  if p_kind = 'medical_front' then update fleet.application set no_medical_card = false where id = p_id and no_medical_card; end if;
  insert into fleet.application_event (application_id, action, detail, actor_id, actor_name)
  values (p_id, case when had then 'document_replaced' else 'document_added' end, p_kind::text, p_actor, p_actor_name);
end $$;

-- Earlier photos open under the same rules, and are recorded the same way.
create or replace function fleet.application_open_document(p_document uuid, p_download boolean) returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare d record;
begin
  if not app.has_permission('applications.manage') then raise exception 'permission denied' using errcode = '42501'; end if;
  select x.* into d from (
    select id, session_id, kind, path, mime from fleet.application_document
    union all select id, session_id, kind, path, mime from fleet.application_document_old) x
   where x.id = p_document and exists (select 1 from fleet.application a where a.id = x.session_id and a.tenant_id = app.current_tenant_id());
  if not found then raise exception 'That document was not found.'; end if;
  if d.kind = 'ssn_card' and not app.has_permission('driver.ssn') then raise exception 'permission denied' using errcode = '42501'; end if;
  insert into fleet.application_event (application_id, action, detail, actor_id, actor_name)
  values (d.session_id, case when p_download then 'document_downloaded' else 'document_viewed' end, d.kind::text, auth.uid(), fleet.actor_name());
  return jsonb_build_object('path', d.path, 'mime', d.mime);
end $$;

revoke all on function fleet.application_update(uuid, jsonb), fleet.application_may_replace(uuid, fleet.application_doc) from public, anon;
grant execute on function fleet.application_update(uuid, jsonb), fleet.application_may_replace(uuid, fleet.application_doc) to authenticated;
revoke all on function fleet.application_save_document(uuid, fleet.application_doc, text, text, int, text, uuid, text) from public, anon, authenticated;
grant execute on function fleet.application_save_document(uuid, fleet.application_doc, text, text, int, text, uuid, text) to service_role;
