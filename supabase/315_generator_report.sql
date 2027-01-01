-- 315: One-page per-generator report (fuel efficiency + maintenance incl. "Other" work).
-- Also tightens the over-standard flag from 30% to 10% (Khuram, 01/01/2027). Previous value: 30.
UPDATE public.generator_thresholds SET unusual_consumption_pct = 10, updated_at = now()
WHERE id = '00000000-0000-0000-0000-000000000001';

DROP FUNCTION IF EXISTS public.get_generator_report(uuid, date, date);
CREATE OR REPLACE FUNCTION public.get_generator_report(
  p_generator_id uuid, p_date_from date DEFAULT NULL, p_date_to date DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public'
AS $function$
DECLARE
  v_gen        record;
  v_thr        numeric;
  v_overdue    numeric;
  v_std        numeric;
  v_from       date;
  v_to         date;
  v_fuel       jsonb;
  v_fuel_tot   jsonb;
  v_maint      jsonb;
  v_areas      jsonb;
  v_other      jsonb;
  v_other_tot  numeric;
  v_maint_tot  numeric;
  v_last_svc   date;
  v_hrs_since  numeric;
  v_flags      jsonb := '[]'::jsonb;
  v_n          int;
  v_worst      record;
  v_dup        record;
  v_novendor   int;
  v_low        int;
  v_price      record;
BEGIN
  IF NOT is_generator_admin() THEN RAISE EXCEPTION 'Access denied'; END IF;

  SELECT g.id AS gid, g.kva AS gkva, g.model AS gmodel, g.label AS glabel, g.standard_l_per_hr AS gstd,
         al.name AS loc, al.entity AS ent
    INTO v_gen
  FROM generators g JOIN admin_locations al ON al.id = g.location_id
  WHERE g.id = p_generator_id;
  IF v_gen.gid IS NULL THEN RAISE EXCEPTION 'Generator not found'; END IF;

  SELECT t.unusual_consumption_pct, t.service_overdue_hours INTO v_thr, v_overdue FROM generator_thresholds t LIMIT 1;
  v_std := v_gen.gstd;

  v_from := COALESCE(p_date_from, (SELECT LEAST(
              (SELECT MIN(f.refuel_date) FROM generator_fuel_log f WHERE f.generator_id = p_generator_id AND NOT f.is_deleted),
              (SELECT MIN(m.maintenance_date) FROM generator_maintenance_log m WHERE m.generator_id = p_generator_id AND NOT m.is_deleted))));
  v_to := COALESCE(p_date_to, CURRENT_DATE);

  -- refills
  SELECT COALESCE(jsonb_agg(jsonb_build_object(
           'date', x.refuel_date, 'hours_run', x.hours_run, 'qty', x.qty_litres, 'rate', x.rate_per_litre,
           'cost', x.total_cost, 'lph', round(x.litres_per_hour, 2),
           'variance_pct', CASE WHEN v_std > 0 AND x.litres_per_hour IS NOT NULL THEN round((x.litres_per_hour / v_std - 1) * 100, 1) END,
           'over', CASE WHEN v_std > 0 AND x.litres_per_hour IS NOT NULL THEN x.litres_per_hour > v_std * (1 + v_thr / 100) ELSE false END
         ) ORDER BY x.refuel_date, x.created_at), '[]'::jsonb)
    INTO v_fuel
  FROM generator_fuel_log x
  WHERE x.generator_id = p_generator_id AND NOT x.is_deleted AND x.refuel_date BETWEEN v_from AND v_to;

  SELECT jsonb_build_object(
           'refills', COUNT(*), 'litres', COALESCE(SUM(f.qty_litres), 0), 'hours', COALESCE(SUM(f.hours_run), 0),
           'cost', COALESCE(SUM(f.total_cost), 0),
           'avg_lph', CASE WHEN COALESCE(SUM(f.hours_run), 0) > 0 THEN round(SUM(f.qty_litres) / SUM(f.hours_run), 2) END,
           'avg_rate', CASE WHEN COALESCE(SUM(f.qty_litres), 0) > 0 THEN round(SUM(f.total_cost) / SUM(f.qty_litres), 0) END,
           'cost_per_hour', CASE WHEN COALESCE(SUM(f.hours_run), 0) > 0 THEN round(SUM(f.total_cost) / SUM(f.hours_run), 0) END,
           'over_count', COUNT(*) FILTER (WHERE v_std > 0 AND f.litres_per_hour > v_std * (1 + v_thr / 100))
         )
    INTO v_fuel_tot
  FROM generator_fuel_log f
  WHERE f.generator_id = p_generator_id AND NOT f.is_deleted AND f.refuel_date BETWEEN v_from AND v_to;

  -- maintenance
  SELECT COALESCE(jsonb_agg(jsonb_build_object(
           'date', m.maintenance_date, 'vendor', NULLIF(btrim(m.vendor), ''), 'service_hours', m.service_hours,
           'cost', m.total_cost, 'remarks', NULLIF(btrim(m.remarks), ''),
           'other_mech', COALESCE(m.other_mechanical_work, 0), 'others', COALESCE(m.others, 0)
         ) ORDER BY m.maintenance_date), '[]'::jsonb)
    INTO v_maint
  FROM generator_maintenance_log m
  WHERE m.generator_id = p_generator_id AND NOT m.is_deleted AND m.maintenance_date BETWEEN v_from AND v_to;

  SELECT jsonb_build_object(
           'engine_oil', COALESCE(SUM(m.engine_oil), 0), 'oil_filter', COALESCE(SUM(m.oil_filter), 0),
           'fuel_filter', COALESCE(SUM(m.fuel_filter), 0), 'air_filter', COALESCE(SUM(m.air_filter), 0),
           'radiator_service', COALESCE(SUM(m.radiator_service), 0), 'periodic_maintenance', COALESCE(SUM(m.periodic_maintenance), 0),
           'other_mechanical_work', COALESCE(SUM(m.other_mechanical_work), 0), 'others', COALESCE(SUM(m.others), 0),
           'services', COUNT(*)),
         COALESCE(SUM(m.total_cost), 0),
         COALESCE(SUM(COALESCE(m.other_mechanical_work, 0) + COALESCE(m.others, 0)), 0)
    INTO v_areas, v_maint_tot, v_other_tot
  FROM generator_maintenance_log m
  WHERE m.generator_id = p_generator_id AND NOT m.is_deleted AND m.maintenance_date BETWEEN v_from AND v_to;

  SELECT COALESCE(jsonb_agg(jsonb_build_object(
           'date', m.maintenance_date, 'other_mech', COALESCE(m.other_mechanical_work, 0), 'others', COALESCE(m.others, 0),
           'remarks', NULLIF(btrim(m.remarks), ''), 'vendor', NULLIF(btrim(m.vendor), '')
         ) ORDER BY m.maintenance_date), '[]'::jsonb)
    INTO v_other
  FROM generator_maintenance_log m
  WHERE m.generator_id = p_generator_id AND NOT m.is_deleted AND m.maintenance_date BETWEEN v_from AND v_to
    AND (COALESCE(m.other_mechanical_work, 0) > 0 OR COALESCE(m.others, 0) > 0);

  -- last service (all time) and hours run since
  SELECT MAX(m.maintenance_date) INTO v_last_svc FROM generator_maintenance_log m WHERE m.generator_id = p_generator_id AND NOT m.is_deleted;
  SELECT COALESCE(SUM(f.hours_run), 0) INTO v_hrs_since FROM generator_fuel_log f
   WHERE f.generator_id = p_generator_id AND NOT f.is_deleted AND (v_last_svc IS NULL OR f.refuel_date > v_last_svc);

  -- ── flags ──
  IF v_std IS NULL OR v_std <= 0 THEN
    v_flags := v_flags || jsonb_build_object('level', 'info', 'text', 'No standard consumption set for this generator, so refills cannot be compared.');
  ELSE
    SELECT COUNT(*) INTO v_n FROM generator_fuel_log f
     WHERE f.generator_id = p_generator_id AND NOT f.is_deleted AND f.refuel_date BETWEEN v_from AND v_to
       AND f.litres_per_hour > v_std * (1 + v_thr / 100);
    IF v_n > 0 THEN
      SELECT f.refuel_date AS d, f.litres_per_hour AS l, f.hours_run AS h, f.qty_litres AS q INTO v_worst
        FROM generator_fuel_log f
       WHERE f.generator_id = p_generator_id AND NOT f.is_deleted AND f.refuel_date BETWEEN v_from AND v_to
       ORDER BY f.litres_per_hour DESC NULLS LAST LIMIT 1;
      v_flags := v_flags || jsonb_build_object('level', 'red', 'text',
        v_n || ' refill(s) ran more than ' || v_thr::int || '% over the standard of ' || v_std || ' L/hr. Worst: ' ||
        to_char(v_worst.d, 'DD/MM/YYYY') || ' at ' || round(v_worst.l, 1) || ' L/hr (' || v_worst.h::numeric(10,0) || ' hrs for ' ||
        v_worst.q::numeric(10,0) || ' L) - check the hour reading.');
    END IF;
    SELECT COUNT(*) INTO v_low FROM generator_fuel_log f
     WHERE f.generator_id = p_generator_id AND NOT f.is_deleted AND f.refuel_date BETWEEN v_from AND v_to
       AND f.litres_per_hour < v_std * 0.4;
    IF v_low > 0 THEN
      v_flags := v_flags || jsonb_build_object('level', 'amber', 'text',
        v_low || ' refill(s) show less than 40% of the standard - the hours entered may be too high, so efficiency may look better than it is.');
    END IF;
  END IF;

  SELECT COUNT(*) AS c, MIN(t.refuel_date) AS d, MAX(t.qty_litres) AS q INTO v_dup FROM (
    SELECT f.refuel_date, f.qty_litres, f.hours_run, f.rate_per_litre FROM generator_fuel_log f
     WHERE f.generator_id = p_generator_id AND NOT f.is_deleted AND f.refuel_date BETWEEN v_from AND v_to
     GROUP BY f.refuel_date, f.qty_litres, f.hours_run, f.rate_per_litre HAVING COUNT(*) > 1) t;
  IF v_dup.c > 0 THEN
    v_flags := v_flags || jsonb_build_object('level', 'amber', 'text',
      v_dup.c || ' possible duplicate refill(s) - identical date, litres, hours and rate (first on ' || to_char(v_dup.d, 'DD/MM/YYYY') || '). Check and remove if entered twice.');
  END IF;

  IF v_last_svc IS NULL THEN
    v_flags := v_flags || jsonb_build_object('level', 'red', 'text', 'No service has ever been recorded for this generator.');
  ELSIF v_hrs_since > v_overdue THEN
    v_flags := v_flags || jsonb_build_object('level', 'red', 'text',
      'Service overdue: ' || v_hrs_since::numeric(10,0) || ' hrs run since the last service on ' || to_char(v_last_svc, 'DD/MM/YYYY') || ' (limit ' || v_overdue::int || ' hrs).');
  END IF;

  SELECT COUNT(*) INTO v_novendor FROM generator_maintenance_log m
   WHERE m.generator_id = p_generator_id AND NOT m.is_deleted AND m.maintenance_date BETWEEN v_from AND v_to AND NULLIF(btrim(m.vendor), '') IS NULL;
  IF v_novendor > 0 THEN
    v_flags := v_flags || jsonb_build_object('level', 'amber', 'text', v_novendor || ' service(s) have no vendor recorded.');
  END IF;

  IF v_maint_tot > 0 AND v_other_tot / v_maint_tot >= 0.3 THEN
    v_flags := v_flags || jsonb_build_object('level', 'amber', 'text',
      'Other work is ' || round(v_other_tot / v_maint_tot * 100) || '% of maintenance spend (PKR ' || to_char(v_other_tot, 'FM999,999,999') || ') - review the remarks.');
  END IF;

  SELECT MIN(f.rate_per_litre) AS lo, MAX(f.rate_per_litre) AS hi INTO v_price FROM generator_fuel_log f
   WHERE f.generator_id = p_generator_id AND NOT f.is_deleted AND f.refuel_date BETWEEN v_from AND v_to;
  IF v_price.lo IS NOT NULL THEN
    v_flags := v_flags || jsonb_build_object('level', 'info', 'text',
      'Diesel price paid ranged from PKR ' || v_price.lo::numeric(10,0) || ' to ' || v_price.hi::numeric(10,0) || ' per litre.');
  END IF;

  RETURN jsonb_build_object(
    'generator', jsonb_build_object('location', v_gen.loc, 'entity', v_gen.ent, 'kva', v_gen.gkva, 'model', v_gen.gmodel,
                                    'label', v_gen.glabel, 'standard_l_per_hr', v_std, 'flag_pct', v_thr),
    'period', jsonb_build_object('from', v_from, 'to', v_to),
    'fuel', jsonb_build_object('totals', v_fuel_tot, 'refills', v_fuel),
    'maintenance', jsonb_build_object('areas', v_areas, 'total', v_maint_tot, 'services', v_maint,
                                      'other_total', v_other_tot,
                                      'other_pct', CASE WHEN v_maint_tot > 0 THEN round(v_other_tot / v_maint_tot * 100) END,
                                      'other_rows', v_other, 'last_service', v_last_svc, 'hours_since_service', v_hrs_since),
    'flags', v_flags
  );
END;
$function$;
REVOKE ALL ON FUNCTION public.get_generator_report(uuid, date, date) FROM anon, public;
GRANT EXECUTE ON FUNCTION public.get_generator_report(uuid, date, date) TO authenticated;
