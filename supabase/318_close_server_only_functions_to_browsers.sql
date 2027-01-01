-- 318: stop signed-in browsers calling 34 SECURITY DEFINER functions that the
-- app only ever calls from the server (service role) or does not call at all.
-- Before this, any signed-in user (including PA, store and ordinary members)
-- could run HR performance, visitor, pre-audit and P&L/pension report
-- functions directly with the public key, because those functions check
-- nothing about the caller. service_role keeps access, so every API route
-- works unchanged.
--
-- Left alone on purpose: ingest_pension_price (a GitHub workflow calls it),
-- helper functions used by RLS policies (can_*, is_*), import_preview
-- (called with the user's token), and the generator functions (separate step).
--
-- Undo any one:  GRANT EXECUTE ON FUNCTION <signature> TO authenticated;
-- Previous ACL on every function below was {postgres, authenticated, service_role}.

do $$
declare r record;
begin
  for r in
    select p.oid::regprocedure as sig
    from pg_proc p
    where p.pronamespace = 'public'::regnamespace
      and p.proname = any (array[
        -- called only from API routes using the service role
        'complete_preaudit_task','get_comments_inbox','get_employee_performance_detail',
        'get_hr_company_performance','get_hr_department_performance','get_hr_performance_overview',
        'get_preaudit_my_tasks','get_preaudit_team_view','get_preaudit_weekly_email_data',
        'get_recruitment_overview','get_unread_comment_task_ids','ifpl_branch_league',
        'ifpl_line_totals','lookup_visitor','pnl_cost_structure','visitor_departments_hosts',
        'visitor_dept_summary','visitor_exceptions','visitor_kpi','visitor_list_paged',
        'visitor_peak_hours','visitor_settings_get',
        -- not called anywhere in the app
        'get_balance_sheet','get_balance_sheet_months','get_generator_last_present_hours',
        'get_my_escalation_count','get_pdc_weekly_outlook','get_psx_stock_movement',
        'get_realised_gains_by_ticker','get_realised_gains_summary','import_visitor_batch',
        'pnl_kpi_summary','pnl_overheads_breakdown','pnl_plant_scoreboard'
      ])
  loop
    execute format('revoke execute on function %s from authenticated', r.sig);
    execute format('grant execute on function %s to service_role', r.sig);
  end loop;
end $$;
