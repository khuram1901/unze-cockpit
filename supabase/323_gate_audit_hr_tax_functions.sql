-- 323: permission checks in front of 6 functions: audit log stats (2), HR tasks/training (3), tax dashboard (1).
-- assert_audit_log_view: server, the Admin Gmail, or can_view_audit_log_rls() (same as canViewAuditLog: switch, else Admin/CEO/PA).
-- assert_department_view(dept, switch column, ...): mirrors canViewDepartment: switch wins; Admin/CEO; PA/Executive no;
--   Manager/Member of that department yes. Tax also allows the can_view_dept_tax_accounts switch and the two tax specialists.
-- Tested 1/1/2027: audit log = pa.ceo + k.saleem; HR = 8 HR staff + k.saleem; tax = 11 (department + named grants). Server works.
-- Uses public._wrap_with_gate from 319. Undo: docs/backups/323_undo.sql
create or replace function public.assert_department_view(p_dept text, p_perm_col text, p_extra_col text default null, p_extra_emails text[] default '{}')
returns void language plpgsql stable security definer set search_path = public as $$
declare m record; ov boolean; ok boolean := false; em text := lower(coalesce(auth.email(),''));
begin
  if coalesce(auth.jwt() ->> 'role','') = 'service_role' then return; end if;
  select mm.id, mm.role, mm.department into m from members mm where lower(mm.email)=em limit 1;
  execute format('select %I from member_permissions where member_id = $1', p_perm_col) into ov using m.id;
  if ov is not null then ok := ov;
  elsif em = 'khuram1901@gmail.com' or m.role in ('Admin','CEO') then ok := true;
  elsif em = any(p_extra_emails) then ok := true;
  elsif m.role = 'Executive' then ok := false;
  elsif m.role in ('Manager','Director','Member') and m.department = p_dept then ok := true;
  end if;
  if not ok and p_extra_col is not null and m.id is not null then
    execute format('select coalesce(%I,false) from member_permissions where member_id = $1', p_extra_col) into ok using m.id;
  end if;
  if not coalesce(ok,false) then raise exception 'Not authorised' using errcode='42501'; end if;
end $$;
create or replace function public.assert_audit_log_view()
returns void language plpgsql stable security definer set search_path = public as $$
begin
  if coalesce(auth.jwt() ->> 'role','') = 'service_role' or lower(coalesce(auth.email(),'')) = 'khuram1901@gmail.com' then return; end if;
  if not public.can_view_audit_log_rls() then raise exception 'Not authorised' using errcode='42501'; end if;
end $$;
revoke all on function public.assert_department_view(text,text,text,text[]) from public, anon;
revoke all on function public.assert_audit_log_view() from public, anon;
grant execute on function public.assert_department_view(text,text,text,text[]), public.assert_audit_log_view() to authenticated, service_role;
select public._wrap_with_gate('get_audit_log_stats','public.assert_audit_log_view()');
select public._wrap_with_gate('get_audit_log_department_breakdown','public.assert_audit_log_view()');
select public._wrap_with_gate('get_hr_tasks_summary','public.assert_department_view(''HR'',''can_view_dept_hr'')');
select public._wrap_with_gate('get_td_summary','public.assert_department_view(''HR'',''can_view_dept_hr'')');
select public._wrap_with_gate('get_td_calendar','public.assert_department_view(''HR'',''can_view_dept_hr'')');
select public._wrap_with_gate('get_tax_dashboard_summary','public.assert_department_view(''Finance & Tax'',''can_view_dept_tax'',''can_view_dept_tax_accounts'',array[''shakeel@unze.co.uk'',''taxation@unze.co.uk''])');
