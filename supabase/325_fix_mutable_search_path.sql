-- 325: pin search_path on the 5 functions Supabase flagged as "mutable search_path".
-- Undo: alter function public.<name>(<args>) reset search_path;
do $x$
declare f record;
begin
  for f in select p.proname, pg_get_function_identity_arguments(p.oid) ident from pg_proc p where p.pronamespace='public'::regnamespace and p.proname in ('update_updated_at_column','set_due_time_from_creation','sync_subtask_status','get_task_dashboard_stats','get_my_escalated_tasks')
  loop execute format('alter function public.%I(%s) set search_path = public, pg_temp', f.proname, f.ident); end loop;
end $x$;
