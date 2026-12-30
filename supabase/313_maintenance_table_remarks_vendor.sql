-- 313: Maintenance log now returns the work description (remarks), vendor and hours,
-- and the search box also matches remarks and vendor.
DROP FUNCTION IF EXISTS public.get_generator_maintenance_table(uuid, uuid, date, date, text, integer, integer);

CREATE OR REPLACE FUNCTION public.get_generator_maintenance_table(
  p_location_id  uuid DEFAULT NULL,
  p_generator_id uuid DEFAULT NULL,
  p_date_from    date DEFAULT NULL,
  p_date_to      date DEFAULT NULL,
  p_search       text DEFAULT NULL,
  p_limit        integer DEFAULT 100,
  p_offset       integer DEFAULT 0
)
RETURNS TABLE(
  id uuid, generator_label text, location_name text, kva integer, model text, label text,
  generator_id uuid, maintenance_date date,
  engine_oil numeric, oil_filter numeric, fuel_filter numeric, air_filter numeric,
  radiator_service numeric, periodic_maintenance numeric, other_mechanical_work numeric, others numeric,
  total_cost numeric, entered_by text, is_deleted boolean, deleted_reason text,
  remarks text, vendor text, previous_hours numeric, service_hours numeric
)
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path TO 'public'
AS $function$
  SELECT
    ml.id,
    COALESCE(g.label, g.model || ' ' || g.kva || 'KVA') AS generator_label,
    al.name AS location_name,
    g.kva, g.model, g.label,
    g.id AS generator_id,
    ml.maintenance_date,
    ml.engine_oil, ml.oil_filter, ml.fuel_filter, ml.air_filter,
    ml.radiator_service, ml.periodic_maintenance,
    ml.other_mechanical_work, ml.others,
    ml.total_cost,
    ml.entered_by,
    ml.is_deleted, ml.deleted_reason,
    ml.remarks, ml.vendor, ml.previous_hours, ml.service_hours
  FROM generator_maintenance_log ml
  JOIN generators g ON g.id = ml.generator_id
  JOIN admin_locations al ON al.id = g.location_id
  WHERE (p_date_from IS NULL OR ml.maintenance_date >= p_date_from)
    AND (p_date_to IS NULL OR ml.maintenance_date <= p_date_to)
    AND (p_location_id IS NULL OR g.location_id = p_location_id)
    AND (p_generator_id IS NULL OR ml.generator_id = p_generator_id)
    AND (p_search IS NULL OR al.name ILIKE '%' || p_search || '%'
         OR g.model ILIKE '%' || p_search || '%'
         OR COALESCE(g.label, '') ILIKE '%' || p_search || '%'
         OR COALESCE(ml.remarks, '') ILIKE '%' || p_search || '%'
         OR COALESCE(ml.vendor, '') ILIKE '%' || p_search || '%')
    AND (is_generator_admin() OR ml.is_deleted = false)
  ORDER BY ml.maintenance_date DESC, al.name, g.kva DESC
  LIMIT p_limit OFFSET p_offset;
$function$;

REVOKE ALL ON FUNCTION public.get_generator_maintenance_table(uuid, uuid, date, date, text, integer, integer) FROM anon, public;
GRANT EXECUTE ON FUNCTION public.get_generator_maintenance_table(uuid, uuid, date, date, text, integer, integer) TO authenticated;
