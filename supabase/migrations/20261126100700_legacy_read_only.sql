-- The legacy public.expenses table was imported into app.expense (20261126100500). Keep it as a
-- read-only backup so nothing writes to the old model after the cutover.
do $$
begin
  if to_regclass('public.expenses') is not null then
    revoke insert, update, delete, truncate on public.expenses from anon, authenticated;
  end if;
end $$;
