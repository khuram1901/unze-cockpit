-- 324: permission check in front of 23 generator functions (17 names, incl. overloads):
-- reports, fuel/maintenance tables, and the writes (insert/update/soft-delete fuel & maintenance, upsert_generator, thresholds).
-- Before: any signed-in user could read generator costs or add/edit/delete generator records directly.
-- Rule (assert_generator_access): server, or is_generator_entry_user() or is_generator_admin()
--   (CEO/Admin, Admin-department staff, or the admin_ops.generators / generators_entry widget).
-- Tested 1/1/2027: 9 of 185 allowed (Admin dept + both CEOs); PA refused, incl. upsert_generator.
-- Also updates _wrap_with_gate to handle functions that return void.
-- Undo: docs/backups/324_undo.sql
create or replace function public._wrap_with_gate(p_fname text, p_gate_stmt text)
returns int language plpgsql security definer set search_path = public as $$
declare f record; call_args text; body text; vol text; done int := 0;
begin
  for f in select p.oid, p.proname, p.proretset, p.provolatile, p.pronargs, pg_get_function_identity_arguments(p.oid) as ident, pg_get_function_arguments(p.oid) as arglist, pg_get_function_result(p.oid) as res from pg_proc p where p.pronamespace='public'::regnamespace and p.proname=p_fname and p.prokind='f'
  loop
    select coalesce(string_agg('$'||g, ', ' order by g), '') into call_args from generate_series(1, f.pronargs) g;
    vol := case f.provolatile when 'i' then 'immutable' when 's' then 'stable' else 'volatile' end;
    execute format('alter function public.%I(%s) rename to %I', f.proname, f.ident, f.proname||'__impl');
    if f.proretset then body := format('begin perform %s; return query select * from public.%I(%s); end;', p_gate_stmt, f.proname||'__impl', call_args);
    elsif f.res = 'void' then body := format('begin perform %s; perform public.%I(%s); return; end;', p_gate_stmt, f.proname||'__impl', call_args);
    else body := format('begin perform %s; return public.%I(%s); end;', p_gate_stmt, f.proname||'__impl', call_args); end if;
    execute format('create function public.%I(%s) returns %s language plpgsql %s security definer set search_path = public as %L', f.proname, f.arglist, f.res, vol, body);
    execute format('revoke all on function public.%I(%s) from public, anon', f.proname, f.ident);
    execute format('grant execute on function public.%I(%s) to authenticated, service_role', f.proname, f.ident);
    execute format('revoke all on function public.%I(%s) from public, anon, authenticated', f.proname||'__impl', f.ident);
    execute format('grant execute on function public.%I(%s) to service_role', f.proname||'__impl', f.ident);
    done := done + 1;
  end loop;
  return done;
end; $$;
revoke all on function public._wrap_with_gate(text, text) from public, anon, authenticated;
grant execute on function public._wrap_with_gate(text, text) to service_role;
create or replace function public.assert_generator_access()
returns void language plpgsql stable security definer set search_path = public as $$
begin
  if coalesce(auth.jwt() ->> 'role','') = 'service_role' then return; end if;
  if public.is_generator_entry_user() or public.is_generator_admin() then return; end if;
  raise exception 'Not authorised' using errcode='42501';
end $$;
revoke all on function public.assert_generator_access() from public, anon;
grant execute on function public.assert_generator_access() to authenticated, service_role;
select sum(public._wrap_with_gate(n, 'public.assert_generator_access()')) from unnest(array['get_generator_analytics','get_generator_fuel_table','get_generator_history','get_generator_maintenance_by_category','get_generator_maintenance_table','get_generator_report','get_generator_report_fleet','get_generator_summary','get_generators_meta','get_last_generator_refuel','insert_generator_fuel','insert_generator_maintenance','soft_delete_generator_fuel','soft_delete_generator_maintenance','update_generator_fuel','update_generator_thresholds','upsert_generator']) n;
