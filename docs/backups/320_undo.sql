-- Undo for migration 320 (finance cash/PDC function gates).
-- Puts each original function back under its own name and reopens it to signed-in users,
-- exactly as before (ACL was {postgres, authenticated, service_role}).
do $undo$
declare n text;
begin
  foreach n in array array['get_pdc_month_total','get_pdc_outlook','get_pdc_outlook_v2','get_company_cash_yearly_comparison','get_department_budget_summary','daily_cash_continuity'] loop
    execute format('drop function public.%I(%s)', n,
      (select pg_get_function_identity_arguments(oid) from pg_proc where pronamespace='public'::regnamespace and proname = n || '__impl'));
    execute format('alter function public.%I(%s) rename to %I', n || '__impl',
      (select pg_get_function_identity_arguments(oid) from pg_proc where pronamespace='public'::regnamespace and proname = n || '__impl'), n);
    execute format('grant execute on function public.%I(%s) to authenticated, service_role', n,
      (select pg_get_function_identity_arguments(oid) from pg_proc where pronamespace='public'::regnamespace and proname = n));
  end loop;
end
$undo$;
