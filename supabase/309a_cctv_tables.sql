-- 309a — CCTV page: tables, security and starting data.
-- Approved by Khuram 26/12/2026. Rules: docs/cctv/DECISIONS.md.
-- Every table: RLS on, NO policies, so only the server (service role) can read or write.
-- All access goes through the cctv_* functions in 309b.

-- ── Baranh Head Office is a new location (approved 26/12/2026) ──
INSERT INTO public.admin_locations (name, entity, location_type, province, company_id)
SELECT 'Baranh Head Office', 'Baranh', 'office', 'Punjab', c.id
FROM public.companies c
WHERE c.name = 'Baranh'
  AND NOT EXISTS (SELECT 1 FROM public.admin_locations l WHERE l.name = 'Baranh Head Office');

CREATE TABLE IF NOT EXISTS public.cctv_settings (
  id               int PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  morning_start    time NOT NULL DEFAULT '08:00',
  evening_start    time NOT NULL DEFAULT '20:00',
  step1_hours      int  NOT NULL DEFAULT 6,
  step2_hours      int  NOT NULL DEFAULT 12,
  step3_hours      int  NOT NULL DEFAULT 24,
  step4_hours      int  NOT NULL DEFAULT 48,
  repeat_faults    int  NOT NULL DEFAULT 3,
  repeat_days      int  NOT NULL DEFAULT 30,
  last_summary_on  date,
  updated_at       timestamptz NOT NULL DEFAULT now(),
  updated_by       text,
  CHECK (morning_start < evening_start),
  CHECK (step1_hours > 0 AND step1_hours < step2_hours AND step2_hours < step3_hours AND step3_hours < step4_hours)
);
INSERT INTO public.cctv_settings (id) VALUES (1) ON CONFLICT DO NOTHING;

CREATE TABLE IF NOT EXISTS public.cctv_locations (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  location_id    uuid UNIQUE REFERENCES public.admin_locations(id) ON DELETE RESTRICT,
  test_name      text,
  site_group     text NOT NULL CHECK (site_group IN ('plant','office','restaurant','retail')),
  checklist_type text NOT NULL CHECK (checklist_type IN ('plant','meter','office')),
  sort_order     int  NOT NULL DEFAULT 100,
  is_active      boolean NOT NULL DEFAULT true,
  is_test        boolean NOT NULL DEFAULT false,
  created_at     timestamptz NOT NULL DEFAULT now(),
  CHECK (location_id IS NOT NULL OR (is_test AND test_name IS NOT NULL))
);

CREATE TABLE IF NOT EXISTS public.cctv_cameras (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  cctv_location_id uuid NOT NULL REFERENCES public.cctv_locations(id) ON DELETE CASCADE,
  cam_no           int  NOT NULL CHECK (cam_no > 0),
  name             text,
  is_active        boolean NOT NULL DEFAULT true,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  updated_by       text,
  UNIQUE (cctv_location_id, cam_no)
);

-- Who is told. IT staff and CCTV managers are read live from Members, so joiners and leavers are automatic.
CREATE TABLE IF NOT EXISTS public.cctv_routing (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  kind       text NOT NULL CHECK (kind IN ('site_head','ceo','incident')),
  site_group text NOT NULL CHECK (site_group IN ('plant','office','restaurant','retail')),
  member_id  uuid NOT NULL REFERENCES public.members(id) ON DELETE CASCADE,
  UNIQUE (kind, site_group, member_id)
);

CREATE TABLE IF NOT EXISTS public.cctv_checklist_items (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  checklist_type text NOT NULL CHECK (checklist_type IN ('plant','meter','office')),
  item_no        int  NOT NULL,
  question       text NOT NULL,
  good_answer    text NOT NULL DEFAULT 'Yes' CHECK (good_answer IN ('Yes','No')),
  category       text NOT NULL,
  risk           text NOT NULL CHECK (risk IN ('Low','Medium','High','Critical')),
  is_auto        boolean NOT NULL DEFAULT false, -- answered by the app from the camera check
  is_active      boolean NOT NULL DEFAULT true,
  UNIQUE (checklist_type, item_no)
);

CREATE TABLE IF NOT EXISTS public.cctv_shift_checks (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  cctv_location_id uuid NOT NULL REFERENCES public.cctv_locations(id) ON DELETE CASCADE,
  shift_date       date NOT NULL,
  shift            text NOT NULL CHECK (shift IN ('Morning','Evening')),
  checked_by       uuid REFERENCES public.members(id) ON DELETE SET NULL,
  checked_by_name  text NOT NULL,
  backup_days      int CHECK (backup_days BETWEEN 0 AND 3650),
  cameras_total    int NOT NULL DEFAULT 0,
  cameras_down     int NOT NULL DEFAULT 0,
  cameras_issue    int NOT NULL DEFAULT 0,
  exceptions       int NOT NULL DEFAULT 0,
  remarks          text,
  created_at       timestamptz NOT NULL DEFAULT now(),
  UNIQUE (cctv_location_id, shift_date, shift)
);

CREATE TABLE IF NOT EXISTS public.cctv_missed_checks (
  cctv_location_id uuid NOT NULL REFERENCES public.cctv_locations(id) ON DELETE CASCADE,
  shift_date       date NOT NULL,
  shift            text NOT NULL,
  created_at       timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (cctv_location_id, shift_date, shift)
);

CREATE TABLE IF NOT EXISTS public.cctv_shift_answers (
  check_id     uuid NOT NULL REFERENCES public.cctv_shift_checks(id) ON DELETE CASCADE,
  item_id      uuid NOT NULL REFERENCES public.cctv_checklist_items(id) ON DELETE RESTRICT,
  answer       text NOT NULL CHECK (answer IN ('Yes','No','NA')),
  is_exception boolean NOT NULL DEFAULT false,
  remarks      text,
  PRIMARY KEY (check_id, item_id)
);

CREATE SEQUENCE IF NOT EXISTS public.cctv_fault_no_seq;
CREATE TABLE IF NOT EXISTS public.cctv_faults (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  fault_no         int NOT NULL DEFAULT nextval('public.cctv_fault_no_seq'),
  cctv_location_id uuid NOT NULL REFERENCES public.cctv_locations(id) ON DELETE CASCADE,
  camera_id        uuid REFERENCES public.cctv_cameras(id) ON DELETE CASCADE, -- null = whole site
  fault_type       text NOT NULL CHECK (fault_type IN
    ('Not working','Not recording','Bad angle or view','Wrong time or date','Whole site offline','Recorder (DVR/NVR) failure')),
  is_down          boolean NOT NULL GENERATED ALWAYS AS (fault_type NOT IN ('Bad angle or view','Wrong time or date')) STORED,
  details          text,
  photo_links      text[] NOT NULL DEFAULT '{}',
  status           text NOT NULL DEFAULT 'Open' CHECK (status IN ('Open','Fixed','Closed')),
  opened_at        timestamptz NOT NULL DEFAULT now(),
  opened_by_name   text NOT NULL,
  step_reached     int NOT NULL DEFAULT 0,
  delay_reason     text,
  target_date      date,
  fixed_at         timestamptz,
  fixed_by_name    text,
  fix_note         text,
  closed_at        timestamptz,
  closed_by_name   text,
  reopened_count   int NOT NULL DEFAULT 0,
  CHECK ((camera_id IS NULL) = (fault_type IN ('Whole site offline','Recorder (DVR/NVR) failure')))
);
CREATE UNIQUE INDEX IF NOT EXISTS cctv_faults_one_open_per_camera ON public.cctv_faults (camera_id) WHERE status <> 'Closed' AND camera_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS cctv_faults_one_open_per_site ON public.cctv_faults (cctv_location_id) WHERE status <> 'Closed' AND camera_id IS NULL;
CREATE INDEX IF NOT EXISTS cctv_faults_loc_opened ON public.cctv_faults (cctv_location_id, opened_at);
CREATE INDEX IF NOT EXISTS cctv_faults_camera ON public.cctv_faults (camera_id, opened_at);

CREATE TABLE IF NOT EXISTS public.cctv_fault_events (
  id         bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  fault_id   uuid NOT NULL REFERENCES public.cctv_faults(id) ON DELETE CASCADE,
  event      text NOT NULL,
  note       text,
  by_name    text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS cctv_fault_events_fault ON public.cctv_fault_events (fault_id, created_at);

-- Which cameras were down or had an issue at each shift check (this is what uptime is worked out from).
CREATE TABLE IF NOT EXISTS public.cctv_check_cameras (
  check_id  uuid NOT NULL REFERENCES public.cctv_shift_checks(id) ON DELETE CASCADE,
  camera_id uuid NOT NULL REFERENCES public.cctv_cameras(id) ON DELETE CASCADE,
  is_down   boolean NOT NULL,
  PRIMARY KEY (check_id, camera_id)
);
CREATE INDEX IF NOT EXISTS cctv_check_cameras_camera ON public.cctv_check_cameras (camera_id);

CREATE SEQUENCE IF NOT EXISTS public.cctv_incident_no_seq;
CREATE TABLE IF NOT EXISTS public.cctv_incidents (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  incident_no      int NOT NULL DEFAULT nextval('public.cctv_incident_no_seq'),
  cctv_location_id uuid NOT NULL REFERENCES public.cctv_locations(id) ON DELETE CASCADE,
  camera_id        uuid REFERENCES public.cctv_cameras(id) ON DELETE SET NULL,
  item_id          uuid REFERENCES public.cctv_checklist_items(id) ON DELETE SET NULL,
  category         text NOT NULL,
  severity         text NOT NULL CHECK (severity IN ('Low','Medium','High','Critical')),
  details          text NOT NULL,
  action_taken     text,
  photo_links      text[] NOT NULL DEFAULT '{}',
  occurred_at      timestamptz NOT NULL,
  reported_by_name text NOT NULL,
  reported_at      timestamptz NOT NULL DEFAULT now(),
  times_seen       int NOT NULL DEFAULT 1,
  last_seen_at     timestamptz NOT NULL DEFAULT now(),
  status           text NOT NULL DEFAULT 'Pending' CHECK (status IN ('Pending','In Progress','Resolved')),
  responsible      text,
  target_date      date,
  resolution_note  text,
  resolved_at      timestamptz,
  resolved_by_name text,
  summarised_at    timestamptz -- when it went out in the 9am summary
);
CREATE UNIQUE INDEX IF NOT EXISTS cctv_incidents_one_open_per_item ON public.cctv_incidents (cctv_location_id, item_id) WHERE status <> 'Resolved' AND item_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS cctv_incidents_loc ON public.cctv_incidents (cctv_location_id, occurred_at);

CREATE TABLE IF NOT EXISTS public.cctv_handovers (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  shift_date      date NOT NULL,
  shift           text NOT NULL,
  outgoing_id     uuid REFERENCES public.members(id) ON DELETE SET NULL,
  outgoing_name   text NOT NULL,
  open_faults     int NOT NULL,
  open_incidents  int NOT NULL,
  remarks         text,
  created_at      timestamptz NOT NULL DEFAULT now(),
  incoming_id     uuid REFERENCES public.members(id) ON DELETE SET NULL,
  incoming_name   text,
  accepted_at     timestamptz,
  is_test         boolean NOT NULL DEFAULT false,
  UNIQUE (shift_date, shift, is_test)
);

-- Outbox: the database decides every email once; the app only sends what is waiting here.
CREATE TABLE IF NOT EXISTS public.cctv_alerts (
  id              bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  dedupe_key      text NOT NULL,
  kind            text NOT NULL,
  recipient_email text NOT NULL,
  recipient_name  text,
  subject         text NOT NULL,
  heading         text NOT NULL,
  body            text NOT NULL,
  link_path       text NOT NULL,
  is_test         boolean NOT NULL DEFAULT false,
  status          text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','sending','sent','failed')),
  attempts        int NOT NULL DEFAULT 0,
  last_error      text,
  created_at      timestamptz NOT NULL DEFAULT now(),
  claimed_at      timestamptz,
  sent_at         timestamptz,
  UNIQUE (dedupe_key, recipient_email)
);
CREATE INDEX IF NOT EXISTS cctv_alerts_waiting ON public.cctv_alerts (status, created_at) WHERE status IN ('pending','sending');

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['cctv_settings','cctv_locations','cctv_cameras','cctv_routing','cctv_checklist_items','cctv_shift_checks',
    'cctv_missed_checks','cctv_shift_answers','cctv_faults','cctv_fault_events','cctv_check_cameras','cctv_incidents','cctv_handovers','cctv_alerts'] LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('REVOKE ALL ON public.%I FROM anon, authenticated', t);
    EXECUTE format('GRANT ALL ON public.%I TO service_role', t);
  END LOOP;
END $$;
REVOKE ALL ON SEQUENCE public.cctv_fault_no_seq, public.cctv_incident_no_seq FROM anon, authenticated;
GRANT USAGE ON SEQUENCE public.cctv_fault_no_seq, public.cctv_incident_no_seq TO service_role;

-- ── Sites. Excel "FESCO" is the plant the app calls FIEDMC (confirmed by Khuram). ──
INSERT INTO public.cctv_locations (location_id, site_group, checklist_type, sort_order)
SELECT l.id, v.grp, v.chk, v.ord
FROM (VALUES
  ('Head Office','IFPL','office','office',1),
  ('Baranh Head Office','Baranh','restaurant','office',2),
  ('FIEDMC','UTPL','plant','plant',3),
  ('MEPCO','UTPL','plant','plant',4),
  ('Meter Factory','UTPL','plant','meter',5)
) AS v(name, entity, grp, chk, ord)
JOIN public.admin_locations l ON l.name = v.name AND l.entity = v.entity AND l.is_active
ON CONFLICT (location_id) DO NOTHING;

-- ── Cameras. Unnamed ones ("Camera 01", "IPC", serial numbers) stay blank and show as CAM n. ──
INSERT INTO public.cctv_cameras (cctv_location_id, cam_no, name)
SELECT cl.id, g.n, NULL
FROM (VALUES ('Head Office',27),('Baranh Head Office',11),('FIEDMC',16),('MEPCO',16),('Meter Factory',28)) AS v(name, cams)
JOIN public.admin_locations l ON l.name = v.name
JOIN public.cctv_locations cl ON cl.location_id = l.id
CROSS JOIN LATERAL generate_series(1, v.cams) AS g(n)
ON CONFLICT (cctv_location_id, cam_no) DO NOTHING;

UPDATE public.cctv_cameras c SET name = (
  SELECT v.cam_name FROM (VALUES
    ('Head Office',1,'Outside'),('Head Office',2,'Reception'),('Head Office',3,'Admin Team'),('Head Office',4,'Conference Room'),
    ('Head Office',5,'IT & CCTV'),('Head Office',6,'Studio'),('Head Office',7,'Mezzanine'),('Head Office',8,'Supply Chain'),
    ('Head Office',9,'1st Floor Stairs'),('Head Office',10,'Accounts & Tax'),('Head Office',11,'Accounts & Tax V2'),('Head Office',12,'1st Floor 61 XX'),
    ('Head Office',13,'Unze Trading'),('Head Office',14,'Unze Trading V2'),('Head Office',15,'HR & Audit'),('Head Office',16,'3rd Floor'),
    ('Head Office',17,'3rd Floor V2'),('Head Office',18,'3rd Floor V3'),('Head Office',19,'2nd Floor 61 XX'),('Head Office',20,'Retail & Apparel'),
    ('Head Office',21,'Retail & Apparel V2'),('Head Office',22,'Apparel & Marketing'),('Head Office',23,'Rooftop 62 XX (A)'),('Head Office',24,'Rooftop 62 XX (B)'),
    ('Head Office',25,'Rooftop 61 XX'),
    ('FIEDMC',11,'Outside Gate'),('FIEDMC',14,'Workshop'),
    ('MEPCO',1,'Production'),('MEPCO',3,'Production Area'),
    ('Meter Factory',1,'Assembly Line'),('Meter Factory',2,'Gate Outside'),('Meter Factory',3,'PTZ'),('Meter Factory',6,'Raw Material Store'),
    ('Meter Factory',7,'Assembly Point'),('Meter Factory',8,'Corridor Ground Floor'),('Meter Factory',9,'Assembly Line 3'),('Meter Factory',10,'Back Side Corridor'),
    ('Meter Factory',11,'Raw Material Store 1'),('Meter Factory',12,'Raw Material St 2'),('Meter Factory',13,'Gate Outside Entrance'),('Meter Factory',14,'Side Plot'),
    ('Meter Factory',17,'Finished Goods'),('Meter Factory',18,'Entrance Inside'),('Meter Factory',19,'Raw Material Store 2'),('Meter Factory',20,'Assembly Line 2'),
    ('Meter Factory',22,'Store Room'),('Meter Factory',23,'Meeting Room First Floor'),('Meter Factory',24,'Back Shutter'),('Meter Factory',25,'Meeting Room'),
    ('Meter Factory',26,'CCTV Room'),('Meter Factory',27,'Admin Block Corridor'),('Meter Factory',28,'IP PTZ')
  ) AS v(loc, no, cam_name)
  JOIN public.admin_locations l ON l.name = v.loc
  JOIN public.cctv_locations cl ON cl.location_id = l.id
  WHERE cl.id = c.cctv_location_id AND v.no = c.cam_no)
WHERE c.name IS NULL AND c.updated_by IS NULL;

-- ── Who is told (Khuram 26/12/2026) ──
INSERT INTO public.cctv_routing (kind, site_group, member_id)
SELECT v.kind, v.grp, m.id
FROM (VALUES
  ('site_head','plant','nadeem.khan@unze.co.uk'),
  ('site_head','office','akhlaq@unze.co.uk'),('site_head','restaurant','akhlaq@unze.co.uk'),('site_head','retail','akhlaq@unze.co.uk'),
  ('ceo','plant','k.saleem@unzegroup.com'),('ceo','office','k.saleem@unzegroup.com'),
  ('ceo','restaurant','kamran@unze.co.uk'),('ceo','retail','kamran@unze.co.uk'),
  ('incident','plant','nadeem.khan@unze.co.uk'),
  ('incident','office','fareesa@unze.co.uk'),('incident','office','nadeem@unze.co.uk'),('incident','office','akhlaq@unze.co.uk'),
  ('incident','restaurant','fareesa@unze.co.uk'),('incident','restaurant','nadeem@unze.co.uk'),('incident','restaurant','akhlaq@unze.co.uk'),
  ('incident','retail','fareesa@unze.co.uk'),('incident','retail','nadeem@unze.co.uk'),('incident','retail','akhlaq@unze.co.uk')
) AS v(kind, grp, email)
JOIN public.members m ON lower(m.email) = v.email
ON CONFLICT DO NOTHING;

-- ── Site checklists, from the Excel files. good_answer = what "normal" looks like. ──
INSERT INTO public.cctv_checklist_items (checklist_type, item_no, question, good_answer, category, risk, is_auto) VALUES
 ('plant',1,'All cameras working and positioned correctly','Yes','Other','High',true),
 ('plant',2,'All guards at their assigned positions','Yes','Guard absent or no rounds','High',false),
 ('plant',3,'Plant in-charge or supervisor on duty','Yes','In-charge absent','Medium',false),
 ('plant',4,'Any CCTV pole broken or damaged?','No','Machinery or pole damage','Medium',false),
 ('plant',5,'Stores and offices locked when required','Yes','SOP breach','Medium',false),
 ('plant',6,'UPS and backup working','Yes','UPS or power','Medium',false),
 ('plant',7,'Goods in and out followed procedure','Yes','SOP breach','Medium',false),
 ('plant',8,'All cameras recording as scheduled','Yes','Other','High',true),
 ('plant',9,'Any unauthorised person or vehicle?','No','Unauthorised entry','Critical',false),
 ('plant',10,'Any machinery fault or safety hazard?','No','Machinery or pole damage','High',false),
 ('plant',11,'Anyone taking material without store keeper issuance?','No','Material taken without issuance','High',false),
 ('plant',12,'Moulds cleaned and machinery maintained after the shift','Yes','SOP breach','Low',false),
 ('plant',13,'Any other incident or abnormality seen?','No','Other','Medium',false),
 ('plant',14,'Any other CCTV, security or plant issue?','No','Other','Low',false),
 ('meter',1,'All cameras working and positioned correctly','Yes','Other','High',true),
 ('meter',2,'All guards at their assigned positions','Yes','Guard absent or no rounds','High',false),
 ('meter',3,'Factory in-charge or supervisor on duty','Yes','In-charge absent','Medium',false),
 ('meter',4,'Stores and offices locked','Yes','SOP breach','Medium',false),
 ('meter',5,'UPS working','Yes','UPS or power','Medium',false),
 ('meter',6,'Goods in and out measured and followed procedure','Yes','SOP breach','Medium',false),
 ('meter',7,'All cameras recording as scheduled','Yes','Other','High',true),
 ('meter',8,'Any unauthorised person or vehicle?','No','Unauthorised entry','Critical',false),
 ('meter',9,'Any machinery fault or safety hazard?','No','Machinery or pole damage','High',false),
 ('meter',10,'Anyone taking material without store keeper issuance?','No','Material taken without issuance','High',false),
 ('meter',11,'Machinery maintained and checked by engineers','Yes','SOP breach','Low',false),
 ('meter',12,'Any movement in the alley?','No','Unauthorised entry','High',false),
 ('meter',13,'Search lights working','Yes','UPS or power','Medium',false),
 ('meter',14,'Any movement in the admin block at night?','No','Unauthorised entry','High',false),
 ('meter',15,'Any other incident or abnormality seen?','No','Other','Medium',false),
 ('meter',16,'Guards recording gate entries','Yes','Guard absent or no rounds','Medium',false),
 ('meter',17,'Any guard sitting on a chair on duty?','No','Guard absent or no rounds','Low',false),
 ('meter',18,'Any guard using a mobile on duty?','No','Guard absent or no rounds','Medium',false),
 ('meter',19,'Guards patrolling','Yes','Guard absent or no rounds','High',false),
 ('meter',20,'Any other issue?','No','Other','Low',false),
 ('office',1,'Main entrance and exit monitored throughout','Yes','SOP breach','High',false),
 ('office',2,'Visitors logged in and out','Yes','SOP breach','Medium',false),
 ('office',3,'Any attendance or punctuality issue seen?','No','Attendance','Low',false),
 ('office',4,'Any unauthorised access to restricted areas?','No','Unauthorised entry','Critical',false),
 ('office',5,'IT equipment movement authorised','Yes','Material taken without issuance','High',false),
 ('office',6,'Company asset movement recorded','Yes','Material taken without issuance','Medium',false),
 ('office',7,'Emergency exits clear and accessible','Yes','Exit blocked','Critical',false),
 ('office',8,'Guards on duty and doing their rounds','Yes','Guard absent or no rounds','High',false),
 ('office',9,'Housekeeping and cleanliness acceptable','Yes','SOP breach','Low',false),
 ('office',10,'Any SOP violation seen?','No','SOP breach','Medium',false),
 ('office',11,'Any tailgating or unauthorised entry?','No','Unauthorised entry','Critical',false),
 ('office',12,'Any suspicious behaviour or security threat?','No','Theft or intrusion','Critical',false),
 ('office',13,'Fire exits and safety equipment unobstructed','Yes','Exit blocked','Critical',false),
 ('office',14,'Office opened and closed by procedure','Yes','SOP breach','High',false),
 ('office',15,'Cameras working with no blind spots','Yes','Other','High',true),
 ('office',16,'Recorder (NVR/DVR) working','Yes','Other','Critical',true),
 ('office',17,'Daily CCTV incident log completed','Yes','Other','Medium',true),
 ('office',18,'Critical incidents escalated immediately','Yes','Other','Critical',true),
 ('office',19,'Daily exception report sent to management','Yes','Other','Medium',true)
ON CONFLICT (checklist_type, item_no) DO NOTHING;
