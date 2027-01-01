-- 321: permission checks in front of 4 receivables and 6 investments functions.
-- Receivables rule (mirrors canViewReceivables): server; PA/Executive never; explicit switch wins;
--   else Admin/CEO; else Manager/Director in Finance & Tax or Unze Trading Operations.
-- Investments rule (mirrors canViewInvestments): server; explicit switch wins; else CEO role, the Admin Gmail, PA.
-- get_upcoming_dividends additionally lets the PA through (PA dashboard has always shown confirmed dividends).
-- Tested 1/1/2027: receivables = nadeem.khan, asif.shakoor, k.saleem, sania.saleem; investments = k.saleem (PA via dividends only).
-- Uses public._wrap_with_gate from 319. Undo: docs/backups/321_undo.sql
create or replace function public.assert_receivables_view()
returns void language plpgsql stable security definer set search_path = public as $$
declare m record; ov boolean; ok boolean;
begin
  if coalesce(auth.jwt() ->> 'role','') = 'service_role' then return; end if;
  select mm.id, mm.role, mm.department, mm.email into m from members mm where lower(mm.email)=lower(coalesce(auth.email(),'')) limit 1;
  if lower(coalesce(auth.email(),'')) = 'pa.ceo@unze.co.uk' or m.role = 'Executive' then raise exception 'Not authorised to view receivables' using errcode='42501'; end if;
  select p.can_view_receivables into ov from member_permissions p where p.member_id = m.id;
  if ov is not null then ok := ov;
  elsif lower(coalesce(auth.email(),'')) = 'khuram1901@gmail.com' or m.role in ('Admin','CEO') then ok := true;
  else ok := m.role in ('Manager','Director') and m.department in ('Finance & Tax','Unze Trading Operations'); end if;
  if not coalesce(ok,false) then raise exception 'Not authorised to view receivables' using errcode='42501'; end if;
end $$;
create or replace function public.assert_investments_view()
returns void language plpgsql stable security definer set search_path = public as $$
declare m record; ov boolean; ok boolean;
begin
  if coalesce(auth.jwt() ->> 'role','') = 'service_role' then return; end if;
  select mm.id, mm.role into m from members mm where lower(mm.email)=lower(coalesce(auth.email(),'')) limit 1;
  select p.can_view_investments into ov from member_permissions p where p.member_id = m.id;
  if ov is not null then ok := ov;
  else ok := lower(coalesce(auth.email(),'')) in ('khuram1901@gmail.com','pa.ceo@unze.co.uk') or m.role in ('CEO','Executive'); end if;
  if not coalesce(ok,false) then raise exception 'Not authorised to view investments' using errcode='42501'; end if;
end $$;
create or replace function public.assert_investments_or_pa_view()
returns void language plpgsql stable security definer set search_path = public as $$
begin
  if coalesce(auth.jwt() ->> 'role','') = 'service_role' then return; end if;
  if exists (select 1 from members where lower(email)=lower(coalesce(auth.email(),'')) and (role='Executive' or lower(email)='pa.ceo@unze.co.uk')) then return; end if;
  perform public.assert_investments_view();
end $$;
revoke all on function public.assert_receivables_view(), public.assert_investments_view(), public.assert_investments_or_pa_view() from public, anon;
grant execute on function public.assert_receivables_view(), public.assert_investments_view(), public.assert_investments_or_pa_view() to authenticated, service_role;
select public._wrap_with_gate('get_collected_receivables_by_plant','public.assert_receivables_view()');
select public._wrap_with_gate('get_receivable_aging_by_customer','public.assert_receivables_view()');
select public._wrap_with_gate('get_receivable_aging_totals','public.assert_receivables_view()');
select public._wrap_with_gate('get_receivable_rag_by_customer','public.assert_receivables_view()');
select public._wrap_with_gate('get_pension_comparison_performance','public.assert_investments_view()');
select public._wrap_with_gate('get_pension_fund_breakdown','public.assert_investments_view()');
select public._wrap_with_gate('get_pension_fund_movement','public.assert_investments_view()');
select public._wrap_with_gate('get_pension_summary','public.assert_investments_view()');
select public._wrap_with_gate('get_portfolio_summary_full','public.assert_investments_view()');
select public._wrap_with_gate('get_upcoming_dividends','public.assert_investments_or_pa_view()');
