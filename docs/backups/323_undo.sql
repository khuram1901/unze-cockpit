-- Undo for migration 323 (audit, HR and tax function gates).
-- Puts each original function back under its own name and reopens it to signed-in users,
-- exactly as before (ACL was {postgres, authenticated, service_role}).
do $undo$
declare n text;
begin
  foreach n in array array['get_audit_log_stats','get_audit_log_department_breakdown','get_hr_tasks_summary','get_td_summary','get_td_calendar','get_tax_dashboard_summary'] loop
    execute format('drop function public.%I(%s)', n,
      (select pg_get_function_identity_arguments(oid) from pg_proc where pronamespace='public'::regnamespace and proname = n || '__impl'));
    execute format('alter function public.%I(%s) rename to %I', n || '__impl',
      (select pg_get_function_identity_arguments(oid) from pg_proc where pronamespace='public'::regnamespace and proname = n || '__impl'), n);
    execute format('grant execute on function public.%I(%s) to authenticated, service_role', n,
      (select pg_get_function_identity_arguments(oid) from pg_proc where pronamespace='public'::regnamespace and proname = n));
  end loop;
end
$undo$;
