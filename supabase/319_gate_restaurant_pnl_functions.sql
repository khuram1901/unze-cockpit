-- 319: put a "who is asking?" check in front of the 5 restaurant P&L functions.
--
-- Background: the other P&L functions (UTPL, IFPL, commentary, restatements) already call
-- assert_* checks. The rest_* functions had none, so any signed-in user (PA, store users,
-- ordinary members) could read Baranh / Haute Dolci P&L directly from the browser.
--
-- Method (no function body is edited): the original is renamed <name>__impl and closed to
-- browsers (service_role only); a new function with the ORIGINAL name, inputs and outputs runs
-- the permission check and then passes everything through to <name>__impl.
-- The check is the existing assert_pnl_company_access(p_company) -> can_view_pnl_company_db().
--
-- The helper _wrap_with_gate() is reused by the next steps (PDC, receivables, investments...).
-- Undo: docs/backups/319_undo.sql

create or replace function public._wrap_with_gate(p_fname text, p_gate_stmt text)
returns int
language plpgsql
security definer
set search_path = public
as $$
declare
  f record;
  call_args text;
  body text;
  vol text;
  done int := 0;
begin
  for f in
    select p.oid, p.proname, p.proretset, p.provolatile, p.pronargs,
           pg_get_function_identity_arguments(p.oid) as ident,
           pg_get_function_arguments(p.oid)          as arglist,
           pg_get_function_result(p.oid)             as res
    from pg_proc p
    where p.pronamespace = 'public'::regnamespace
      and p.proname = p_fname
      and p.prokind = 'f'
  loop
    select coalesce(string_agg('$' || g, ', ' order by g), '') into call_args
      from generate_series(1, f.pronargs) g;
    vol := case f.provolatile when 'i' then 'immutable' when 's' then 'stable' else 'volatile' end;

    execute format('alter function public.%I(%s) rename to %I', f.proname, f.ident, f.proname || '__impl');

    if f.proretset then
      body := format('begin perform %s; return query select * from public.%I(%s); end;',
                     p_gate_stmt, f.proname || '__impl', call_args);
    else
      body := format('begin perform %s; return public.%I(%s); end;',
                     p_gate_stmt, f.proname || '__impl', call_args);
    end if;

    execute format(
      'create function public.%I(%s) returns %s language plpgsql %s security definer set search_path = public as %L',
      f.proname, f.arglist, f.res, vol, body);

    execute format('revoke all on function public.%I(%s) from public, anon', f.proname, f.ident);
    execute format('grant execute on function public.%I(%s) to authenticated, service_role', f.proname, f.ident);
    execute format('revoke all on function public.%I(%s) from public, anon, authenticated', f.proname || '__impl', f.ident);
    execute format('grant execute on function public.%I(%s) to service_role', f.proname || '__impl', f.ident);
    done := done + 1;
  end loop;
  return done;
end;
$$;

revoke all on function public._wrap_with_gate(text, text) from public, anon, authenticated;
grant execute on function public._wrap_with_gate(text, text) to service_role;

select public._wrap_with_gate('rest_branch_league',     'public.assert_pnl_company_access(p_company)');
select public._wrap_with_gate('rest_check_details',     'public.assert_pnl_company_access(p_company)');
select public._wrap_with_gate('rest_kpi_by_month',      'public.assert_pnl_company_access(p_company)');
select public._wrap_with_gate('rest_line_totals',       'public.assert_pnl_company_access(p_company)');
select public._wrap_with_gate('rest_validation_summary','public.assert_pnl_company_access(p_company)');
