-- 309d: incident email leaves out Camera / Action taken when they are blank (same text as 309b).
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
