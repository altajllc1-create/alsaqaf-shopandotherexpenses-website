-- Lets a person with payroll.import attach the original file to a batch from the Import Review page
-- (ADR 0021: the original is kept for reference). Files can be added, never replaced or deleted.

create policy import_sources_insert on storage.objects for insert to authenticated
  with check (bucket_id = 'import-sources'
              and (storage.foldername(name))[1] = (select app.current_tenant_id())::text
              and (select app.has_permission('payroll.import')));

create function pay.import_set_source(p_batch uuid, p_path text) returns void
language plpgsql security definer
set search_path = ''
as $$
declare b pay.import_batch;
begin
  perform pay.need('payroll.import');
  select * into b from pay.import_batch where id = p_batch and tenant_id = app.current_tenant_id();
  if b.id is null then raise exception 'Import not found' using errcode = 'P0002'; end if;
  if b.source_path is not null then raise exception 'This import already has its original file.' using errcode = '23505'; end if;
  if split_part(p_path, '/', 1) <> b.tenant_id::text or split_part(p_path, '/', 2) <> b.id::text then
    raise exception 'The file must be stored under this import''s folder.' using errcode = '22023';
  end if;
  if not exists (select 1 from storage.objects where bucket_id = 'import-sources' and name = p_path) then
    raise exception 'Upload the file first.' using errcode = '22023';
  end if;
  -- the batch guard allows changes while in review; after finalize it is frozen, so this runs as the owner
  update pay.import_batch set source_path = p_path where id = b.id;
  perform pay.audit(b.tenant_id, 'payroll_import', b.id, 'PayrollImportSourceAttached', b.source_name,
    jsonb_build_object('source_path', jsonb_build_array(null, p_path)));
end $$;

revoke all on function pay.import_set_source(uuid, text) from public, anon;
grant execute on function pay.import_set_source(uuid, text) to authenticated;
