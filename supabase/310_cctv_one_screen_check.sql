-- 310: CCTV one-screen shift check (approved by Khuram 26/12/2026).
-- One tap per location when all is well; details only when something is wrong. Adds one random
-- spot check a shift, a weekly "days of recording" entry, and a list of very fast checks for managers.
-- Replaces cctv_check_home, cctv_submit_check and cctv_alert_incident from 309b. No rows are deleted.

ALTER TABLE public.cctv_checklist_items ADD COLUMN IF NOT EXISTS quick_group text;
ALTER TABLE public.cctv_checklist_items ADD COLUMN IF NOT EXISTS quick_options text[] NOT NULL DEFAULT '{}';

INSERT INTO public.cctv_checklist_items (checklist_type, item_no, question, good_answer, category, risk, is_auto)
VALUES ('office',20,'Anything else unusual?','No','Other','Medium',false) ON CONFLICT (checklist_type, item_no) DO NOTHING;

-- What the operator taps for each checklist question.
WITH v(t, n, g, o) AS (VALUES
 ('plant',2,'Guard',ARRAY['Absent or away from post']),
 ('plant',3,'Other',ARRAY['In-charge absent']),
 ('plant',4,'Machinery or safety',ARRAY['CCTV pole damaged']),
 ('plant',5,'Stores or material',ARRAY['Left unlocked']),
 ('plant',6,'Power or lights',ARRAY['UPS or backup not working']),
 ('plant',7,'Stores or material',ARRAY['Goods in or out not by procedure']),
 ('plant',9,'Stranger or vehicle',ARRAY['Unauthorised person','Unauthorised vehicle']),
 ('plant',10,'Machinery or safety',ARRAY['Machinery fault','Safety hazard']),
 ('plant',11,'Stores or material',ARRAY['Material taken without issuance']),
 ('plant',12,'Machinery or safety',ARRAY['Moulds not cleaned','Machinery not maintained']),
 ('plant',13,'Other',ARRAY['Something unusual']),
 ('plant',14,'Other',ARRAY['Small issue']),
 ('meter',2,'Guard',ARRAY['Absent or away from post']),
 ('meter',3,'Other',ARRAY['In-charge absent']),
 ('meter',4,'Stores or material',ARRAY['Left unlocked']),
 ('meter',5,'Power or lights',ARRAY['UPS not working']),
 ('meter',6,'Stores or material',ARRAY['Goods in or out not by procedure']),
 ('meter',8,'Stranger or vehicle',ARRAY['Unauthorised person','Unauthorised vehicle']),
 ('meter',9,'Machinery or safety',ARRAY['Machinery fault','Safety hazard']),
 ('meter',10,'Stores or material',ARRAY['Material taken without issuance']),
 ('meter',11,'Machinery or safety',ARRAY['Machinery not maintained']),
 ('meter',12,'Stranger or vehicle',ARRAY['Movement in the alley']),
 ('meter',13,'Power or lights',ARRAY['Search lights not working']),
 ('meter',14,'Stranger or vehicle',ARRAY['Movement in the admin block']),
 ('meter',15,'Other',ARRAY['Something unusual']),
 ('meter',16,'Guard',ARRAY['Gate entries not recorded']),
 ('meter',17,'Guard',ARRAY['Sitting on duty']),
 ('meter',18,'Guard',ARRAY['Using a mobile']),
 ('meter',19,'Guard',ARRAY['Not patrolling']),
 ('meter',20,'Other',ARRAY['Small issue']),
 ('office',1,'Guard',ARRAY['Entrance not monitored']),
 ('office',2,'Guard',ARRAY['Visitors not logged']),
 ('office',3,'Other',ARRAY['Attendance or lateness']),
 ('office',4,'Stranger or intruder',ARRAY['In a restricted area']),
 ('office',5,'Equipment or assets',ARRAY['IT equipment moved without approval']),
 ('office',6,'Equipment or assets',ARRAY['Asset movement not recorded']),
 ('office',7,'Exit blocked',ARRAY['Emergency exit']),
 ('office',8,'Guard',ARRAY['Absent or no rounds']),
 ('office',9,'Other',ARRAY['Cleaning']),
 ('office',10,'Other',ARRAY['Rule broken']),
 ('office',11,'Stranger or intruder',ARRAY['Tailgating or unauthorised entry']),
 ('office',12,'Stranger or intruder',ARRAY['Suspicious behaviour or threat']),
 ('office',13,'Exit blocked',ARRAY['Fire exit or safety equipment']),
 ('office',14,'Other',ARRAY['Office not opened or closed properly']),
 ('office',20,'Other',ARRAY['Something unusual']))
UPDATE public.cctv_checklist_items i SET quick_group = (SELECT v.g FROM v WHERE v.t = i.checklist_type AND v.n = i.item_no),
  quick_options = (SELECT v.o FROM v WHERE v.t = i.checklist_type AND v.n = i.item_no)
WHERE EXISTS (SELECT 1 FROM v WHERE v.t = i.checklist_type AND v.n = i.item_no);

CREATE TABLE IF NOT EXISTS public.cctv_spot_checks (
  shift_date       date NOT NULL,
  shift            text NOT NULL CHECK (shift IN ('Morning','Evening')),
  is_test          boolean NOT NULL DEFAULT false,
  cctv_location_id uuid NOT NULL REFERENCES public.cctv_locations(id) ON DELETE CASCADE,
  item_id          uuid NOT NULL REFERENCES public.cctv_checklist_items(id) ON DELETE RESTRICT,
  answer           text NOT NULL CHECK (answer IN ('Yes','No')),
  is_problem       boolean NOT NULL,
  note             text,
  answered_by_name text NOT NULL,
  created_at       timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (shift_date, shift, is_test)
);
CREATE INDEX IF NOT EXISTS cctv_spot_checks_location ON public.cctv_spot_checks (cctv_location_id);
CREATE INDEX IF NOT EXISTS cctv_spot_checks_item ON public.cctv_spot_checks (item_id);
ALTER TABLE public.cctv_spot_checks ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.cctv_spot_checks FROM anon, authenticated;

-- Options that say nothing by themselves, so a note is needed.
CREATE OR REPLACE FUNCTION public.cctv_note_options() RETURNS text[]
LANGUAGE sql IMMUTABLE SET search_path = public AS $$ SELECT ARRAY['Something unusual','Small issue'] $$;

CREATE OR REPLACE FUNCTION public.cctv_alert_incident(p_id uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE i record; b text;
BEGIN
  SELECT x.*, l.site_group, l.is_test, cctv_site_name(l.id) AS site, cctv_cam_label(c.cam_no,c.name) AS cam INTO i
  FROM cctv_incidents x JOIN cctv_locations l ON l.id = x.cctv_location_id LEFT JOIN cctv_cameras c ON c.id = x.camera_id WHERE x.id = p_id;
  IF i.severity NOT IN ('High','Critical') THEN RETURN; END IF; -- Low and Medium go in the 9am summary
  b := '<p><b>' || cctv_esc(i.site) || '</b> · ' || cctv_esc(i.category) || ' · ' || i.severity || '</p><p>' || cctv_esc(i.details) || '</p>'
    || '<p>When: ' || cctv_pk(i.occurred_at) || coalesce('<br>Camera: ' || nullif(cctv_esc(i.cam),''),'') || coalesce('<br>Action taken: ' || nullif(cctv_esc(i.action_taken),''),'')
    || '<br>Reported by: ' || cctv_esc(i.reported_by_name) || ' (incident ' || i.incident_no || ')</p>'
    || coalesce((SELECT '<p>' || string_agg('<a href="' || cctv_esc(u) || '">Photo</a>',' · ') || '</p>' FROM unnest(i.photo_links) AS u),'');
  PERFORM cctv_queue('incident:' || i.id || ':' || i.times_seen, 'cctv_incident', CASE WHEN i.severity = 'Critical' THEN ARRAY['incident','ceo'] ELSE ARRAY['incident'] END,
    i.site_group, i.is_test, i.severity || ' incident' || CASE WHEN i.times_seen > 1 THEN ' seen again' ELSE '' END || ' at ' || i.site || ': ' || i.category, i.severity || ' incident at ' || cctv_esc(i.site), b, '/cctv?tab=incidents');
END $$;

-- Record one checklist problem against a shift check. Same problem still open: seen again, not a second incident.
-- High and Critical ones are emailed every time they are reported, because the operator only reports what is new.
CREATE OR REPLACE FUNCTION public.cctv_add_problem(p_check uuid, l cctv_locations, p_item uuid, p_option text, p_note text, p_links jsonb, p_who text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE it cctv_checklist_items; rem text; note text := nullif(btrim(p_note),''); inc uuid; ans text;
BEGIN
  SELECT * INTO it FROM cctv_checklist_items WHERE id = p_item AND checklist_type = l.checklist_type AND is_active AND NOT is_auto;
  IF NOT FOUND THEN RAISE EXCEPTION 'Choose what is wrong' USING ERRCODE = '22023'; END IF;
  IF p_option IS NOT NULL AND NOT (p_option = ANY (it.quick_options)) THEN RAISE EXCEPTION 'Choose what happened' USING ERRCODE = '22023'; END IF;
  IF note IS NULL AND (p_option IS NULL OR p_option = ANY (cctv_note_options())) THEN RAISE EXCEPTION 'Please say what you saw' USING ERRCODE = '22023'; END IF;
  rem := concat_ws(': ', p_option, note);
  ans := CASE it.good_answer WHEN 'Yes' THEN 'No' ELSE 'Yes' END;
  INSERT INTO cctv_shift_answers AS s (check_id, item_id, answer, is_exception, remarks) VALUES (p_check, it.id, ans, true, rem)
  ON CONFLICT (check_id, item_id) DO UPDATE SET answer = excluded.answer, is_exception = true,
    remarks = CASE WHEN s.is_exception THEN s.remarks || '. ' || excluded.remarks ELSE excluded.remarks END;
  UPDATE cctv_incidents SET times_seen = times_seen + 1, last_seen_at = now(), details = details || '. Seen again ' || cctv_pk(now()) || ': ' || rem,
    photo_links = (SELECT coalesce(array_agg(DISTINCT u),'{}') FROM unnest(photo_links || cctv_links(p_links)) AS u)
  WHERE cctv_location_id = l.id AND item_id = it.id AND status <> 'Resolved' RETURNING id INTO inc;
  IF inc IS NULL THEN
    INSERT INTO cctv_incidents (cctv_location_id, item_id, category, severity, details, photo_links, occurred_at, reported_by_name)
    VALUES (l.id, it.id, it.category, it.risk, rem, cctv_links(p_links), now(), p_who) RETURNING id INTO inc;
  END IF;
  PERFORM cctv_alert_incident(inc);
END $$;

CREATE OR REPLACE FUNCTION public.cctv_submit_check(p_email text, p jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  a jsonb := cctv_need(p_email, ARRAY['operator']); l cctv_locations := cctv_site(a, (p->>'site')::uuid);
  who text := coalesce(a->>'name', p_email); site text := cctv_site_name(l.id);
  sh record; k cctv_shift_checks; is_new boolean := false; x jsonb; f cctv_faults; c cctv_cameras;
  told uuid[] := '{}'; fid uuid; bad int := 0; site_down boolean;
BEGIN
  IF p ? 'answers' THEN RAISE EXCEPTION 'This page has been updated. Please close it and open it again.' USING ERRCODE = '22023'; END IF;
  PERFORM pg_advisory_xact_lock(hashtext('cctv:' || l.id::text));
  SELECT * INTO sh FROM cctv_shift_at(now());
  -- The form was opened in another shift: make them reload rather than file it under the wrong one.
  IF (p->>'shift_date')::date IS DISTINCT FROM sh.d OR p->>'shift' IS DISTINCT FROM sh.s THEN
    RAISE EXCEPTION 'The shift has changed. Please open the check again.' USING ERRCODE = '22023';
  END IF;

  INSERT INTO cctv_shift_checks (cctv_location_id, shift_date, shift, checked_by, checked_by_name, backup_days, remarks)
  VALUES (l.id, sh.d, sh.s, (a->>'member_id')::uuid, who, nullif(p->>'backup_days','')::int, nullif(btrim(p->>'remarks'),''))
  ON CONFLICT (cctv_location_id, shift_date, shift) DO NOTHING RETURNING * INTO k;
  IF FOUND THEN is_new := true;
  ELSE SELECT * INTO k FROM cctv_shift_checks WHERE cctv_location_id = l.id AND shift_date = sh.d AND shift = sh.s; END IF;

  -- 1. Faults the operator confirms are back to normal
  FOR fid IN SELECT e::uuid FROM jsonb_array_elements_text(coalesce(p->'back','[]'::jsonb)) AS e LOOP
    UPDATE cctv_faults SET status = 'Closed', closed_at = now(), closed_by_name = who, fixed_at = coalesce(fixed_at, now()), fixed_by_name = coalesce(fixed_by_name, who)
    WHERE id = fid AND cctv_location_id = l.id AND status <> 'Closed';
    IF FOUND THEN INSERT INTO cctv_fault_events (fault_id, event, by_name) VALUES (fid, 'Confirmed working', who); END IF;
  END LOOP;

  -- 2. Whole site or recorder down = one fault, not one per camera
  x := p->'site_fault';
  IF x IS NOT NULL AND jsonb_typeof(x) = 'object' THEN
    SELECT * INTO f FROM cctv_faults WHERE cctv_location_id = l.id AND camera_id IS NULL AND status <> 'Closed';
    IF NOT FOUND THEN
      INSERT INTO cctv_faults (cctv_location_id, camera_id, fault_type, details, photo_links, opened_by_name)
      VALUES (l.id, NULL, x->>'type', nullif(btrim(x->>'details'),''), cctv_links(x->'links'), who) RETURNING * INTO f;
      INSERT INTO cctv_fault_events (fault_id, event, note, by_name) VALUES (f.id, 'Reported', f.fault_type, who);
      told := told || f.id;
    ELSIF f.status = 'Fixed' THEN
      UPDATE cctv_faults SET status = 'Open', fixed_at = NULL, fixed_by_name = NULL, reopened_count = reopened_count + 1 WHERE id = f.id;
      INSERT INTO cctv_fault_events (fault_id, event, note, by_name) VALUES (f.id, 'Still broken', nullif(btrim(x->>'details'),''), who);
      told := told || f.id;
    END IF;
  END IF;

  -- 3. Camera faults
  FOR x IN SELECT e FROM jsonb_array_elements(coalesce(p->'cameras','[]'::jsonb)) AS e LOOP
    SELECT * INTO c FROM cctv_cameras WHERE id = (x->>'id')::uuid AND cctv_location_id = l.id AND is_active;
    IF NOT FOUND THEN RAISE EXCEPTION 'Camera not found at this location' USING ERRCODE = '22023'; END IF;
    IF coalesce(x->>'type','') NOT IN ('Not working','Not recording','Bad angle or view','Wrong time or date') THEN
      RAISE EXCEPTION 'Choose what is wrong with CAM %', c.cam_no USING ERRCODE = '22023'; END IF;
    SELECT * INTO f FROM cctv_faults WHERE camera_id = c.id AND status <> 'Closed';
    IF NOT FOUND THEN
      INSERT INTO cctv_faults (cctv_location_id, camera_id, fault_type, details, photo_links, opened_by_name)
      VALUES (l.id, c.id, x->>'type', nullif(btrim(x->>'details'),''), cctv_links(x->'links'), who) RETURNING * INTO f;
      INSERT INTO cctv_fault_events (fault_id, event, note, by_name) VALUES (f.id, 'Reported', f.fault_type, who);
      told := told || f.id;
    ELSE
      IF f.status = 'Fixed' THEN
        INSERT INTO cctv_fault_events (fault_id, event, note, by_name) VALUES (f.id, 'Still broken', nullif(btrim(x->>'details'),''), who);
        told := told || f.id;
      ELSIF f.fault_type <> x->>'type' THEN
        INSERT INTO cctv_fault_events (fault_id, event, note, by_name) VALUES (f.id, 'Problem changed', f.fault_type || ' to ' || (x->>'type'), who);
      END IF;
      UPDATE cctv_faults SET fault_type = x->>'type', details = coalesce(nullif(btrim(x->>'details'),''), details),
        photo_links = (SELECT coalesce(array_agg(DISTINCT u),'{}') FROM unnest(photo_links || cctv_links(x->'links')) AS u),
        reopened_count = reopened_count + (status = 'Fixed')::int, status = 'Open', fixed_at = NULL, fixed_by_name = NULL
      WHERE id = f.id;
    END IF;
  END LOOP;

  -- 4. Site checklist. The operator only reports problems; everything else is recorded as normal,
  --    or "NA" when the same problem is already reported and still open.
  FOR x IN SELECT e FROM jsonb_array_elements(coalesce(p->'problems','[]'::jsonb)) AS e LOOP
    PERFORM cctv_add_problem(k.id, l, (x->>'item')::uuid, x->>'option', x->>'note', x->'links', who);
    bad := bad + 1;
  END LOOP;
  IF is_new THEN
    INSERT INTO cctv_shift_answers (check_id, item_id, answer, is_exception, remarks)
    SELECT k.id, i.id, CASE WHEN n.id IS NULL THEN i.good_answer ELSE 'NA' END, false, CASE WHEN n.id IS NOT NULL THEN 'Already reported, still open' END
    FROM cctv_checklist_items i LEFT JOIN cctv_incidents n ON n.item_id = i.id AND n.cctv_location_id = l.id AND n.status <> 'Resolved'
    WHERE i.checklist_type = l.checklist_type AND i.is_active AND NOT i.is_auto
    ON CONFLICT (check_id, item_id) DO NOTHING;
  END IF;

  -- 5. Snapshot of the cameras for this shift. Waiting-for-confirmation still counts as faulty.
  DELETE FROM cctv_check_cameras WHERE check_id = k.id;
  site_down := EXISTS (SELECT 1 FROM cctv_faults WHERE cctv_location_id = l.id AND camera_id IS NULL AND status <> 'Closed');
  INSERT INTO cctv_check_cameras (check_id, camera_id, is_down)
  SELECT k.id, cam.id, site_down OR coalesce(ft.is_down,false)
  FROM cctv_cameras cam LEFT JOIN cctv_faults ft ON ft.camera_id = cam.id AND ft.status <> 'Closed'
  WHERE cam.cctv_location_id = l.id AND cam.is_active AND (site_down OR ft.id IS NOT NULL);
  UPDATE cctv_shift_checks SET
    cameras_total = (SELECT count(*) FROM cctv_cameras cam WHERE cam.cctv_location_id = l.id AND cam.is_active),
    cameras_down  = (SELECT count(*) FROM cctv_check_cameras s WHERE s.check_id = k.id AND s.is_down),
    cameras_issue = (SELECT count(*) FROM cctv_check_cameras s WHERE s.check_id = k.id AND NOT s.is_down),
    exceptions    = (SELECT count(*) FROM cctv_shift_answers n WHERE n.check_id = k.id AND n.is_exception)
  WHERE id = k.id RETURNING * INTO k;

  -- 6. One email for everything new in this submission
  IF cardinality(told) > 0 THEN
    PERFORM cctv_queue('fault_open:' || md5(told::text || now()::text), 'cctv_fault_open', ARRAY['it','cctv_mgr'], l.site_group, l.is_test,
      'CCTV fault at ' || site || ': ' || CASE WHEN cardinality(told) = 1
        THEN (SELECT coalesce(cctv_cam_label(cm.cam_no,cm.name) || ', ','') || lower(ft.fault_type) FROM cctv_faults ft LEFT JOIN cctv_cameras cm ON cm.id = ft.camera_id WHERE ft.id = told[1])
        ELSE cardinality(told) || ' cameras' END,
      'CCTV fault reported at ' || cctv_esc(site),
      cctv_fault_html(told) || '<p>IT: please fix and mark it fixed on the CCTV page. The CCTV team will then confirm the picture is back.</p>', '/cctv?tab=faults');
  END IF;
  RETURN jsonb_build_object('ok', true, 'first', is_new, 'total', k.cameras_total, 'down', k.cameras_down, 'issue', k.cameras_issue, 'new_faults', cardinality(told), 'exceptions', bad);
END $$;

-- Random but steady for the shift: everyone on the shift gets the same question. High and Critical ones only.
CREATE OR REPLACE FUNCTION public.cctv_spot_pick(p_test boolean, p_date date, p_shift text) RETURNS TABLE(site uuid, item uuid)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT l.id, i.id FROM cctv_locations l JOIN cctv_checklist_items i ON i.checklist_type = l.checklist_type
  WHERE l.is_active AND l.is_test = p_test AND i.is_active AND NOT i.is_auto AND i.risk IN ('High','Critical')
    AND NOT EXISTS (SELECT 1 FROM cctv_incidents n WHERE n.cctv_location_id = l.id AND n.item_id = i.id AND n.status <> 'Resolved')
  ORDER BY md5(p_date::text || p_shift || l.id::text || i.id::text) LIMIT 1
$$;

CREATE OR REPLACE FUNCTION public.cctv_check_home(p_email text) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE a jsonb := cctv_need(p_email, ARRAY['operator']); sh record; tst boolean := (a->>'is_test')::boolean; sites jsonb; n_done int; n_all int;
BEGIN
  SELECT * INTO sh FROM cctv_shift_at(now());
  SELECT coalesce(jsonb_agg(jsonb_build_object('id', l.id, 'name', cctv_site_name(l.id), 'type', l.checklist_type,
      'cameras', (SELECT count(*) FROM cctv_cameras c WHERE c.cctv_location_id = l.id AND c.is_active),
      'cams', (SELECT coalesce(jsonb_agg(jsonb_build_object('id', c.id, 'no', c.cam_no, 'name', c.name) ORDER BY c.cam_no), '[]'::jsonb) FROM cctv_cameras c WHERE c.cctv_location_id = l.id AND c.is_active),
      'open_faults', (SELECT count(*) FROM cctv_faults f WHERE f.cctv_location_id = l.id AND f.status = 'Open'),
      'to_confirm', (SELECT count(*) FROM cctv_faults f WHERE f.cctv_location_id = l.id AND f.status = 'Fixed'),
      'faults', (SELECT coalesce(jsonb_agg(jsonb_build_object('id', f.id, 'camera_id', f.camera_id, 'camera', coalesce(cctv_cam_label(c.cam_no,c.name),'Whole site'), 'type', f.fault_type, 'status', f.status, 'fix_note', f.fix_note)
                   ORDER BY f.camera_id IS NOT NULL, c.cam_no), '[]'::jsonb) FROM cctv_faults f LEFT JOIN cctv_cameras c ON c.id = f.camera_id WHERE f.cctv_location_id = l.id AND f.status <> 'Closed'),
      'issues', (SELECT coalesce(jsonb_agg(DISTINCT n.category), '[]'::jsonb) FROM cctv_incidents n WHERE n.cctv_location_id = l.id AND n.item_id IS NOT NULL AND n.status <> 'Resolved'),
      'found', (SELECT coalesce(jsonb_agg(s.remarks ORDER BY s.remarks), '[]'::jsonb) FROM cctv_shift_answers s WHERE s.check_id = k.id AND s.is_exception),
      'down', k.cameras_down, 'issue', k.cameras_issue, 'done_by', k.checked_by_name, 'done_at', k.created_at,
      'recording_due', NOT EXISTS (SELECT 1 FROM cctv_shift_checks r WHERE r.cctv_location_id = l.id AND r.backup_days IS NOT NULL AND r.shift_date > sh.d - 7)) ORDER BY l.sort_order), '[]'::jsonb),
    count(k.id), count(*) INTO sites, n_done, n_all
  FROM cctv_locations l LEFT JOIN cctv_shift_checks k ON k.cctv_location_id = l.id AND k.shift_date = sh.d AND k.shift = sh.s
  WHERE l.is_active AND l.is_test = tst;
  RETURN jsonb_build_object('access', a, 'shift_date', sh.d, 'shift', sh.s, 'sites', sites, 'done', n_done, 'total', n_all,
    'problems', (SELECT coalesce(jsonb_agg(jsonb_build_object('type', i.checklist_type, 'item', i.id, 'group', i.quick_group, 'option', o.opt, 'risk', i.risk, 'needs_note', o.opt = ANY (cctv_note_options()))
        ORDER BY i.checklist_type, i.item_no, o.n), '[]'::jsonb)
      FROM cctv_checklist_items i CROSS JOIN LATERAL unnest(i.quick_options) WITH ORDINALITY AS o(opt, n)
      WHERE i.is_active AND NOT i.is_auto AND i.checklist_type IN (SELECT t.checklist_type FROM cctv_locations t WHERE t.is_active AND t.is_test = tst)),
    -- One spot check a shift for the whole team, asked once every location is done.
    'spot', CASE WHEN n_all > 0 AND n_done = n_all AND NOT EXISTS (SELECT 1 FROM cctv_spot_checks c WHERE c.shift_date = sh.d AND c.shift = sh.s AND c.is_test = tst)
      THEN (SELECT jsonb_build_object('site', q.site, 'name', cctv_site_name(q.site), 'item', i.id, 'question', i.question, 'good', i.good_answer, 'risk', i.risk)
            FROM cctv_spot_pick(tst, sh.d, sh.s) q JOIN cctv_checklist_items i ON i.id = q.item) END,
    'spot_done', EXISTS (SELECT 1 FROM cctv_spot_checks c WHERE c.shift_date = sh.d AND c.shift = sh.s AND c.is_test = tst));
END $$;

CREATE OR REPLACE FUNCTION public.cctv_spot_save(p_email text, p jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE a jsonb := cctv_need(p_email, ARRAY['operator']); l cctv_locations := cctv_site(a, (p->>'site')::uuid); sh record; pick record; it cctv_checklist_items; k uuid;
  who text := coalesce(a->>'name', p_email); bad boolean; ans text := p->>'answer'; note text := nullif(btrim(p->>'note'),'');
BEGIN
  SELECT * INTO sh FROM cctv_shift_at(now());
  PERFORM pg_advisory_xact_lock(hashtext('cctv:' || l.id::text));
  IF EXISTS (SELECT 1 FROM cctv_spot_checks c WHERE c.shift_date = sh.d AND c.shift = sh.s AND c.is_test = l.is_test) THEN
    RAISE EXCEPTION 'The spot check for this shift is already done' USING ERRCODE = '22023'; END IF;
  SELECT * INTO pick FROM cctv_spot_pick(l.is_test, sh.d, sh.s);
  SELECT id INTO k FROM cctv_shift_checks WHERE cctv_location_id = l.id AND shift_date = sh.d AND shift = sh.s;
  IF k IS NULL OR pick.site IS DISTINCT FROM l.id OR pick.item IS DISTINCT FROM (p->>'item')::uuid THEN
    RAISE EXCEPTION 'The question has changed. Please open the page again.' USING ERRCODE = '22023'; END IF;
  IF ans IS NULL OR ans NOT IN ('Yes','No') THEN RAISE EXCEPTION 'Please answer Yes or No' USING ERRCODE = '22023'; END IF;
  SELECT * INTO it FROM cctv_checklist_items WHERE id = pick.item;
  bad := ans <> it.good_answer;
  INSERT INTO cctv_spot_checks (shift_date, shift, is_test, cctv_location_id, item_id, answer, is_problem, note, answered_by_name) VALUES (sh.d, sh.s, l.is_test, l.id, it.id, ans, bad, note, who);
  IF bad THEN
    PERFORM cctv_add_problem(k, l, it.id, NULL, it.question || ' ' || ans || coalesce('. ' || note, '') || ' (spot check)', NULL, who);
    UPDATE cctv_shift_checks SET exceptions = (SELECT count(*) FROM cctv_shift_answers n WHERE n.check_id = k AND n.is_exception) WHERE id = k;
  END IF;
  RETURN jsonb_build_object('ok', true, 'problem', bad);
END $$;

-- Weekly: days of recording on each recorder, kept on this shift's check.
CREATE OR REPLACE FUNCTION public.cctv_recording_save(p_email text, p jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE a jsonb := cctv_need(p_email, ARRAY['operator']); sh record; e record; l cctv_locations; n int := 0;
BEGIN
  SELECT * INTO sh FROM cctv_shift_at(now());
  FOR e IN SELECT key, value FROM jsonb_each_text(coalesce(p->'days','{}'::jsonb)) WHERE nullif(btrim(value),'') IS NOT NULL LOOP
    l := cctv_site(a, e.key::uuid);
    IF e.value !~ '^\d{1,4}$' OR e.value::int > 3650 THEN RAISE EXCEPTION 'Enter whole days for %', cctv_site_name(l.id) USING ERRCODE = '22023'; END IF;
    UPDATE cctv_shift_checks SET backup_days = e.value::int WHERE cctv_location_id = l.id AND shift_date = sh.d AND shift = sh.s;
    IF NOT FOUND THEN RAISE EXCEPTION 'Please finish the check for % first', cctv_site_name(l.id) USING ERRCODE = '22023'; END IF;
    n := n + 1;
  END LOOP;
  IF n = 0 THEN RAISE EXCEPTION 'Enter the days for at least one location' USING ERRCODE = '22023'; END IF;
  RETURN jsonb_build_object('ok', true, 'saved', n);
END $$;

-- Managers: shifts where every location was marked OK in under 2 minutes, and the spot checks.
CREATE OR REPLACE FUNCTION public.cctv_check_quality(p_email text, p_from date, p_to date) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE a jsonb := cctv_need(p_email, ARRAY['manager']); tst boolean := (a->>'is_test')::boolean;
BEGIN
  IF p_from IS NULL OR p_to IS NULL OR p_to < p_from OR p_to - p_from > 62 THEN RAISE EXCEPTION 'Choose up to 62 days' USING ERRCODE = '22023'; END IF;
  RETURN jsonb_build_object(
    'fast', (SELECT coalesce(jsonb_agg(jsonb_build_object('date', z.shift_date, 'shift', z.shift, 'by', z.by, 'sites', z.n, 'seconds', z.secs) ORDER BY z.shift_date DESC, z.shift), '[]'::jsonb) FROM (
        SELECT k.shift_date, k.shift, string_agg(DISTINCT k.checked_by_name, ', ') AS by, count(*) AS n, round(extract(epoch FROM max(k.created_at) - min(k.created_at)))::int AS secs
        FROM cctv_shift_checks k JOIN cctv_locations l ON l.id = k.cctv_location_id
        WHERE k.shift_date BETWEEN p_from AND p_to AND l.is_test = tst GROUP BY k.shift_date, k.shift
        HAVING count(*) > 1 AND count(*) >= (SELECT count(*) FROM cctv_locations t WHERE t.is_active AND t.is_test = tst) AND sum(k.exceptions) = 0
          AND max(k.created_at) - min(k.created_at) < interval '2 minutes'
          AND NOT EXISTS (SELECT 1 FROM cctv_faults f JOIN cctv_locations g ON g.id = f.cctv_location_id WHERE g.is_test = tst AND f.opened_at BETWEEN min(k.created_at) AND max(k.created_at))) z),
    'spots', (SELECT coalesce(jsonb_agg(jsonb_build_object('date', c.shift_date, 'shift', c.shift, 'site', cctv_site_name(c.cctv_location_id), 'question', i.question, 'answer', c.answer, 'problem', c.is_problem, 'note', c.note, 'by', c.answered_by_name) ORDER BY c.shift_date DESC, c.shift), '[]'::jsonb)
      FROM cctv_spot_checks c JOIN cctv_checklist_items i ON i.id = c.item_id WHERE c.is_test = tst AND c.shift_date BETWEEN p_from AND p_to));
END $$;

DO $$
DECLARE f record;
BEGIN
  FOR f IN SELECT p.oid::regprocedure AS sig FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname = 'public' AND p.proname LIKE 'cctv\_%' LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated', f.sig);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO service_role', f.sig);
  END LOOP;
END $$;
