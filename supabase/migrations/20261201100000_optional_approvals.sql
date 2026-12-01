-- Approvals are optional (ADR 0017). Off by default, so saving an expense works exactly as before; the
-- ExpenseSaved event now also says it was self-approved. Turn on with
-- api.update_tenant_settings('{"enforce_approvals": true}') (needs settings.manage; the change is logged).
alter table app.tenant add column enforce_approvals boolean not null default false;

create or replace function api.update_tenant_settings(p jsonb) returns jsonb
language plpgsql security definer
set search_path = ''
as $$
declare t uuid := app.my_tenant(); old app.tenant; n app.tenant;
begin
  perform app.only_keys(p, array['name', 'legal_name', 'default_locale', 'time_zone', 'fiscal_year_start_month',
                                 'tax_rounding', 'forbid_self_approval', 'enforce_approvals']);
  perform app.require_permission('settings.manage');
  select * into old from app.tenant where id = t for update;
  update app.tenant set
    name = coalesce(nullif(btrim(p ->> 'name'), ''), name),
    legal_name = coalesce(nullif(btrim(p ->> 'legal_name'), ''), legal_name),
    default_locale = coalesce((p ->> 'default_locale')::app.locale, default_locale),
    time_zone = coalesce(p ->> 'time_zone', time_zone),
    fiscal_year_start_month = coalesce((p ->> 'fiscal_year_start_month')::smallint, fiscal_year_start_month),
    tax_rounding = coalesce((p ->> 'tax_rounding')::app.rounding_mode, tax_rounding),
    forbid_self_approval = coalesce((p ->> 'forbid_self_approval')::boolean, forbid_self_approval),
    enforce_approvals = coalesce((p ->> 'enforce_approvals')::boolean, enforce_approvals)
  where id = t returning * into n;
  perform app.append_event(t, 'tenant', t, 'TenantSettingChanged', jsonb_build_object('before', to_jsonb(old), 'after', to_jsonb(n)),
                           to_jsonb(old), to_jsonb(n));
  return to_jsonb(n);
end $$;

create or replace function app.finalise_expense(p_tenant uuid, p_expense uuid, p_paid boolean, p_paid_on date, p_memo text) returns void
language plpgsql
set search_path = ''
as $$
declare e app.expense; ev app.domain_event; tn app.tenant;
begin
  select * into e from app.expense where id = p_expense;
  if e.total_minor <= 0 then perform app.fail('the amount must be greater than zero', '23514'); end if;
  -- Saving also approves. With approvals enforced, that needs the right to approve (and to approve your own).
  select * into tn from app.tenant where id = p_tenant;
  if tn.enforce_approvals then
    perform app.require_permission('expense.approve', e.branch_id);
    if tn.forbid_self_approval then
      perform app.fail('approvals are on and you cannot approve your own expense', '42501');
    end if;
  end if;
  update app.expense set status = 'submitted', submitted_at = now(), submitted_by = app.current_user_id() where id = p_expense;
  update app.expense set status = 'approved', approved_at = now(), approved_by = app.current_user_id(), self_approved = true
   where id = p_expense returning * into e;
  ev := app.append_event(p_tenant, 'expense', p_expense, 'ExpenseSaved',
    jsonb_build_object('number', e.number, 'total_minor', e.total_minor::text, 'self_approved', true));
  perform app.post_expense_approval(e, ev.seq, p_memo || ' ' || e.number);
  if p_paid then perform app.pay_expense_full(p_tenant, p_expense, p_paid_on); end if;
end $$;
