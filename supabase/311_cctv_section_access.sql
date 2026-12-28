-- 311: CCTV access section by section (asked for by Khuram 28/12/2026).
-- Members → Widget Visibility → CCTV can now show or hide each part of /cctv for one person.
-- cctv.view = every section. Each section toggle wins over it for that section. Nobody's current access changes.

CREATE OR REPLACE FUNCTION public.cctv_access(p_email text) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE m record; w jsonb; adm boolean; mgr boolean; v boolean; e boolean; i boolean;
BEGIN
  SELECT id, name, email, role, department, coalesce(is_hod,false) AS is_hod INTO m
  FROM members WHERE lower(email) = lower(p_email) AND coalesce(is_active,true) LIMIT 1;
  IF NOT FOUND THEN RETURN jsonb_build_object('manager',false,'operator',false,'it',false); END IF;
  SELECT coalesce(jsonb_object_agg(widget_key, visible),'{}'::jsonb) INTO w
  FROM member_widget_overrides WHERE member_id = m.id AND widget_key LIKE 'cctv.%';
  adm := m.role IN ('Admin','CEO') OR lower(m.email) IN ('khuram1901@gmail.com','k.saleem@unzegroup.com','kamran@unze.co.uk');
  mgr := m.role IN ('Manager','Director');
  v := coalesce((w->>'cctv.view')::boolean, adm OR (mgr AND m.department = 'CCTV and Surveillance') OR (mgr AND m.is_hod AND m.department = 'Admin'), false);
  e := coalesce((w->>'cctv.entry')::boolean, v OR m.department = 'CCTV and Surveillance', false);
  i := coalesce((w->>'cctv.it')::boolean, v OR m.department = 'IT', false);
  RETURN jsonb_build_object('member_id', m.id, 'name', m.name, 'manager', v, 'operator', e, 'it', i,
    'dashboard', coalesce((w->>'cctv.dashboard')::boolean, v),
    'checks',    coalesce((w->>'cctv.checks')::boolean, v),
    'faults',    coalesce((w->>'cctv.faults')::boolean, v OR i),
    'incidents', coalesce((w->>'cctv.incidents')::boolean, v),
    'handover',  coalesce((w->>'cctv.handover')::boolean, v),
    'reports',   coalesce((w->>'cctv.reports')::boolean, v),
    'setup',     coalesce((w->>'cctv.setup')::boolean, v),
    'is_test', lower(m.email) LIKE 'test.%@unze.co.uk');
END $$;

-- Each function now asks for its own section instead of "full access".
DO $patch$
DECLARE r record; s text; n text;
BEGIN
  FOR r IN SELECT * FROM (VALUES
      ('cctv_dashboard',       $x$ARRAY['manager']$x$,                 $x$ARRAY['dashboard','reports']$x$),
      ('cctv_checks_list',     $x$ARRAY['manager']$x$,                 $x$ARRAY['checks']$x$),
      ('cctv_check_quality',   $x$ARRAY['manager']$x$,                 $x$ARRAY['checks']$x$),
      ('cctv_incidents_list',  $x$ARRAY['manager']$x$,                 $x$ARRAY['incidents']$x$),
      ('cctv_incident_action', $x$ARRAY['manager']$x$,                 $x$ARRAY['incidents']$x$),
      ('cctv_report_incident', $x$ARRAY['operator','manager']$x$,      $x$ARRAY['operator','incidents']$x$),
      ('cctv_handover_state',  $x$ARRAY['operator','manager']$x$,      $x$ARRAY['operator','handover']$x$),
      ('cctv_setup',           $x$ARRAY['manager']$x$,                 $x$ARRAY['setup']$x$),
      ('cctv_setup_save',      $x$ARRAY['manager']$x$,                 $x$ARRAY['setup']$x$),
      ('cctv_faults_list',     $x$ARRAY['manager','it','operator']$x$, $x$ARRAY['faults','operator']$x$),
      ('cctv_fault_action',    $x$ARRAY['manager','it','operator']$x$, $x$ARRAY['it','operator','manager']$x$),
      ('cctv_fault_action',    $x$NOT ((a->>'it')::boolean OR (a->>'manager')::boolean)$x$, $x$NOT (a->>'it')::boolean$x$),
      ('cctv_queue',           $x$WHEN (a.acc->>'manager')::boolean THEN p_path$x$, $x$WHEN (a.acc->>split_part(p_path,'tab=',2))::boolean THEN p_path$x$),
      ('cctv_queue',           $x$WHEN (a.acc->>'it')::boolean THEN$x$, $x$WHEN (a.acc->>'faults')::boolean THEN$x$)
    ) AS t(fn, old, new)
  LOOP
    SELECT pg_get_functiondef(p.oid) INTO STRICT s FROM pg_proc p JOIN pg_namespace ns ON ns.oid = p.pronamespace WHERE ns.nspname = 'public' AND p.proname = r.fn;
    CONTINUE WHEN position(r.new IN s) > 0; -- already done
    IF position(r.old IN s) = 0 THEN RAISE EXCEPTION '% is not the expected version', r.fn; END IF;
    EXECUTE replace(s, r.old, r.new);
  END LOOP;
END $patch$;
