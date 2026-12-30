-- 314: Standard fuel consumption (litres per hour) per generator, compared with each refill.
ALTER TABLE public.generators ADD COLUMN IF NOT EXISTS standard_l_per_hr numeric;

-- Source: Generator_Average.xlsx (Sunaina / Admin), 30/12/2026. Only confirmed matches.
-- Held until Khuram confirms: DHA Y Block (137-Y Block), W210 - Khuram (765-Z Block),
-- plus 6 sites with no generator in the app (HO 61-XX 80kVA, Bahria Town, 97Y, Khuda Baksh Colony, Manga Mandi, Jhang Cummins).
UPDATE public.generators SET standard_l_per_hr = v.std
FROM (VALUES
  ('fd9bbf68-bda5-403d-abb4-693bada6dd92'::uuid, 4.5),   -- 482XX - Kamran
  ('08cf9bcc-6cb1-487a-9f66-2ca7532aed9e'::uuid, 30),    -- Baranh Raya
  ('f32a5cde-12c3-4a8e-9938-d17e805f8612'::uuid, 15),    -- Baranh Y-Block
  ('2a23c80b-08c7-4032-8e4e-4d996bdace7e'::uuid, 7.5),   -- Faisalabad KN
  ('45915730-6ec8-425b-ab45-8ba12316116e'::uuid, 7.5),   -- Gujranwala
  ('c38ae2ae-5326-4e9c-aaa9-387ba84c363e'::uuid, 15),    -- Head Office Gen-62 (Cummins)
  ('e176fb85-3dd0-490d-943a-1f7af6047dda'::uuid, 12),    -- Head Office Gen-61 (Perkins)
  ('81c80cad-901c-47d3-b043-319e57b8ecba'::uuid, 7.5),   -- Hurrianwala
  ('5745af82-af1a-4529-b15f-e4e9e01e4329'::uuid, 7.5),   -- Iqbal Town
  ('594eef42-44b3-44d5-ab1c-73bf7ef2c6d8'::uuid, 7.5),   -- Kharian
  ('93138ddc-1fb3-4a8a-a112-01a500dd5de3'::uuid, 15),    -- LDS Jhang
  ('31e1b9d5-7c74-4872-a69a-74b98089e23b'::uuid, 7.5),   -- Liberty Store
  ('069ce622-316a-472a-a891-f6a85aff575c'::uuid, 3),     -- Mardan
  ('36af1fe0-d5e3-4c0f-92f7-deb1662a3dd4'::uuid, 7.5),   -- Peshawar
  ('7a39e84f-859e-42fa-98ff-54c07eafdffc'::uuid, 7.5),   -- Sahiwal
  ('20dcb50a-33a4-4602-8876-7069b792ac81'::uuid, 7.5),   -- Sukkur
  ('88e4d9f8-9852-4f4f-bb7c-3384a1d80a47'::uuid, 7.5),   -- Swat
  ('7ecbdb17-b940-41c3-9c45-9234f7bb73db'::uuid, 7.5),   -- Tariq Road
  ('31cf16bc-4b11-41db-a6ad-43a1e8b78840'::uuid, 7.5),   -- V Mall Sialkot
  ('8e77216a-0551-44a2-94da-ab1bd5ecfe84'::uuid, 1.95)   -- Warehouse Gajumatta
) AS v(id, std)
WHERE generators.id = v.id;

-- Master list meta now carries the standard
DROP FUNCTION IF EXISTS public.get_generators_meta();
CREATE OR REPLACE FUNCTION public.get_generators_meta()
RETURNS TABLE(location_id uuid, location_name text, generator_id uuid, kva integer, model text, label text, standard_l_per_hr numeric)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public'
AS $function$
  SELECT al.id, al.name, g.id, g.kva, g.model, g.label, g.standard_l_per_hr
  FROM generators g JOIN admin_locations al ON al.id = g.location_id
  WHERE g.is_active = true ORDER BY al.name, g.kva DESC;
$function$;
REVOKE ALL ON FUNCTION public.get_generators_meta() FROM anon, public;
GRANT EXECUTE ON FUNCTION public.get_generators_meta() TO authenticated;

-- Fuel log returns standard, variance % and an over-standard flag (uses the existing "unusual consumption %" threshold)
DROP FUNCTION IF EXISTS public.get_generator_fuel_table(uuid, uuid, date, date, text, integer, integer);
CREATE OR REPLACE FUNCTION public.get_generator_fuel_table(
  p_location_id uuid DEFAULT NULL, p_generator_id uuid DEFAULT NULL,
  p_date_from date DEFAULT NULL, p_date_to date DEFAULT NULL,
  p_search text DEFAULT NULL, p_limit integer DEFAULT 100, p_offset integer DEFAULT 0
)
RETURNS TABLE(id uuid, generator_label text, location_name text, kva integer, model text, label text, generator_id uuid,
  refuel_date date, previous_hours numeric, present_hours numeric, hours_run numeric, rate_per_litre numeric,
  qty_litres numeric, total_cost numeric, litres_per_hour numeric, cost_per_hour numeric, remarks text,
  entered_by text, is_deleted boolean, deleted_reason text, unusual_flag boolean,
  standard_l_per_hr numeric, variance_pct numeric, over_standard boolean)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public'
AS $function$
  WITH gen_avg AS (
    SELECT fl.generator_id, AVG(fl.litres_per_hour) AS avg_lph
    FROM generator_fuel_log fl
    WHERE fl.is_deleted = false AND fl.litres_per_hour IS NOT NULL
      AND fl.refuel_date >= (CURRENT_DATE - INTERVAL '90 days')
    GROUP BY fl.generator_id
  ),
  thresh AS (SELECT unusual_consumption_pct FROM generator_thresholds LIMIT 1)
  SELECT
    fl.id,
    COALESCE(g.label, g.model || ' ' || g.kva || 'KVA'),
    al.name, g.kva, g.model, g.label, g.id,
    fl.refuel_date, fl.previous_hours, fl.present_hours, fl.hours_run, fl.rate_per_litre,
    fl.qty_litres, fl.total_cost, fl.litres_per_hour, fl.cost_per_hour, fl.remarks,
    fl.entered_by, fl.is_deleted, fl.deleted_reason,
    CASE WHEN ga.avg_lph IS NOT NULL AND fl.litres_per_hour IS NOT NULL
         THEN fl.litres_per_hour > ga.avg_lph * (1 + (th.unusual_consumption_pct::numeric / 100))
         ELSE false END,
    g.standard_l_per_hr,
    CASE WHEN g.standard_l_per_hr > 0 AND fl.litres_per_hour IS NOT NULL
         THEN round((fl.litres_per_hour / g.standard_l_per_hr - 1) * 100, 1) END,
    CASE WHEN g.standard_l_per_hr > 0 AND fl.litres_per_hour IS NOT NULL
         THEN fl.litres_per_hour > g.standard_l_per_hr * (1 + th.unusual_consumption_pct::numeric / 100)
         ELSE false END
  FROM generator_fuel_log fl
  JOIN generators g ON g.id = fl.generator_id
  JOIN admin_locations al ON al.id = g.location_id
  LEFT JOIN gen_avg ga ON ga.generator_id = fl.generator_id
  CROSS JOIN thresh th
  WHERE (p_date_from IS NULL OR fl.refuel_date >= p_date_from)
    AND (p_date_to IS NULL OR fl.refuel_date <= p_date_to)
    AND (p_location_id IS NULL OR g.location_id = p_location_id)
    AND (p_generator_id IS NULL OR fl.generator_id = p_generator_id)
    AND (is_generator_admin() OR fl.is_deleted = false)
    AND (p_search IS NULL OR al.name ILIKE '%' || p_search || '%'
         OR g.model ILIKE '%' || p_search || '%' OR COALESCE(g.label, '') ILIKE '%' || p_search || '%')
  ORDER BY fl.refuel_date DESC, al.name, g.kva DESC
  LIMIT p_limit OFFSET p_offset;
$function$;
REVOKE ALL ON FUNCTION public.get_generator_fuel_table(uuid, uuid, date, date, text, integer, integer) FROM anon, public;
GRANT EXECUTE ON FUNCTION public.get_generator_fuel_table(uuid, uuid, date, date, text, integer, integer) TO authenticated;

-- upsert_generator accepts the standard
DROP FUNCTION IF EXISTS public.upsert_generator(uuid, uuid, integer, text, text, boolean);
CREATE OR REPLACE FUNCTION public.upsert_generator(
  p_id uuid DEFAULT NULL, p_location_id uuid DEFAULT NULL, p_kva integer DEFAULT NULL,
  p_model text DEFAULT NULL, p_label text DEFAULT NULL, p_is_active boolean DEFAULT true,
  p_standard_l_per_hr numeric DEFAULT NULL
)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public'
AS $function$
DECLARE v_id uuid;
BEGIN
  IF NOT is_generator_admin() THEN RAISE EXCEPTION 'Access denied'; END IF;
  IF p_id IS NOT NULL THEN
    UPDATE generators SET location_id = p_location_id, kva = p_kva, model = p_model, label = p_label,
      is_active = p_is_active, standard_l_per_hr = p_standard_l_per_hr, updated_at = now()
    WHERE id = p_id RETURNING id INTO v_id;
  ELSE
    INSERT INTO generators (location_id, kva, model, label, is_active, standard_l_per_hr)
    VALUES (p_location_id, p_kva, p_model, p_label, p_is_active, p_standard_l_per_hr) RETURNING id INTO v_id;
  END IF;
  RETURN v_id;
END; $function$;
REVOKE ALL ON FUNCTION public.upsert_generator(uuid, uuid, integer, text, text, boolean, numeric) FROM anon, public;
GRANT EXECUTE ON FUNCTION public.upsert_generator(uuid, uuid, integer, text, text, boolean, numeric) TO authenticated;
