-- 309b — CCTV page: every rule, permission and calculation. The app only displays and sends.
-- All functions: SECURITY DEFINER, fixed search_path, service role only.

-- ── Helpers ──────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.cctv_esc(t text) RETURNS text
LANGUAGE sql IMMUTABLE SET search_path = public AS $$
  SELECT replace(replace(replace(replace(coalesce(t,''),'&','&amp;'),'<','&lt;'),'>','&gt;'),'"','&quot;')
$$;

CREATE OR REPLACE FUNCTION public.cctv_pk(ts timestamptz) RETURNS text
LANGUAGE sql STABLE SET search_path = public AS $$
  SELECT to_char(ts AT TIME ZONE 'Asia/Karachi', 'DD/MM/YYYY HH24:MI')
$$;

CREATE OR REPLACE FUNCTION public.cctv_site_name(p_id uuid) RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT coalesce(l.name, c.test_name) FROM cctv_locations c LEFT JOIN admin_locations l ON l.id = c.location_id WHERE c.id = p_id
$$;

CREATE OR REPLACE FUNCTION public.cctv_cam_label(p_no int, p_name text) RETURNS text
LANGUAGE sql IMMUTABLE SET search_path = public AS $$
  SELECT 'CAM ' || p_no || CASE WHEN nullif(btrim(p_name),'') IS NULL THEN '' ELSE ' ' || btrim(p_name) END
$$;

-- Folder-it links only, https only.
CREATE OR REPLACE FUNCTION public.cctv_links(p jsonb) RETURNS text[]
LANGUAGE plpgsql IMMUTABLE SET search_path = public AS $$
DECLARE v text[] := '{}'; x text;
BEGIN
  IF p IS NULL OR jsonb_typeof(p) <> 'array' THEN RETURN v; END IF;
  FOR x IN SELECT btrim(e) FROM jsonb_array_elements_text(p) AS e LOOP
    CONTINUE WHEN x = '';
    IF x !~* '^https://([a-z0-9-]+\.)*folderit\.com/[^\s<>"]+$' THEN
      RAISE EXCEPTION 'Photo links must be Folder-it links starting with https://' USING ERRCODE = '22023';
    END IF;
    v := v || x;
  END LOOP;
  IF cardinality(v) > 10 THEN RAISE EXCEPTION 'Up to 10 photo links' USING ERRCODE = '22023'; END IF;
  RETURN v;
END $$;

-- ── Who can do what ──────────────────────────────────────────────
-- manager  : full page (CEO/Admin, CCTV managers, Head of Admin)
-- operator : CCTV team, shift check page
-- it       : IT department, faults only
-- Widget toggles cctv.view / cctv.entry / cctv.it win over these defaults. Mirrors app/lib/permissions.ts.
CREATE OR REPLACE FUNCTION public.cctv_access(p_email text) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE m record; w jsonb; adm boolean; mgr boolean; v boolean; e boolean; i boolean;
BEGIN
  SELECT id, name, email, role, department, coalesce(is_hod,false) AS is_hod INTO m
  FROM members WHERE lower(email) = lower(p_email) AND coalesce(is_active,true) LIMIT 1;
  IF NOT FOUND THEN RETURN jsonb_build_object('manager',false,'operator',false,'it',false); END IF;
  SELECT coalesce(jsonb_object_agg(widget_key, visible),'{}'::jsonb) INTO w
  FROM member_widget_overrides WHERE member_id = m.id AND widget_key IN ('cctv.view','cctv.entry','cctv.it');
  adm := m.role IN ('Admin','CEO') OR lower(m.email) IN ('khuram1901@gmail.com','k.saleem@unzegroup.com','kamran@unze.co.uk');
  mgr := m.role IN ('Manager','Director');
  v := coalesce((w->>'cctv.view')::boolean, adm OR (mgr AND m.department = 'CCTV and Surveillance') OR (mgr AND m.is_hod AND m.department = 'Admin'));
  e := coalesce((w->>'cctv.entry')::boolean, v OR m.department = 'CCTV and Surveillance');
  i := coalesce((w->>'cctv.it')::boolean, coalesce(m.department = 'IT', false));
  RETURN jsonb_build_object('member_id', m.id, 'name', m.name, 'manager', coalesce(v,false), 'operator', coalesce(e,false), 'it', coalesce(i,false),
                            'is_test', lower(m.email) LIKE 'test.%@unze.co.uk');
END $$;

CREATE OR REPLACE FUNCTION public.cctv_need(p_email text, p_roles text[]) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE a jsonb := cctv_access(p_email); r text;
BEGIN
  FOREACH r IN ARRAY p_roles LOOP IF (a->>r)::boolean THEN RETURN a; END IF; END LOOP;
  RAISE EXCEPTION 'Not authorised' USING ERRCODE = '42501';
END $$;

-- Test accounts only ever touch TEST sites; everyone else never sees them.
CREATE OR REPLACE FUNCTION public.cctv_site(p_acc jsonb, p_id uuid) RETURNS cctv_locations
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE l cctv_locations;
BEGIN
  SELECT * INTO l FROM cctv_locations WHERE id = p_id AND is_active AND is_test = (p_acc->>'is_test')::boolean;
  IF NOT FOUND THEN RAISE EXCEPTION 'Location not found' USING ERRCODE = '22023'; END IF;
  RETURN l;
END $$;

CREATE OR REPLACE FUNCTION public.cctv_shift_at(p_ts timestamptz, OUT d date, OUT s text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE c cctv_settings; pk timestamp := p_ts AT TIME ZONE 'Asia/Karachi';
BEGIN
  SELECT * INTO c FROM cctv_settings WHERE id = 1;
  IF pk::time >= c.evening_start THEN d := pk::date; s := 'Evening';
  ELSIF pk::time >= c.morning_start THEN d := pk::date; s := 'Morning';
  ELSE d := pk::date - 1; s := 'Evening'; END IF;
END $$;

-- ── Email outbox ─────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.cctv_people(p_kind text, p_group text) RETURNS TABLE(member_id uuid, email text, name text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT m.id, m.email, m.name FROM members m
  WHERE coalesce(m.is_active,true) AND coalesce(m.notify_email,true) AND lower(m.email) NOT LIKE 'test.%@unze.co.uk'
    AND CASE p_kind
      WHEN 'it'       THEN m.department = 'IT'
      WHEN 'cctv_mgr' THEN m.department = 'CCTV and Surveillance' AND m.role IN ('Manager','Director')
      ELSE EXISTS (SELECT 1 FROM cctv_routing r WHERE r.member_id = m.id AND r.kind = p_kind AND r.site_group = p_group) END
$$;

-- Queue one email per person, once per key. TEST sites go to Resend's test inbox, never to staff.
CREATE OR REPLACE FUNCTION public.cctv_queue(p_key text, p_kind text, p_kinds text[], p_group text, p_test boolean,
  p_subject text, p_heading text, p_body text, p_path text) RETURNS int
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE n int;
BEGIN
  IF p_test THEN
    INSERT INTO cctv_alerts (dedupe_key, kind, recipient_email, recipient_name, subject, heading, body, link_path, is_test)
    SELECT p_key, p_kind, 'delivered+cctv-' || replace(k,'_','-') || '@resend.dev', 'TEST ' || k, 'TEST ' || p_subject, p_heading, p_body, p_path, true
    FROM unnest(p_kinds) AS k ON CONFLICT (dedupe_key, recipient_email) DO NOTHING;
  ELSE
    INSERT INTO cctv_alerts (dedupe_key, kind, recipient_email, recipient_name, subject, heading, body, link_path)
    SELECT DISTINCT ON (lower(p.email)) p_key, p_kind, p.email, p.name, p_subject, p_heading, p_body,
      CASE WHEN (a.acc->>'manager')::boolean THEN p_path WHEN (a.acc->>'it')::boolean THEN '/cctv?tab=faults' ELSE '/welcome' END
    FROM unnest(p_kinds) AS k CROSS JOIN LATERAL cctv_people(k, p_group) AS p CROSS JOIN LATERAL (SELECT cctv_access(p.email) AS acc) AS a
    ON CONFLICT (dedupe_key, recipient_email) DO NOTHING;
  END IF;
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n;
END $$;

CREATE OR REPLACE FUNCTION public.cctv_fault_html(p_ids uuid[]) RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT '<ul>' || string_agg('<li><b>' || cctv_esc(coalesce(cctv_cam_label(c.cam_no,c.name),'Whole site')) || '</b>: ' || cctv_esc(f.fault_type)
    || ' (fault ' || f.fault_no || ', since ' || cctv_pk(f.opened_at) || ', reported by ' || cctv_esc(f.opened_by_name) || ')'
    || CASE WHEN f.details IS NULL THEN '' ELSE '<br>' || cctv_esc(f.details) END
    || CASE WHEN f.delay_reason IS NULL THEN '' ELSE '<br>IT says: ' || cctv_esc(f.delay_reason) || coalesce(', fix date ' || to_char(f.target_date,'DD/MM/YYYY'),'') END
    || coalesce((SELECT string_agg('<br><a href="' || cctv_esc(u) || '">Photo</a>','') FROM unnest(f.photo_links) AS u),'')
    || '</li>', '' ORDER BY f.camera_id IS NOT NULL, c.cam_no) || '</ul>'
  FROM cctv_faults f LEFT JOIN cctv_cameras c ON c.id = f.camera_id WHERE f.id = ANY(p_ids)
$$;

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
  PERFORM cctv_queue('incident:' || i.id, 'cctv_incident', CASE WHEN i.severity = 'Critical' THEN ARRAY['incident','ceo'] ELSE ARRAY['incident'] END,
    i.site_group, i.is_test, i.severity || ' incident at ' || i.site || ': ' || i.category, i.severity || ' incident at ' || cctv_esc(i.site), b, '/cctv?tab=incidents');
END $$;

-- ── Shift check page ─────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.cctv_check_home(p_email text) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE a jsonb := cctv_need(p_email, ARRAY['operator']); sh record;
BEGIN
  SELECT * INTO sh FROM cctv_shift_at(now());
  RETURN jsonb_build_object('access', a, 'shift_date', sh.d, 'shift', sh.s,
    'sites', (SELECT coalesce(jsonb_agg(jsonb_build_object('id', l.id, 'name', cctv_site_name(l.id),
        'cameras', (SELECT count(*) FROM cctv_cameras c WHERE c.cctv_location_id = l.id AND c.is_active),
        'open_faults', (SELECT count(*) FROM cctv_faults f WHERE f.cctv_location_id = l.id AND f.status = 'Open'),
        'to_confirm', (SELECT count(*) FROM cctv_faults f WHERE f.cctv_location_id = l.id AND f.status = 'Fixed'),
        'done_by', k.checked_by_name, 'done_at', k.created_at) ORDER BY l.sort_order), '[]'::jsonb)
      FROM cctv_locations l LEFT JOIN cctv_shift_checks k ON k.cctv_location_id = l.id AND k.shift_date = sh.d AND k.shift = sh.s
      WHERE l.is_active AND l.is_test = (a->>'is_test')::boolean));
END $$;

CREATE OR REPLACE FUNCTION public.cctv_check_form(p_email text, p_site uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE a jsonb := cctv_need(p_email, ARRAY['operator']); l cctv_locations := cctv_site(a, p_site); sh record;
BEGIN
  SELECT * INTO sh FROM cctv_shift_at(now());
  RETURN jsonb_build_object('id', l.id, 'name', cctv_site_name(l.id), 'shift_date', sh.d, 'shift', sh.s,
    'check', (SELECT jsonb_build_object('by', k.checked_by_name, 'at', k.created_at) FROM cctv_shift_checks k
              WHERE k.cctv_location_id = l.id AND k.shift_date = sh.d AND k.shift = sh.s),
    'site_fault', (SELECT jsonb_build_object('id', f.id, 'type', f.fault_type, 'status', f.status, 'since', f.opened_at, 'details', f.details, 'fix_note', f.fix_note)
                   FROM cctv_faults f WHERE f.cctv_location_id = l.id AND f.camera_id IS NULL AND f.status <> 'Closed'),
    'cameras', (SELECT coalesce(jsonb_agg(jsonb_build_object('id', c.id, 'no', c.cam_no, 'name', c.name, 'fault',
        CASE WHEN f.id IS NULL THEN NULL ELSE jsonb_build_object('id', f.id, 'type', f.fault_type, 'status', f.status, 'since', f.opened_at, 'details', f.details, 'fix_note', f.fix_note) END
      ) ORDER BY c.cam_no), '[]'::jsonb)
      FROM cctv_cameras c LEFT JOIN cctv_faults f ON f.camera_id = c.id AND f.status <> 'Closed' WHERE c.cctv_location_id = l.id AND c.is_active),
    'items', (SELECT coalesce(jsonb_agg(jsonb_build_object('id', i.id, 'no', i.item_no, 'question', i.question, 'good', i.good_answer, 'risk', i.risk, 'category', i.category,
        'open_issue', n.details, 'open_since', n.reported_at) ORDER BY i.item_no), '[]'::jsonb)
      FROM cctv_checklist_items i LEFT JOIN cctv_incidents n ON n.item_id = i.id AND n.cctv_location_id = l.id AND n.status <> 'Resolved'
      WHERE i.checklist_type = l.checklist_type AND i.is_active AND NOT i.is_auto));
END $$;

CREATE OR REPLACE FUNCTION public.cctv_submit_check(p_email text, p jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  a jsonb := cctv_need(p_email, ARRAY['operator']); l cctv_locations := cctv_site(a, (p->>'site')::uuid);
  who text := coalesce(a->>'name', p_email); site text := cctv_site_name(l.id);
  sh record; k cctv_shift_checks; is_new boolean := false; x jsonb; f cctv_faults; c cctv_cameras; it record;
  told uuid[] := '{}'; fid uuid; ans text; rem text; bad int := 0; inc uuid; site_down boolean;
BEGIN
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

  -- 4. Site checklist: once per shift, every question answered, every problem explained
  IF is_new THEN
    FOR it IN SELECT * FROM cctv_checklist_items WHERE checklist_type = l.checklist_type AND is_active AND NOT is_auto ORDER BY item_no LOOP
      SELECT e->>'answer', nullif(btrim(e->>'remarks'),'') INTO ans, rem
      FROM jsonb_array_elements(coalesce(p->'answers','[]'::jsonb)) AS e WHERE e->>'id' = it.id::text LIMIT 1;
      IF ans IS NULL OR ans NOT IN ('Yes','No','NA') THEN RAISE EXCEPTION 'Please answer: %', it.question USING ERRCODE = '22023'; END IF;
      IF ans <> 'NA' AND ans <> it.good_answer THEN
        IF rem IS NULL THEN RAISE EXCEPTION 'Please add a remark for: %', it.question USING ERRCODE = '22023'; END IF;
        bad := bad + 1;
        INSERT INTO cctv_shift_answers VALUES (k.id, it.id, ans, true, rem);
        -- Same problem still open from an earlier shift: count it again, do not raise a second incident.
        UPDATE cctv_incidents SET times_seen = times_seen + 1, last_seen_at = now()
        WHERE cctv_location_id = l.id AND item_id = it.id AND status <> 'Resolved';
        IF NOT FOUND THEN
          INSERT INTO cctv_incidents (cctv_location_id, item_id, category, severity, details, occurred_at, reported_by_name)
          VALUES (l.id, it.id, it.category, it.risk, it.question || ' ' || ans || '. ' || rem, now(), who) RETURNING id INTO inc;
          PERFORM cctv_alert_incident(inc);
        END IF;
      ELSE
        INSERT INTO cctv_shift_answers VALUES (k.id, it.id, ans, false, rem);
      END IF;
    END LOOP;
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
    exceptions    = CASE WHEN is_new THEN bad ELSE exceptions END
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

-- ── Faults ───────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.cctv_faults_list(p_email text, p_status text, p_site uuid, p_limit int DEFAULT 100, p_offset int DEFAULT 0) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE a jsonb := cctv_need(p_email, ARRAY['manager','it','operator']);
BEGIN
  RETURN (WITH base AS (
      SELECT f.*, l.sort_order, c.cam_no, c.name AS cam_name FROM cctv_faults f JOIN cctv_locations l ON l.id = f.cctv_location_id
      LEFT JOIN cctv_cameras c ON c.id = f.camera_id
      WHERE l.is_test = (a->>'is_test')::boolean AND (p_site IS NULL OR l.id = p_site)
    ), hit AS (
      SELECT * FROM base b WHERE CASE WHEN p_status = 'active' THEN b.status <> 'Closed' WHEN p_status = 'all' THEN true ELSE b.status = p_status END
    ), page AS (SELECT * FROM hit ORDER BY (status = 'Closed'), opened_at DESC, fault_no DESC LIMIT least(p_limit,500) OFFSET greatest(p_offset,0))
    SELECT jsonb_build_object('access', a, 'total', (SELECT count(*) FROM hit),
      'counts', jsonb_build_object('open', (SELECT count(*) FROM base WHERE status = 'Open'), 'fixed', (SELECT count(*) FROM base WHERE status = 'Fixed'),
        'over24', (SELECT count(*) FROM base WHERE status = 'Open' AND opened_at < now() - interval '24 hours')),
      'rows', coalesce((SELECT jsonb_agg(jsonb_build_object('id', q.id, 'no', q.fault_no, 'site', cctv_site_name(q.cctv_location_id),
          'camera', coalesce(cctv_cam_label(q.cam_no,q.cam_name),'Whole site'), 'type', q.fault_type, 'status', q.status, 'details', q.details, 'links', to_jsonb(q.photo_links),
          'opened_at', q.opened_at, 'opened_by', q.opened_by_name, 'step', q.step_reached,
          'hours', round((extract(epoch FROM coalesce(q.fixed_at, q.closed_at, now()) - q.opened_at)/3600)::numeric, 1),
          'delay_reason', q.delay_reason, 'target_date', q.target_date, 'fixed_at', q.fixed_at, 'fixed_by', q.fixed_by_name, 'fix_note', q.fix_note,
          'closed_at', q.closed_at, 'closed_by', q.closed_by_name, 'reopened', q.reopened_count,
          'events', (SELECT jsonb_agg(jsonb_build_object('event', e.event, 'note', e.note, 'by', e.by_name, 'at', e.created_at) ORDER BY e.id) FROM cctv_fault_events e WHERE e.fault_id = q.id))
        ORDER BY (q.status = 'Closed'), q.opened_at DESC, q.fault_no DESC) FROM page q), '[]'::jsonb)));
END $$;

CREATE OR REPLACE FUNCTION public.cctv_fault_action(p_email text, p_id uuid, p_action text, p jsonb DEFAULT '{}'::jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE a jsonb := cctv_need(p_email, ARRAY['manager','it','operator']); f cctv_faults; l cctv_locations; who text := coalesce(a->>'name', p_email);
  note text := nullif(btrim(p->>'note'),''); d date;
BEGIN
  SELECT * INTO f FROM cctv_faults WHERE id = p_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Fault not found' USING ERRCODE = '22023'; END IF;
  l := cctv_site(a, f.cctv_location_id);
  IF f.status = 'Closed' THEN RAISE EXCEPTION 'This fault is already closed' USING ERRCODE = '22023'; END IF;
  IF p_action IN ('fixed','delay') THEN
    IF NOT ((a->>'it')::boolean OR (a->>'manager')::boolean) THEN RAISE EXCEPTION 'Not authorised' USING ERRCODE = '42501'; END IF;
  ELSIF p_action IN ('confirm','still_broken') THEN
    IF NOT ((a->>'operator')::boolean OR (a->>'manager')::boolean) THEN RAISE EXCEPTION 'Only the CCTV team can confirm a camera is back' USING ERRCODE = '42501'; END IF;
  ELSE RAISE EXCEPTION 'Unknown action' USING ERRCODE = '22023'; END IF;

  IF p_action = 'fixed' THEN
    IF f.status <> 'Open' THEN RAISE EXCEPTION 'Already marked fixed' USING ERRCODE = '22023'; END IF;
    IF note IS NULL THEN RAISE EXCEPTION 'Please say what was done' USING ERRCODE = '22023'; END IF;
    UPDATE cctv_faults SET status = 'Fixed', fixed_at = now(), fixed_by_name = who, fix_note = note WHERE id = f.id;
    INSERT INTO cctv_fault_events (fault_id, event, note, by_name) VALUES (f.id, 'Marked fixed', note, who);
  ELSIF p_action = 'delay' THEN
    d := nullif(p->>'target_date','')::date;
    IF note IS NULL OR d IS NULL THEN RAISE EXCEPTION 'Please give a reason and a fix date' USING ERRCODE = '22023'; END IF;
    IF d < (now() AT TIME ZONE 'Asia/Karachi')::date THEN RAISE EXCEPTION 'The fix date cannot be in the past' USING ERRCODE = '22023'; END IF;
    UPDATE cctv_faults SET delay_reason = note, target_date = d WHERE id = f.id;
    INSERT INTO cctv_fault_events (fault_id, event, note, by_name) VALUES (f.id, 'Delay explained', note || ' (fix date ' || to_char(d,'DD/MM/YYYY') || ')', who);
  ELSIF p_action = 'confirm' THEN
    UPDATE cctv_faults SET status = 'Closed', closed_at = now(), closed_by_name = who, fixed_at = coalesce(fixed_at, now()), fixed_by_name = coalesce(fixed_by_name, who) WHERE id = f.id;
    INSERT INTO cctv_fault_events (fault_id, event, note, by_name) VALUES (f.id, 'Confirmed working', note, who);
  ELSE
    IF f.status <> 'Fixed' THEN RAISE EXCEPTION 'This fault is still open' USING ERRCODE = '22023'; END IF;
    UPDATE cctv_faults SET status = 'Open', fixed_at = NULL, fixed_by_name = NULL, reopened_count = reopened_count + 1 WHERE id = f.id;
    INSERT INTO cctv_fault_events (fault_id, event, note, by_name) VALUES (f.id, 'Still broken', note, who);
    PERFORM cctv_queue('fault_reopen:' || f.id || ':' || (f.reopened_count + 1), 'cctv_fault_open', ARRAY['it','cctv_mgr'], l.site_group, l.is_test,
      'CCTV fault still not fixed at ' || cctv_site_name(l.id), 'Still not working at ' || cctv_esc(cctv_site_name(l.id)), cctv_fault_html(ARRAY[f.id]), '/cctv?tab=faults');
  END IF;
  RETURN jsonb_build_object('ok', true);
END $$;

-- ── Incidents ────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.cctv_report_incident(p_email text, p jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE a jsonb := cctv_need(p_email, ARRAY['operator','manager']); l cctv_locations := cctv_site(a, (p->>'site')::uuid); i cctv_incidents; cam uuid := nullif(p->>'camera','')::uuid; ts timestamptz;
BEGIN
  ts := ((p->>'date') || ' ' || (p->>'time'))::timestamp AT TIME ZONE 'Asia/Karachi';
  IF ts IS NULL OR ts > now() + interval '5 minutes' THEN RAISE EXCEPTION 'The incident time cannot be in the future' USING ERRCODE = '22023'; END IF;
  IF ts < now() - interval '30 days' THEN RAISE EXCEPTION 'Incidents can be entered up to 30 days back' USING ERRCODE = '22023'; END IF;
  IF nullif(btrim(p->>'details'),'') IS NULL THEN RAISE EXCEPTION 'Please say what happened' USING ERRCODE = '22023'; END IF;
  IF NOT (coalesce(p->>'category','') = ANY (cctv_categories())) THEN RAISE EXCEPTION 'Choose the type of incident' USING ERRCODE = '22023'; END IF;
  IF coalesce(p->>'severity','') NOT IN ('Low','Medium','High','Critical') THEN RAISE EXCEPTION 'Choose how serious it is' USING ERRCODE = '22023'; END IF;
  IF cam IS NOT NULL AND NOT EXISTS (SELECT 1 FROM cctv_cameras WHERE id = cam AND cctv_location_id = l.id) THEN RAISE EXCEPTION 'Camera not found at this location' USING ERRCODE = '22023'; END IF;
  INSERT INTO cctv_incidents (cctv_location_id, camera_id, category, severity, details, action_taken, photo_links, occurred_at, reported_by_name)
  VALUES (l.id, cam, p->>'category', p->>'severity', btrim(p->>'details'), nullif(btrim(p->>'action_taken'),''), cctv_links(p->'links'), ts, coalesce(a->>'name', p_email)) RETURNING * INTO i;
  PERFORM cctv_alert_incident(i.id);
  RETURN jsonb_build_object('ok', true, 'no', i.incident_no);
END $$;

CREATE OR REPLACE FUNCTION public.cctv_categories() RETURNS text[]
LANGUAGE sql IMMUTABLE SET search_path = public AS $$
  SELECT ARRAY['Theft or intrusion','Unauthorised entry','Bags not checked','Material taken without issuance','Guard absent or no rounds','In-charge absent',
    'Attendance','SOP breach','Exit blocked','UPS or power','Internet down','Machinery or pole damage','Other']
$$;

CREATE OR REPLACE FUNCTION public.cctv_incidents_list(p_email text, p_status text, p_site uuid, p_limit int DEFAULT 100, p_offset int DEFAULT 0) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE a jsonb := cctv_need(p_email, ARRAY['manager']);
BEGIN
  RETURN (WITH base AS (
      SELECT i.*, c.cam_no, c.name AS cam_name FROM cctv_incidents i JOIN cctv_locations l ON l.id = i.cctv_location_id LEFT JOIN cctv_cameras c ON c.id = i.camera_id
      WHERE l.is_test = (a->>'is_test')::boolean AND (p_site IS NULL OR l.id = p_site)
        AND CASE WHEN p_status = 'active' THEN i.status <> 'Resolved' WHEN p_status = 'all' THEN true ELSE i.status = p_status END
    ), page AS (SELECT * FROM base ORDER BY (status = 'Resolved'), occurred_at DESC LIMIT least(p_limit,500) OFFSET greatest(p_offset,0))
    SELECT jsonb_build_object('total', (SELECT count(*) FROM base), 'rows', coalesce((SELECT jsonb_agg(jsonb_build_object('id', q.id, 'no', q.incident_no,
        'site', cctv_site_name(q.cctv_location_id), 'camera', cctv_cam_label(q.cam_no,q.cam_name), 'category', q.category, 'severity', q.severity, 'details', q.details,
        'action_taken', q.action_taken, 'links', to_jsonb(q.photo_links), 'occurred_at', q.occurred_at, 'reported_by', q.reported_by_name, 'times_seen', q.times_seen,
        'last_seen_at', q.last_seen_at, 'status', q.status, 'responsible', q.responsible, 'target_date', q.target_date, 'resolution_note', q.resolution_note,
        'resolved_at', q.resolved_at, 'resolved_by', q.resolved_by_name) ORDER BY (q.status = 'Resolved'), q.occurred_at DESC) FROM page q), '[]'::jsonb)));
END $$;

CREATE OR REPLACE FUNCTION public.cctv_incident_action(p_email text, p_id uuid, p jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE a jsonb := cctv_need(p_email, ARRAY['manager']); i cctv_incidents; s text := p->>'status'; n text := nullif(btrim(p->>'note'),'');
BEGIN
  SELECT * INTO i FROM cctv_incidents WHERE id = p_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Incident not found' USING ERRCODE = '22023'; END IF;
  PERFORM cctv_site(a, i.cctv_location_id);
  IF i.status = 'Resolved' THEN RAISE EXCEPTION 'This incident is already resolved' USING ERRCODE = '22023'; END IF;
  IF coalesce(s,'') NOT IN ('Pending','In Progress','Resolved') THEN RAISE EXCEPTION 'Choose a status' USING ERRCODE = '22023'; END IF;
  IF s = 'Resolved' AND n IS NULL THEN RAISE EXCEPTION 'Please say how it was resolved' USING ERRCODE = '22023'; END IF;
  UPDATE cctv_incidents SET status = s, responsible = nullif(btrim(p->>'responsible'),''), target_date = nullif(p->>'target_date','')::date,
    resolution_note = coalesce(n, resolution_note), resolved_at = CASE WHEN s = 'Resolved' THEN now() END,
    resolved_by_name = CASE WHEN s = 'Resolved' THEN coalesce(a->>'name', p_email) END
  WHERE id = i.id;
  RETURN jsonb_build_object('ok', true);
END $$;

-- ── Shift handover ───────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.cctv_handover_state(p_email text) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE a jsonb := cctv_need(p_email, ARRAY['operator','manager']); sh record; t boolean := (a->>'is_test')::boolean;
BEGIN
  SELECT * INTO sh FROM cctv_shift_at(now());
  RETURN jsonb_build_object('shift_date', sh.d, 'shift', sh.s, 'me', a->>'member_id',
    'faults', (SELECT coalesce(jsonb_agg(jsonb_build_object('site', cctv_site_name(f.cctv_location_id), 'camera', coalesce(cctv_cam_label(c.cam_no,c.name),'Whole site'),
        'type', f.fault_type, 'status', f.status, 'since', f.opened_at) ORDER BY l.sort_order, c.cam_no), '[]'::jsonb)
      FROM cctv_faults f JOIN cctv_locations l ON l.id = f.cctv_location_id LEFT JOIN cctv_cameras c ON c.id = f.camera_id WHERE f.status <> 'Closed' AND l.is_test = t),
    'incidents', (SELECT coalesce(jsonb_agg(jsonb_build_object('site', cctv_site_name(i.cctv_location_id), 'category', i.category, 'severity', i.severity, 'details', i.details, 'since', i.occurred_at)
        ORDER BY i.occurred_at DESC), '[]'::jsonb)
      FROM cctv_incidents i JOIN cctv_locations l ON l.id = i.cctv_location_id WHERE i.status <> 'Resolved' AND l.is_test = t),
    'recent', (SELECT coalesce(jsonb_agg(to_jsonb(h) - 'is_test' ORDER BY h.created_at DESC), '[]'::jsonb) FROM (SELECT * FROM cctv_handovers WHERE is_test = t ORDER BY created_at DESC LIMIT 30) AS h));
END $$;

CREATE OR REPLACE FUNCTION public.cctv_handover_save(p_email text, p jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE a jsonb := cctv_need(p_email, ARRAY['operator']); sh record; t boolean := (a->>'is_test')::boolean; h cctv_handovers; me uuid := (a->>'member_id')::uuid;
BEGIN
  IF p->>'action' = 'give' THEN
    SELECT * INTO sh FROM cctv_shift_at(now());
    INSERT INTO cctv_handovers (shift_date, shift, outgoing_id, outgoing_name, open_faults, open_incidents, remarks, is_test)
    VALUES (sh.d, sh.s, me, coalesce(a->>'name', p_email),
      (SELECT count(*) FROM cctv_faults f JOIN cctv_locations l ON l.id = f.cctv_location_id WHERE f.status <> 'Closed' AND l.is_test = t),
      (SELECT count(*) FROM cctv_incidents i JOIN cctv_locations l ON l.id = i.cctv_location_id WHERE i.status <> 'Resolved' AND l.is_test = t),
      nullif(btrim(p->>'remarks'),''), t)
    ON CONFLICT (shift_date, shift, is_test) DO NOTHING RETURNING * INTO h;
    IF h.id IS NULL THEN RAISE EXCEPTION 'This shift has already been handed over' USING ERRCODE = '22023'; END IF;
  ELSIF p->>'action' = 'accept' THEN
    SELECT * INTO h FROM cctv_handovers WHERE id = (p->>'id')::uuid AND is_test = t FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'Handover not found' USING ERRCODE = '22023'; END IF;
    IF h.accepted_at IS NOT NULL THEN RAISE EXCEPTION 'Already accepted' USING ERRCODE = '22023'; END IF;
    IF h.outgoing_id = me THEN RAISE EXCEPTION 'The incoming operator must accept the handover' USING ERRCODE = '22023'; END IF;
    UPDATE cctv_handovers SET incoming_id = me, incoming_name = coalesce(a->>'name', p_email), accepted_at = now() WHERE id = h.id;
  ELSE RAISE EXCEPTION 'Unknown action' USING ERRCODE = '22023'; END IF;
  RETURN jsonb_build_object('ok', true);
END $$;

-- ── Dashboard and reports (one call, all totals here) ────────────
CREATE OR REPLACE FUNCTION public.cctv_dashboard(p_email text, p_from date, p_to date, p_site uuid DEFAULT NULL) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE a jsonb := cctv_need(p_email, ARRAY['manager']); s cctv_settings; t0 timestamptz; t1 timestamptz; sh record;
BEGIN
  IF p_from IS NULL OR p_to IS NULL OR p_to < p_from OR p_to - p_from > 400 THEN RAISE EXCEPTION 'Choose a valid date range (up to 400 days)' USING ERRCODE = '22023'; END IF;
  SELECT * INTO s FROM cctv_settings WHERE id = 1;
  SELECT * INTO sh FROM cctv_shift_at(now());
  t0 := p_from::timestamp AT TIME ZONE 'Asia/Karachi'; t1 := (p_to + 1)::timestamp AT TIME ZONE 'Asia/Karachi';
  RETURN (WITH loc AS (
      SELECT l.id, l.sort_order, cctv_site_name(l.id) AS name FROM cctv_locations l
      WHERE l.is_active AND l.is_test = (a->>'is_test')::boolean AND (p_site IS NULL OR l.id = p_site)
    ), act AS (SELECT f.* FROM cctv_faults f JOIN loc ON loc.id = f.cctv_location_id WHERE f.status <> 'Closed'
    ), cam AS (
      SELECT c.id, c.cctv_location_id AS loc_id, c.cam_no, c.name,
        CASE WHEN EXISTS (SELECT 1 FROM act WHERE act.cctv_location_id = c.cctv_location_id AND act.camera_id IS NULL) THEN 'down'
             WHEN f.id IS NULL THEN 'ok' WHEN f.is_down THEN 'down' ELSE 'issue' END AS state,
        EXISTS (SELECT 1 FROM cctv_shift_checks k0 WHERE k0.cctv_location_id = c.cctv_location_id) AS seen
      FROM cctv_cameras c JOIN loc ON loc.id = c.cctv_location_id LEFT JOIN act f ON f.camera_id = c.id WHERE c.is_active
    ), chk AS (SELECT k.* FROM cctv_shift_checks k JOIN loc ON loc.id = k.cctv_location_id WHERE k.shift_date BETWEEN p_from AND p_to
    ), mis AS (SELECT m.* FROM cctv_missed_checks m JOIN loc ON loc.id = m.cctv_location_id WHERE m.shift_date BETWEEN p_from AND p_to
    ), flt AS (SELECT f.* FROM cctv_faults f JOIN loc ON loc.id = f.cctv_location_id WHERE f.opened_at >= t0 AND f.opened_at < t1
    ), inc AS (SELECT i.* FROM cctv_incidents i JOIN loc ON loc.id = i.cctv_location_id WHERE i.occurred_at >= t0 AND i.occurred_at < t1
    ), rep AS (
      SELECT f.camera_id, count(*) AS n, count(*) FILTER (WHERE f.opened_at > now() - make_interval(days => s.repeat_days)) AS recent,
        round((sum(extract(epoch FROM coalesce(f.closed_at, now()) - f.opened_at))/86400)::numeric, 1) AS days
      FROM flt f WHERE f.camera_id IS NOT NULL GROUP BY f.camera_id)
    SELECT jsonb_build_object('from', p_from, 'to', p_to, 'shift', sh.s, 'shift_date', sh.d,
      'repeat_rule', jsonb_build_object('faults', s.repeat_faults, 'days', s.repeat_days),
      'kpi', jsonb_build_object(
        'cameras', (SELECT count(*) FROM cam WHERE seen), 'unchecked', (SELECT count(*) FROM cam WHERE NOT seen), 'working', (SELECT count(*) FROM cam WHERE seen AND state <> 'down'), 'down', (SELECT count(*) FROM cam WHERE state = 'down'),
        'issue', (SELECT count(*) FROM cam WHERE state = 'issue'),
        'uptime', (SELECT round(100.0 * (sum(cameras_total) - sum(cameras_down)) / nullif(sum(cameras_total),0), 1) FROM chk),
        'open_faults', (SELECT count(*) FROM act WHERE status = 'Open'), 'to_confirm', (SELECT count(*) FROM act WHERE status = 'Fixed'),
        'over24', (SELECT count(*) FROM act WHERE status = 'Open' AND opened_at < now() - interval '24 hours'),
        'faults', (SELECT count(*) FROM flt), 'fix_hours', (SELECT round((avg(extract(epoch FROM fixed_at - opened_at))/3600)::numeric, 1) FROM flt WHERE fixed_at IS NOT NULL),
        'incidents', (SELECT count(*) FROM inc), 'serious', (SELECT count(*) FROM inc WHERE severity IN ('High','Critical')),
        'open_incidents', (SELECT count(*) FROM cctv_incidents i JOIN loc ON loc.id = i.cctv_location_id WHERE i.status <> 'Resolved'),
        'checks', (SELECT count(*) FROM chk), 'missed', (SELECT count(*) FROM mis)),
      'sites', (SELECT coalesce(jsonb_agg(jsonb_build_object('id', loc.id, 'name', loc.name,
          'total', (SELECT count(*) FROM cam WHERE cam.loc_id = loc.id), 'working', (SELECT count(*) FROM cam WHERE cam.loc_id = loc.id AND state <> 'down'),
          'uptime', (SELECT round(100.0 * (sum(chk.cameras_total) - sum(chk.cameras_down)) / nullif(sum(chk.cameras_total),0), 1) FROM chk WHERE chk.cctv_location_id = loc.id),
          'open_faults', (SELECT count(*) FROM act WHERE act.cctv_location_id = loc.id), 'faults', (SELECT count(*) FROM flt WHERE flt.cctv_location_id = loc.id),
          'fix_hours', (SELECT round((avg(extract(epoch FROM flt.fixed_at - flt.opened_at))/3600)::numeric, 1) FROM flt WHERE flt.cctv_location_id = loc.id AND flt.fixed_at IS NOT NULL),
          'incidents', (SELECT count(*) FROM inc WHERE inc.cctv_location_id = loc.id), 'serious', (SELECT count(*) FROM inc WHERE inc.cctv_location_id = loc.id AND inc.severity IN ('High','Critical')),
          'checks', (SELECT count(*) FROM chk WHERE chk.cctv_location_id = loc.id), 'missed', (SELECT count(*) FROM mis WHERE mis.cctv_location_id = loc.id),
          'last_at', lk.created_at, 'last_by', lk.checked_by_name, 'done_now', coalesce(lk.shift_date = sh.d AND lk.shift = sh.s, false),
          'cams', (SELECT coalesce(jsonb_agg(jsonb_build_object('no', cam.cam_no, 'label', cctv_cam_label(cam.cam_no,cam.name), 'state', cam.state) ORDER BY cam.cam_no),'[]'::jsonb) FROM cam WHERE cam.loc_id = loc.id)
        ) ORDER BY loc.sort_order), '[]'::jsonb)
        FROM loc LEFT JOIN LATERAL (SELECT k.created_at, k.checked_by_name, k.shift_date, k.shift FROM cctv_shift_checks k WHERE k.cctv_location_id = loc.id ORDER BY k.created_at DESC LIMIT 1) AS lk ON true),
      'active', (SELECT coalesce(jsonb_agg(z.j ORDER BY z.opened_at), '[]'::jsonb) FROM (SELECT act.opened_at, jsonb_build_object('site', loc.name,
          'camera', coalesce((SELECT cctv_cam_label(c.cam_no,c.name) FROM cctv_cameras c WHERE c.id = act.camera_id),'Whole site'), 'type', act.fault_type, 'status', act.status, 'step', act.step_reached,
          'hours', round((extract(epoch FROM now() - act.opened_at)/3600)::numeric,1)) AS j FROM act JOIN loc ON loc.id = act.cctv_location_id ORDER BY act.opened_at LIMIT 8) AS z),
      'repeat', (SELECT coalesce(jsonb_agg(z.j ORDER BY z.n DESC, z.days DESC), '[]'::jsonb) FROM (SELECT rep.n, rep.days, jsonb_build_object('site', loc.name, 'camera', cctv_cam_label(c.cam_no,c.name),
          'faults', rep.n, 'days', rep.days, 'flag', rep.recent >= s.repeat_faults, 'pct', round(100.0 * rep.n / max(rep.n) OVER ())) AS j
          FROM rep JOIN cctv_cameras c ON c.id = rep.camera_id JOIN loc ON loc.id = c.cctv_location_id ORDER BY rep.n DESC, rep.days DESC LIMIT 10) AS z),
      'fault_types', (SELECT coalesce(jsonb_agg(jsonb_build_object('name', z.fault_type, 'n', z.n, 'pct', round(100.0*z.n/z.mx)) ORDER BY z.n DESC), '[]'::jsonb)
          FROM (SELECT fault_type, count(*) AS n, max(count(*)) OVER () AS mx FROM flt GROUP BY fault_type) AS z),
      'categories', (SELECT coalesce(jsonb_agg(jsonb_build_object('name', z.category, 'n', z.n, 'serious', z.sr, 'pct', round(100.0*z.n/z.mx)) ORDER BY z.n DESC), '[]'::jsonb)
          FROM (SELECT category, count(*) AS n, count(*) FILTER (WHERE severity IN ('High','Critical')) AS sr, max(count(*)) OVER () AS mx FROM inc GROUP BY category) AS z),
      'standing', (SELECT coalesce(jsonb_agg(z.j ORDER BY z.times_seen DESC), '[]'::jsonb) FROM (SELECT i.times_seen, jsonb_build_object('site', loc.name, 'details', i.details, 'severity', i.severity,
          'times', i.times_seen, 'since', i.occurred_at) AS j FROM cctv_incidents i JOIN loc ON loc.id = i.cctv_location_id WHERE i.status <> 'Resolved' AND i.times_seen > 1 ORDER BY i.times_seen DESC LIMIT 8) AS z),
      'trend', (SELECT coalesce(jsonb_agg(jsonb_build_object('week', w.d::date,
            'uptime', (SELECT round(100.0*(sum(cameras_total)-sum(cameras_down))/nullif(sum(cameras_total),0),1) FROM chk WHERE shift_date >= w.d::date AND shift_date < w.d::date + 7),
            'faults', (SELECT count(*) FROM flt WHERE (opened_at AT TIME ZONE 'Asia/Karachi')::date >= w.d::date AND (opened_at AT TIME ZONE 'Asia/Karachi')::date < w.d::date + 7),
            'incidents', (SELECT count(*) FROM inc WHERE (occurred_at AT TIME ZONE 'Asia/Karachi')::date >= w.d::date AND (occurred_at AT TIME ZONE 'Asia/Karachi')::date < w.d::date + 7)) ORDER BY w.d), '[]'::jsonb)
          FROM generate_series(date_trunc('week', p_from::timestamp), p_to::timestamp, interval '7 days') AS w(d)),
      'operators', (SELECT coalesce(jsonb_agg(jsonb_build_object('name', z.checked_by_name, 'checks', z.n) ORDER BY z.n DESC), '[]'::jsonb)
          FROM (SELECT checked_by_name, count(*) AS n FROM chk GROUP BY checked_by_name) AS z)));
END $$;

CREATE OR REPLACE FUNCTION public.cctv_checks_list(p_email text, p_from date, p_to date, p_site uuid DEFAULT NULL) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE a jsonb := cctv_need(p_email, ARRAY['manager']);
BEGIN
  IF p_from IS NULL OR p_to IS NULL OR p_to < p_from OR p_to - p_from > 62 THEN RAISE EXCEPTION 'Choose up to 62 days' USING ERRCODE = '22023'; END IF;
  RETURN (SELECT coalesce(jsonb_agg(z.j ORDER BY z.d DESC, z.s, z.o), '[]'::jsonb) FROM (
    SELECT k.shift_date AS d, k.shift AS s, l.sort_order AS o, jsonb_build_object('site', cctv_site_name(l.id), 'date', k.shift_date, 'shift', k.shift, 'by', k.checked_by_name, 'at', k.created_at,
      'total', k.cameras_total, 'down', k.cameras_down, 'issue', k.cameras_issue, 'backup_days', k.backup_days, 'remarks', k.remarks, 'missed', false,
      'exceptions', (SELECT coalesce(jsonb_agg(jsonb_build_object('q', i.question, 'a', n.answer, 'r', n.remarks) ORDER BY i.item_no),'[]'::jsonb)
                     FROM cctv_shift_answers n JOIN cctv_checklist_items i ON i.id = n.item_id WHERE n.check_id = k.id AND n.is_exception)) AS j
    FROM cctv_shift_checks k JOIN cctv_locations l ON l.id = k.cctv_location_id
    WHERE k.shift_date BETWEEN p_from AND p_to AND l.is_test = (a->>'is_test')::boolean AND (p_site IS NULL OR l.id = p_site)
    UNION ALL
    SELECT m.shift_date, m.shift, l.sort_order, jsonb_build_object('site', cctv_site_name(l.id), 'date', m.shift_date, 'shift', m.shift, 'missed', true, 'exceptions', '[]'::jsonb)
    FROM cctv_missed_checks m JOIN cctv_locations l ON l.id = m.cctv_location_id
    WHERE m.shift_date BETWEEN p_from AND p_to AND l.is_test = (a->>'is_test')::boolean AND (p_site IS NULL OR l.id = p_site)) AS z);
END $$;

-- ── Cameras and settings ─────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.cctv_setup(p_email text) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE a jsonb := cctv_need(p_email, ARRAY['manager']);
BEGIN
  RETURN jsonb_build_object(
    'settings', (SELECT jsonb_build_object('morning_start', to_char(morning_start,'HH24:MI'), 'evening_start', to_char(evening_start,'HH24:MI'), 'step1_hours', step1_hours, 'step2_hours', step2_hours,
        'step3_hours', step3_hours, 'step4_hours', step4_hours, 'repeat_faults', repeat_faults, 'repeat_days', repeat_days) FROM cctv_settings WHERE id = 1),
    'sites', (SELECT coalesce(jsonb_agg(jsonb_build_object('id', l.id, 'name', cctv_site_name(l.id), 'group', l.site_group,
        'cameras', (SELECT coalesce(jsonb_agg(jsonb_build_object('id', c.id, 'no', c.cam_no, 'name', c.name, 'active', c.is_active) ORDER BY c.cam_no),'[]'::jsonb) FROM cctv_cameras c WHERE c.cctv_location_id = l.id))
        ORDER BY l.sort_order), '[]'::jsonb) FROM cctv_locations l WHERE l.is_active AND l.is_test = (a->>'is_test')::boolean),
    'available', CASE WHEN (a->>'is_test')::boolean THEN '[]'::jsonb ELSE (SELECT coalesce(jsonb_agg(jsonb_build_object('id', al.id, 'name', al.name || ' (' || al.entity || ')', 'type', al.location_type) ORDER BY al.name),'[]'::jsonb)
        FROM admin_locations al WHERE al.is_active AND NOT EXISTS (SELECT 1 FROM cctv_locations l WHERE l.location_id = al.id)) END,
    'told', (SELECT coalesce(jsonb_agg(jsonb_build_object('group', g.g, 'first', (SELECT string_agg(DISTINCT p.name, ', ') FROM unnest(ARRAY['it','cctv_mgr']) AS k CROSS JOIN LATERAL cctv_people(k, g.g) AS p),
        'site_head', (SELECT string_agg(p.name, ', ') FROM cctv_people('site_head', g.g) AS p), 'ceo', (SELECT string_agg(p.name, ', ') FROM cctv_people('ceo', g.g) AS p),
        'incident', (SELECT string_agg(p.name, ', ') FROM cctv_people('incident', g.g) AS p)) ORDER BY g.o), '[]'::jsonb)
        FROM (VALUES ('office',1),('plant',2),('restaurant',3),('retail',4)) AS g(g,o)));
END $$;

CREATE OR REPLACE FUNCTION public.cctv_setup_save(p_email text, p jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE a jsonb := cctv_need(p_email, ARRAY['manager']); l cctv_locations; al admin_locations; c cctv_cameras; n int; nm text;
BEGIN
  IF p->>'action' = 'rename' THEN
    SELECT * INTO c FROM cctv_cameras WHERE id = (p->>'id')::uuid;
    IF NOT FOUND THEN RAISE EXCEPTION 'Camera not found' USING ERRCODE = '22023'; END IF;
    PERFORM cctv_site(a, c.cctv_location_id);
    nm := nullif(btrim(p->>'name'),'');
    IF length(nm) > 60 THEN RAISE EXCEPTION 'Keep the name under 60 characters' USING ERRCODE = '22023'; END IF;
    UPDATE cctv_cameras SET name = nm, updated_at = now(), updated_by = lower(p_email) WHERE id = c.id;
  ELSIF p->>'action' = 'active' THEN
    SELECT * INTO c FROM cctv_cameras WHERE id = (p->>'id')::uuid;
    IF NOT FOUND THEN RAISE EXCEPTION 'Camera not found' USING ERRCODE = '22023'; END IF;
    PERFORM cctv_site(a, c.cctv_location_id);
    IF NOT (p->>'active')::boolean AND EXISTS (SELECT 1 FROM cctv_faults WHERE camera_id = c.id AND status <> 'Closed') THEN
      RAISE EXCEPTION 'Close the open fault on this camera first' USING ERRCODE = '22023'; END IF;
    UPDATE cctv_cameras SET is_active = (p->>'active')::boolean, updated_at = now(), updated_by = lower(p_email) WHERE id = c.id;
  ELSIF p->>'action' = 'add_camera' THEN
    l := cctv_site(a, (p->>'site')::uuid);
    INSERT INTO cctv_cameras (cctv_location_id, cam_no, name, updated_by)
    VALUES (l.id, (SELECT coalesce(max(cam_no),0) + 1 FROM cctv_cameras WHERE cctv_location_id = l.id), nullif(btrim(p->>'name'),''), lower(p_email));
  ELSIF p->>'action' = 'add_site' THEN
    IF (a->>'is_test')::boolean THEN RAISE EXCEPTION 'Not authorised' USING ERRCODE = '42501'; END IF;
    n := (p->>'cameras')::int;
    IF n IS NULL OR n < 1 OR n > 200 THEN RAISE EXCEPTION 'Cameras must be between 1 and 200' USING ERRCODE = '22023'; END IF;
    SELECT * INTO al FROM admin_locations WHERE id = (p->>'location')::uuid AND is_active;
    IF NOT FOUND THEN RAISE EXCEPTION 'Location not found' USING ERRCODE = '22023'; END IF;
    INSERT INTO cctv_locations (location_id, site_group, checklist_type, sort_order)
    VALUES (al.id, CASE al.location_type WHEN 'plant' THEN 'plant' WHEN 'restaurant' THEN 'restaurant' WHEN 'retail' THEN 'retail'
                     ELSE CASE WHEN al.entity IN ('Baranh','HD') THEN 'restaurant' ELSE 'office' END END,
            CASE WHEN al.location_type = 'plant' THEN 'plant' ELSE 'office' END, (SELECT coalesce(max(sort_order),0) + 1 FROM cctv_locations WHERE NOT is_test))
    RETURNING * INTO l;
    INSERT INTO cctv_cameras (cctv_location_id, cam_no, updated_by) SELECT l.id, g, lower(p_email) FROM generate_series(1, n) AS g;
  ELSIF p->>'action' = 'settings' THEN
    IF (a->>'is_test')::boolean THEN RAISE EXCEPTION 'Not authorised' USING ERRCODE = '42501'; END IF;
    BEGIN
      UPDATE cctv_settings SET morning_start = (p->>'morning_start')::time, evening_start = (p->>'evening_start')::time, step1_hours = (p->>'step1_hours')::int, step2_hours = (p->>'step2_hours')::int,
        step3_hours = (p->>'step3_hours')::int, step4_hours = (p->>'step4_hours')::int, repeat_faults = (p->>'repeat_faults')::int, repeat_days = (p->>'repeat_days')::int, updated_at = now(), updated_by = lower(p_email) WHERE id = 1;
    EXCEPTION WHEN check_violation THEN RAISE EXCEPTION 'Morning must start before evening, and each escalation must be later than the one before' USING ERRCODE = '22023'; END;
  ELSE RAISE EXCEPTION 'Unknown action' USING ERRCODE = '22023'; END IF;
  RETURN jsonb_build_object('ok', true);
END $$;

-- ── Automatic rules, every 15 minutes ────────────────────────────
CREATE OR REPLACE FUNCTION public.cctv_run_rules(p_now timestamptz DEFAULT now()) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE s cctv_settings; st int; hrs int; r record; kinds text[]; sh record; prev_end timestamptz; prv record; d date := (p_now AT TIME ZONE 'Asia/Karachi')::date; esc int := 0; missed int := 0; summ int := 0;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtext('cctv_run_rules'));
  SELECT * INTO s FROM cctv_settings WHERE id = 1;

  -- 1. Escalation: 6h reminder, 12h site head, 24h urgent, 48h CEO. Stops while a fault is marked fixed.
  FOR st IN 1..4 LOOP
    hrs := CASE st WHEN 1 THEN s.step1_hours WHEN 2 THEN s.step2_hours WHEN 3 THEN s.step3_hours ELSE s.step4_hours END;
    kinds := CASE st WHEN 1 THEN ARRAY['it','cctv_mgr'] WHEN 4 THEN ARRAY['ceo'] ELSE ARRAY['it','cctv_mgr','site_head'] END;
    FOR r IN SELECT l.id, l.site_group, l.is_test, cctv_site_name(l.id) AS site, array_agg(f.id) AS ids
             FROM cctv_faults f JOIN cctv_locations l ON l.id = f.cctv_location_id
             WHERE f.status = 'Open' AND f.step_reached < st AND f.opened_at <= p_now - make_interval(hours => hrs) GROUP BY l.id LOOP
      PERFORM cctv_queue('fault_step' || st || ':' || md5(r.ids::text), 'cctv_escalation', kinds, r.site_group, r.is_test,
        CASE st WHEN 1 THEN 'Reminder: ' WHEN 2 THEN 'Escalation: ' WHEN 3 THEN 'URGENT: ' ELSE 'CEO escalation: ' END || cardinality(r.ids) || CASE WHEN cardinality(r.ids) = 1 THEN ' CCTV fault' ELSE ' CCTV faults' END
          || ' not fixed after ' || hrs || ' hours at ' || r.site,
        'CCTV not fixed after ' || hrs || ' hours at ' || cctv_esc(r.site),
        cctv_fault_html(r.ids) || CASE st WHEN 3 THEN '<p>IT: please enter the reason for the delay and a fix date on the CCTV page today.</p>'
          WHEN 4 THEN '<p>IT, the CCTV managers and the site head have already been told at ' || s.step1_hours || ', ' || s.step2_hours || ' and ' || s.step3_hours || ' hours.</p>' ELSE '<p>If it is not fixed it goes up to the next level.</p>' END,
        '/cctv?tab=faults');
      UPDATE cctv_faults SET step_reached = st WHERE id = ANY(r.ids);
      INSERT INTO cctv_fault_events (fault_id, event, by_name) SELECT u, 'Escalated at ' || hrs || ' hours', 'Automatic' FROM unnest(r.ids) AS u;
      esc := esc + cardinality(r.ids);
    END LOOP;
  END LOOP;

  -- 2. Missed checks: the shift that just ended. A site only counts once its first check has been done.
  SELECT * INTO sh FROM cctv_shift_at(p_now);
  prev_end := (sh.d + CASE WHEN sh.s = 'Morning' THEN s.morning_start ELSE s.evening_start END) AT TIME ZONE 'Asia/Karachi';
  SELECT * INTO prv FROM cctv_shift_at(prev_end - interval '1 minute');
  FOR r IN WITH gone AS (
      INSERT INTO cctv_missed_checks (cctv_location_id, shift_date, shift)
      SELECT l.id, prv.d, prv.s FROM cctv_locations l
      WHERE l.is_active AND EXISTS (SELECT 1 FROM cctv_shift_checks k WHERE k.cctv_location_id = l.id AND k.created_at < prev_end)
        AND NOT EXISTS (SELECT 1 FROM cctv_shift_checks k WHERE k.cctv_location_id = l.id AND k.shift_date = prv.d AND k.shift = prv.s)
      ON CONFLICT DO NOTHING RETURNING cctv_location_id)
    SELECT l.is_test, count(*) AS n, string_agg('<li>' || cctv_esc(cctv_site_name(l.id)) || '</li>', '' ORDER BY l.sort_order) AS li FROM gone JOIN cctv_locations l ON l.id = gone.cctv_location_id GROUP BY l.is_test LOOP
    PERFORM cctv_queue('missed:' || prv.d || ':' || prv.s, 'cctv_missed_check', ARRAY['cctv_mgr'], 'office', r.is_test,
      'CCTV check missed: ' || prv.s || ' shift ' || to_char(prv.d,'DD/MM/YYYY') || ' (' || r.n || ')', 'CCTV shift check not done',
      '<p>No check was entered for the ' || lower(prv.s) || ' shift on ' || to_char(prv.d,'DD/MM/YYYY') || ' at:</p><ul>' || r.li || '</ul>', '/cctv?tab=checks');
    missed := missed + r.n;
  END LOOP;

  -- 3. 9am summary of Low and Medium incidents reported since the last one (High and Critical were sent at once)
  IF (p_now AT TIME ZONE 'Asia/Karachi')::time >= time '09:00' AND s.last_summary_on IS DISTINCT FROM d THEN
    FOR r IN SELECT l.site_group, l.is_test, count(*) AS n, string_agg('<li><b>' || cctv_esc(cctv_site_name(l.id)) || '</b> · ' || cctv_esc(i.category) || ' · ' || i.severity || ' · ' || cctv_pk(i.occurred_at)
                 || '<br>' || cctv_esc(i.details) || '</li>', '' ORDER BY l.sort_order, i.occurred_at) AS li
             FROM cctv_incidents i JOIN cctv_locations l ON l.id = i.cctv_location_id
             WHERE i.severity IN ('Low','Medium') AND i.summarised_at IS NULL AND i.reported_at <= p_now
             GROUP BY l.site_group, l.is_test LOOP
      PERFORM cctv_queue('summary:' || d || ':' || r.site_group, 'cctv_daily_summary', ARRAY['incident'], r.site_group, r.is_test,
        'CCTV daily summary ' || to_char(d,'DD/MM/YYYY') || ' (' || r.site_group || '): ' || r.n || CASE WHEN r.n = 1 THEN ' incident' ELSE ' incidents' END, 'CCTV incidents since yesterday', '<ul>' || r.li || '</ul>', '/cctv?tab=incidents');
      summ := summ + 1;
    END LOOP;
    UPDATE cctv_incidents SET summarised_at = p_now WHERE summarised_at IS NULL AND severity IN ('Low','Medium') AND reported_at <= p_now;
    UPDATE cctv_settings SET last_summary_on = d WHERE id = 1;
  END IF;
  RETURN jsonb_build_object('escalated', esc, 'missed', missed, 'summaries', summ);
END $$;

-- The app claims waiting emails, sends them, and reports back. Three tries, then failed.
CREATE OR REPLACE FUNCTION public.cctv_alerts_claim(p_limit int DEFAULT 40) RETURNS SETOF cctv_alerts
LANGUAGE sql SECURITY DEFINER SET search_path = public AS $$
  UPDATE cctv_alerts SET status = 'sending', attempts = attempts + 1, claimed_at = now()
  WHERE id IN (SELECT q.id FROM cctv_alerts q WHERE q.status = 'pending' OR (q.status = 'sending' AND q.claimed_at < now() - interval '10 minutes') ORDER BY q.id LIMIT p_limit FOR UPDATE SKIP LOCKED)
  RETURNING *
$$;

CREATE OR REPLACE FUNCTION public.cctv_alert_done(p_id bigint, p_ok boolean, p_error text DEFAULT NULL) RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path = public AS $$
  UPDATE cctv_alerts SET status = CASE WHEN p_ok THEN 'sent' WHEN attempts >= 3 THEN 'failed' ELSE 'pending' END,
    sent_at = CASE WHEN p_ok THEN now() END, last_error = CASE WHEN p_ok THEN NULL ELSE left(p_error,500) END WHERE id = p_id
$$;

DO $$
DECLARE f record;
BEGIN
  FOR f IN SELECT p.oid::regprocedure AS sig FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname = 'public' AND p.proname LIKE 'cctv\_%' LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated', f.sig);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO service_role', f.sig);
  END LOOP;
END $$;
