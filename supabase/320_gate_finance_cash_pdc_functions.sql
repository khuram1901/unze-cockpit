-- 320: permission check in front of the 6 finance cash/PDC/budget functions.
-- Rule (assert_company_finance_view): server always; PA/Executive never; otherwise the person's
-- per-company finance switch if set (IFPL, UTPL, Baranh, Haute Dolci, K&K Jhang, Unze London),
-- else normal finance access for that company (can_see_company_finance).
-- Tested 1/1/2027 against all 185 active staff: 7 allowed (finance people), PA and others refused.
-- Uses public._wrap_with_gate from 319. Undo: docs/backups/320_undo.sql
create or replace function public.assert_company_finance_view(p_company_id uuid)
returns void language plpgsql stable security definer set search_path = public as $$
declare code text; tog boolean; mid uuid; ok boolean;
begin
  if coalesce(auth.jwt() ->> 'role','') = 'service_role' then return; end if;
  if exists (select 1 from members where lower(email)=lower(coalesce(auth.email(),'')) and (role='Executive' or lower(email)='pa.ceo@unze.co.uk')) then
    raise exception 'Not authorised to view finance' using errcode='42501';
  end if;
  select short_code into code from companies where id = p_company_id;
  select id into mid from members where lower(email)=lower(coalesce(auth.email(),'')) limit 1;
  tog := null;
  if mid is not null then
    execute format('select %I from member_permissions where member_id = $1',
      case code when 'IFPL' then 'can_view_imperial_finance' when 'UTPL' then 'can_view_unze_trading_finance'
                when 'BRNH' then 'can_view_baranh_finance' when 'HD' then 'can_view_haute_dolci_finance'
                when 'KKJ' then 'can_view_kk_jhang_finance' when 'UZL' then 'can_view_unze_london_finance' else 'can_view_finance' end)
    into tog using mid;
  end if;
  ok := coalesce(tog, false) or can_see_company_finance(p_company_id);
  if tog is false then ok := false; end if;
  if not ok then raise exception 'Not authorised to view finance' using errcode='42501'; end if;
end $$;
revoke all on function public.assert_company_finance_view(uuid) from public, anon;
grant execute on function public.assert_company_finance_view(uuid) to authenticated, service_role;
select public._wrap_with_gate('get_pdc_month_total','public.assert_company_finance_view(p_company_id)');
select public._wrap_with_gate('get_pdc_outlook','public.assert_company_finance_view(p_company_id)');
select public._wrap_with_gate('get_pdc_outlook_v2','public.assert_company_finance_view(p_company_id)');
select public._wrap_with_gate('get_company_cash_yearly_comparison','public.assert_company_finance_view(p_company_id)');
select public._wrap_with_gate('get_department_budget_summary','public.assert_company_finance_view(p_company_id)');
select public._wrap_with_gate('daily_cash_continuity','public.assert_company_finance_view(p_company_id)');
