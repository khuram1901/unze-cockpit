-- 317: Functions must only be runnable by signed-in users (and the server).
--
-- Problem: 18 SECURITY DEFINER functions were executable by PUBLIC/anon, i.e. by anyone on the
-- internet holding the public anon key, with no login. Confirmed live: post-dated cheque totals
-- (get_pdc_*) and the generator fleet report returned data to a signed-out caller.
--
-- Fix: remove PUBLIC and anon execute on exactly these functions. authenticated and service_role
-- keep access, so the app (signed-in users + server routes) works as before.
-- All server callers use service_role or the user's own session; none rely on anonymous access.
-- Backup of the previous grants: docs/backups/317_function_grants_before.txt
-- Applied manually via SQL on 01/01/2027.

revoke execute on function public.complete_preaudit_task(text, uuid, date, text)          from public, anon;
revoke execute on function public.fn_preaudit_task_completed()                            from public, anon;
revoke execute on function public.get_comments_inbox(text)                                from public, anon;
revoke execute on function public.get_comments_inbox(text[])                              from public, anon;
revoke execute on function public.get_generator_history(uuid, date, date)                 from public, anon;
revoke execute on function public.get_generator_last_present_hours(uuid)                  from public, anon;
revoke execute on function public.get_generator_report_fleet(date, date)                  from public, anon;
revoke execute on function public.get_generator_summary(date, date)                       from public, anon;
revoke execute on function public.get_my_escalation_count()                               from public, anon;
revoke execute on function public.get_notification_badge_counts(text[], date, boolean)    from public, anon;
revoke execute on function public.get_pdc_month_total(uuid, date, date)                   from public, anon;
revoke execute on function public.get_pdc_outlook_v2(uuid, date, numeric)                 from public, anon;
revoke execute on function public.get_pdc_weekly_outlook(uuid, date, numeric)             from public, anon;
revoke execute on function public.get_pdc_weekly_outlook(uuid, date)                      from public, anon;
revoke execute on function public.get_preaudit_my_tasks(text, date)                       from public, anon;
revoke execute on function public.get_preaudit_team_view(date)                            from public, anon;
revoke execute on function public.get_preaudit_weekly_email_data(date)                    from public, anon;
revoke execute on function public.get_unread_comment_task_ids(text[])                     from public, anon;

-- Make sure the signed-in role and the server can still run them (no-op if already granted).
grant execute on function public.complete_preaudit_task(text, uuid, date, text)          to authenticated, service_role;
grant execute on function public.get_comments_inbox(text)                                to authenticated, service_role;
grant execute on function public.get_comments_inbox(text[])                              to authenticated, service_role;
grant execute on function public.get_generator_history(uuid, date, date)                 to authenticated, service_role;
grant execute on function public.get_generator_last_present_hours(uuid)                  to authenticated, service_role;
grant execute on function public.get_generator_report_fleet(date, date)                  to authenticated, service_role;
grant execute on function public.get_generator_summary(date, date)                       to authenticated, service_role;
grant execute on function public.get_my_escalation_count()                               to authenticated, service_role;
grant execute on function public.get_notification_badge_counts(text[], date, boolean)    to authenticated, service_role;
grant execute on function public.get_pdc_month_total(uuid, date, date)                   to authenticated, service_role;
grant execute on function public.get_pdc_outlook_v2(uuid, date, numeric)                 to authenticated, service_role;
grant execute on function public.get_pdc_weekly_outlook(uuid, date, numeric)             to authenticated, service_role;
grant execute on function public.get_pdc_weekly_outlook(uuid, date)                      to authenticated, service_role;
grant execute on function public.get_preaudit_my_tasks(text, date)                       to authenticated, service_role;
grant execute on function public.get_preaudit_team_view(date)                            to authenticated, service_role;
grant execute on function public.get_preaudit_weekly_email_data(date)                    to authenticated, service_role;
grant execute on function public.get_unread_comment_task_ids(text[])                     to authenticated, service_role;

-- Stop the same hole reopening: new functions created in public are no longer executable by
-- PUBLIC/anon by default. A function that really must be public needs an explicit GRANT.
alter default privileges for role postgres in schema public revoke execute on functions from public;
alter default privileges for role postgres in schema public revoke execute on functions from anon;
