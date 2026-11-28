-- One-time: set the payroll companies and drivers exactly as in the weekly payments sheet.
-- Replaces the placeholder company "ALSAQQAF LOGISTICS LLC" (deleted if it holds no numbers,
-- otherwise archived so nothing entered is lost).
begin;
create temp table setup_result (step text, detail text) on commit preserve rows;

do $$
declare t uuid; old uuid; n int;
begin
  select tenant_id, id into t, old from pay.company where name = 'ALSAQQAF LOGISTICS LLC' order by created_at limit 1;
  if t is null then select id into t from app.tenant order by created_at limit 1; end if;

  if old is not null then
    delete from pay.line l where l.company_id = old and pay.line_is_empty(l);
    if exists (select 1 from pay.line where company_id = old) then
      update pay.driver set active = false where company_id = old;
      update pay.company set active = false where id = old;
      insert into setup_result values ('placeholder company', 'archived (it had numbers entered)');
    else
      delete from pay.company_receipt where company_id = old;
      delete from pay.driver where company_id = old;
      get diagnostics n = row_count;
      delete from pay.company where id = old;
      insert into setup_result values ('placeholder company', 'deleted with its ' || n || ' empty driver rows');
    end if;
  end if;

  insert into pay.company (tenant_id, name, sort, kind)
  values (t, 'MOVADO TRUCKING LLC', 10, 'trucking'), (t, 'ADANI', 20, 'trucking'), (t, 'PANDA LOGISTICS LLC', 30, 'trucking'),
         (t, 'FAST HAWKS LLC', 40, 'trucking'), (t, 'LTS LOGISTICS', 50, 'trucking'), (t, 'ICON FREIGHT LLC', 60, 'trucking'),
         (t, 'OFFICE STAFF', 1000, 'staff')
  on conflict (tenant_id, lower(btrim(name))) do update set sort = excluded.sort, kind = excluded.kind, active = true;

  insert into pay.driver (tenant_id, company_id, truck_number, name, sort)
  select t, c.id, v.truck, v.name, v.sort
    from (values
      ('MOVADO TRUCKING LLC', '2030', 'Hicham Arrad', 10),
      ('ADANI', '020', 'Mana Muhisen', 10),
      ('ADANI', '160', 'Sadeq Al-Soufi', 20),
      ('ADANI', '750', 'Ibrahim Al-Huj', 30),
      ('ADANI', '220', 'Ayman', 40),
      ('ADANI', '150', 'Waleed Yahya', 50),
      ('PANDA LOGISTICS LLC', '880', 'Ghazi Al Mashal', 10),
      ('FAST HAWKS LLC', '2000', 'Mohamed Gaber', 10),
      ('FAST HAWKS LLC', '2040', 'Ali Abdulkarim', 20),
      ('FAST HAWKS LLC', '1019', 'Ammar Humara', 30),
      ('FAST HAWKS LLC', '007', 'Hamza Yahya', 40),
      ('FAST HAWKS LLC', '250', 'Macdad', 50),
      ('FAST HAWKS LLC', '900', 'Akram Alazrak', 60),
      ('FAST HAWKS LLC', '300', 'Husamaldeen Aoudat', 70),
      ('LTS LOGISTICS', '2020', 'Ahmad Alhajji', 10),
      ('LTS LOGISTICS', '900', 'Akram Alazrak', 20),
      ('LTS LOGISTICS', '280', 'Anass Kazdouri', 30),
      ('LTS LOGISTICS', '2000', 'Mohamed Gaber', 40),
      ('LTS LOGISTICS', '700', 'Husamaldeen Aoudat', 50),
      ('ICON FREIGHT LLC', '200', 'Matook Alshaml', 10),
      ('OFFICE STAFF', null, 'Hayal Masd', 10),
      ('OFFICE STAFF', null, 'Egypt 3', 20),
      ('OFFICE STAFF', null, 'Zaman', 30),
      ('OFFICE STAFF', null, 'Mohamed', 40),
      ('OFFICE STAFF', null, 'Hail Alotoc', 50),
      ('OFFICE STAFF', null, 'Younth Mahamed', 60)
    ) v(company, truck, name, sort)
    join pay.company c on c.tenant_id = t and c.name = v.company
   where not exists (select 1 from pay.driver d where d.company_id = c.id and d.name = v.name
                       and d.truck_number is not distinct from v.truck);
  get diagnostics n = row_count;
  insert into setup_result values ('drivers added', n::text);

  -- Match the sheet's columns: the per-driver rate column is hidden (the 12% header stays configurable).
  update pay.settings set hidden_columns = array['pct'] where tenant_id = t;
end $$;
commit;

select step, detail from setup_result
union all
select 'sheet', string_agg(format('%s: %s', c.name, coalesce(x.list, '—')), ' | ' order by c.sort)
  from pay.company c
  left join lateral (select string_agg(coalesce(d.truck_number, '·') || ' ' || d.name, ', ' order by d.sort) list
                       from pay.driver d where d.company_id = c.id and d.active) x on true
 where c.active
union all
select 'weeks', string_agg(format('%s → %s lines', w.week_start, (select count(*) from pay.line l where l.week_id = w.id)), ', ')
  from pay.week w;
