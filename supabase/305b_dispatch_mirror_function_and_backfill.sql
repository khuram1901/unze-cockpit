-- 305b — Stock-page dispatches now also update the dashboard table (dispatch_entries).
-- ALREADY APPLIED LIVE. The one-off backfill (below, as a comment) is not repeated on re-run.
create or replace function public.apply_dispatch_entry_delta(p_plant_id uuid, p_date date, p_d31 numeric, p_d36 numeric, p_d40 numeric, p_d45 numeric, p_dmeter numeric, p_by text)
 returns void language plpgsql security definer set search_path to 'public' as $function$
begin
  insert into dispatch_entries (plant_id, plant_name, entry_date, qty_31, qty_36, qty_40, qty_45, qty_meter, nothing_to_report, entered_by, notes)
  select p_plant_id, pl.name, p_date,
         greatest(0, round(p_d31))::int, greatest(0, round(p_d36))::int, greatest(0, p_d40),
         greatest(0, round(p_d45))::int, greatest(0, round(p_dmeter))::int,
         false, p_by, 'Mirrored from Stock page dispatch'
  from plants pl where pl.id = p_plant_id
  on conflict (plant_id, entry_date) do update set
    qty_31 = greatest(0, coalesce(dispatch_entries.qty_31, 0)    + round(p_d31)::int),
    qty_36 = greatest(0, coalesce(dispatch_entries.qty_36, 0)    + round(p_d36)::int),
    qty_40 = greatest(0, coalesce(dispatch_entries.qty_40, 0)    + p_d40),
    qty_45 = greatest(0, coalesce(dispatch_entries.qty_45, 0)    + round(p_d45)::int),
    qty_meter = greatest(0, coalesce(dispatch_entries.qty_meter, 0) + round(p_dmeter)::int),
    nothing_to_report = false;
end;
$function$;
revoke all on function public.apply_dispatch_entry_delta(uuid,date,numeric,numeric,numeric,numeric,numeric,text) from public, anon, authenticated;
grant execute on function public.apply_dispatch_entry_delta(uuid,date,numeric,numeric,numeric,numeric,numeric,text) to service_role;
-- One-off backfill (run 10/12/2026): for every plant/day on or after the plant's latest opening_balances
-- created_at::date, dispatch_entries was raised to greatest(existing, SUM(dispatch_records)) per size,
-- entered_by 'system backfill 10/12/2026'. Never reduced anything. Rollback: backup_20261210_dispatch_entries.
