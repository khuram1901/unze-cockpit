-- Undo for migration 321 (receivables and investments function gates).
-- Puts each original function back under its own name and reopens it to signed-in users,
-- exactly as before (ACL was {postgres, authenticated, service_role}).
do $undo$
declare n text;
begin
  foreach n in array array['get_collected_receivables_by_plant','get_receivable_aging_by_customer','get_receivable_aging_totals','get_receivable_rag_by_customer','get_pension_comparison_performance','get_pension_fund_breakdown','get_pension_fund_movement','get_pension_summary','get_portfolio_summary_full','get_upcoming_dividends'] loop
    execute format('drop function public.%I(%s)', n,
      (select pg_get_function_identity_arguments(oid) from pg_proc where pronamespace='public'::regnamespace and proname = n || '__impl'));
    execute format('alter function public.%I(%s) rename to %I', n || '__impl',
      (select pg_get_function_identity_arguments(oid) from pg_proc where pronamespace='public'::regnamespace and proname = n || '__impl'), n);
    execute format('grant execute on function public.%I(%s) to authenticated, service_role', n,
      (select pg_get_function_identity_arguments(oid) from pg_proc where pronamespace='public'::regnamespace and proname = n));
  end loop;
end
$undo$;
