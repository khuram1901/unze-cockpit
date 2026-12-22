-- 307: Bank Alliances receivables tracker, follow-up rules and task lock.
-- Rules approved by Khuram 22/12/2026:
--   * Bank reminder: first one at day 30 after the claim was sent, then every Monday morning until paid.
--   * Staff task (owner Nimra) goes live on day 30; nudge every 3 days.
--   * Day 45: escalate to the owner's manager (Hamza). 7 days after that: HOD (Kamran) gets a task + email with amount and bank.
--   * A claim task cannot be submitted / completed / cancelled / deleted by hand while money is outstanding.
--     It closes itself when the claim is fully paid (or cancelled).
-- All calculations live here; the app only displays and sends.

-- ---------------------------------------------------------------- config
CREATE TABLE IF NOT EXISTS public.ba_followup_config (
  id                     boolean PRIMARY KEY DEFAULT true CHECK (id),
  bank_first_reminder_days int  NOT NULL DEFAULT 30,
  task_live_days         int  NOT NULL DEFAULT 30,
  task_nudge_every_days  int  NOT NULL DEFAULT 3,
  escalate_days          int  NOT NULL DEFAULT 45,
  hod_after_escalation_days int NOT NULL DEFAULT 7,
  owner_email            text NOT NULL DEFAULT 'nimra@baranh.pk',
  escalation1_email      text NOT NULL DEFAULT 'hamza@baranh.pk',
  hod_email              text NOT NULL DEFAULT 'kamran@unze.co.uk',
  updated_at             timestamptz NOT NULL DEFAULT now()
);
INSERT INTO public.ba_followup_config (id) VALUES (true) ON CONFLICT DO NOTHING;
ALTER TABLE public.ba_followup_config ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.ba_followup_config FROM PUBLIC, anon, authenticated;

-- ---------------------------------------------------------------- tracker list
CREATE OR REPLACE FUNCTION public.ba_outstanding_list(p_month date DEFAULT NULL)
RETURNS jsonb LANGUAGE sql SECURITY DEFINER SET search_path = public AS $$
WITH cfg AS (SELECT * FROM ba_followup_config LIMIT 1),
t AS (SELECT (now() AT TIME ZONE 'Asia/Karachi')::date AS today),
rows AS (
  SELECT c.id AS claim_id, c.claim_no, c.month, c.status, c.group_code,
         g.label AS group_label, b.short_name AS bank_short, b.name AS bank_name,
         c.bank_total AS total, c.paid_total AS paid,
         round(c.bank_total - c.paid_total, 2) AS outstanding,
         (c.sent_at AT TIME ZONE 'Asia/Karachi')::date AS sent_on,
         (SELECT t.today FROM t) - (c.sent_at AT TIME ZONE 'Asia/Karachi')::date AS days_out,
         (c.sent_at AT TIME ZONE 'Asia/Karachi')::date + (SELECT task_live_days FROM cfg) AS due_on,
         (SELECT max(e.at) FROM ba_claim_events e WHERE e.claim_id = c.id AND e.event = 'bank_reminder') AS last_bank_reminder,
         (SELECT max(e.at) FROM ba_claim_events e WHERE e.claim_id = c.id AND e.event = 'escalated_45') AS escalated_at,
         (SELECT max(e.at) FROM ba_claim_events e WHERE e.claim_id = c.id AND e.event = 'hod_notice') AS hod_notice_at,
         (SELECT k.status FROM tasks k WHERE k.source_type = 'bank_claim' AND k.source_record_id = c.id
            ORDER BY k.created_at DESC LIMIT 1) AS task_status
  FROM ba_claims c
  JOIN ba_banks b ON b.id = c.bank_id
  LEFT JOIN ba_groups g ON g.code = c.group_code
  WHERE c.status IN ('sent','part_paid','paid')
    AND (p_month IS NULL OR c.month = p_month)
),
shown AS (
  SELECT r.*,
    CASE WHEN r.status = 'paid' THEN 'paid'
         WHEN r.days_out < 30 THEN 'not_due'
         WHEN r.days_out < 45 THEN 'due'
         WHEN r.days_out < 53 THEN 'escalated'
         ELSE 'hod' END AS bucket
  FROM rows r
)
SELECT jsonb_build_object(
  'today', (SELECT today FROM t),
  'config', (SELECT to_jsonb(cfg) - 'id' - 'updated_at' FROM cfg),
  'totals', jsonb_build_object(
     'outstanding', COALESCE((SELECT sum(outstanding) FROM shown WHERE status <> 'paid'),0),
     'not_due',     COALESCE((SELECT sum(outstanding) FROM shown WHERE bucket='not_due'),0),
     'due',         COALESCE((SELECT sum(outstanding) FROM shown WHERE bucket='due'),0),
     'escalated',   COALESCE((SELECT sum(outstanding) FROM shown WHERE bucket='escalated'),0),
     'hod',         COALESCE((SELECT sum(outstanding) FROM shown WHERE bucket='hod'),0),
     'received',    COALESCE((SELECT sum(paid) FROM shown),0),
     'open_claims', (SELECT count(*) FROM shown WHERE status <> 'paid')),
  'claims', COALESCE((SELECT jsonb_agg(to_jsonb(s) ORDER BY (s.status='paid'), s.days_out DESC, s.bank_short, s.group_code) FROM shown s),'[]'::jsonb)
);
$$;

-- ---------------------------------------------------------------- daily plan for the cron
CREATE OR REPLACE FUNCTION public.ba_followup_plan(p_now timestamptz DEFAULT now())
RETURNS jsonb LANGUAGE sql SECURITY DEFINER SET search_path = public AS $$
WITH cfg AS (SELECT * FROM ba_followup_config LIMIT 1),
t AS (SELECT (p_now AT TIME ZONE 'Asia/Karachi')::date AS today,
             extract(isodow FROM (p_now AT TIME ZONE 'Asia/Karachi'))::int AS dow),
base AS (
  SELECT c.id AS claim_id, c.claim_no, c.month, c.group_code, g.label AS group_label,
         b.id AS bank_id, b.short_name AS bank_short, b.name AS bank_name,
         c.bank_total, c.paid_total, round(c.bank_total - c.paid_total, 2) AS outstanding,
         (c.sent_at AT TIME ZONE 'Asia/Karachi')::date AS sent_on,
         (SELECT today FROM t) - (c.sent_at AT TIME ZONE 'Asia/Karachi')::date AS days_out
  FROM ba_claims c
  JOIN ba_banks b ON b.id = c.bank_id
  LEFT JOIN ba_groups g ON g.code = c.group_code
  WHERE c.status IN ('sent','part_paid') AND c.sent_at IS NOT NULL
    AND c.bank_total - c.paid_total > 0.005
),
x AS (
  SELECT bs.*,
    (SELECT max(e.at) FROM ba_claim_events e WHERE e.claim_id = bs.claim_id AND e.event = 'bank_reminder') AS last_bank_reminder,
    (SELECT max(e.at) FROM ba_claim_events e WHERE e.claim_id = bs.claim_id AND e.event = 'escalated_45') AS escalated_at,
    (SELECT max(e.at) FROM ba_claim_events e WHERE e.claim_id = bs.claim_id AND e.event = 'hod_notice') AS hod_notice_at,
    (SELECT max(e.at) FROM ba_claim_events e WHERE e.claim_id = bs.claim_id AND e.event = 'task_nudge') AS last_nudge,
    (SELECT k.id FROM tasks k WHERE k.source_type = 'bank_claim' AND k.source_record_id = bs.claim_id
        AND k.status NOT IN ('Completed','Cancelled') ORDER BY k.created_at LIMIT 1) AS open_task_id,
    (SELECT k.created_at FROM tasks k WHERE k.source_type = 'bank_claim' AND k.source_record_id = bs.claim_id
        AND k.status NOT IN ('Completed','Cancelled') ORDER BY k.created_at LIMIT 1) AS open_task_created,
    (SELECT k.id FROM tasks k WHERE k.source_type = 'bank_claim_hod' AND k.source_record_id = bs.claim_id
        AND k.status NOT IN ('Completed','Cancelled') LIMIT 1) AS open_hod_task_id,
    COALESCE((SELECT array_agg(DISTINCT lower(bc.email)) FROM ba_bank_contacts bc WHERE bc.bank_id = bs.bank_id AND bc.active), '{}') AS bank_emails
  FROM base bs
),
y AS (
  SELECT x.*,
    -- first reminder at day 30, then every Monday (PKT) once per day
    (x.days_out >= (SELECT bank_first_reminder_days FROM cfg)
      AND (x.last_bank_reminder IS NULL
           OR ((SELECT dow FROM t) = 1 AND (x.last_bank_reminder AT TIME ZONE 'Asia/Karachi')::date < (SELECT today FROM t)))
    ) AS do_bank_reminder,
    (x.days_out >= (SELECT task_live_days FROM cfg) AND x.open_task_id IS NULL) AS do_create_task,
    (x.open_task_id IS NOT NULL
      AND (COALESCE(x.last_nudge, x.open_task_created) AT TIME ZONE 'Asia/Karachi')::date
          <= (SELECT today FROM t) - (SELECT task_nudge_every_days FROM cfg)) AS do_nudge,
    (x.days_out >= (SELECT escalate_days FROM cfg)
      AND (x.escalated_at IS NULL OR (x.escalated_at AT TIME ZONE 'Asia/Karachi')::date < x.sent_on)) AS do_escalate,
    (x.escalated_at IS NOT NULL
      AND (x.escalated_at AT TIME ZONE 'Asia/Karachi')::date + (SELECT hod_after_escalation_days FROM cfg) <= (SELECT today FROM t)
      AND x.hod_notice_at IS NULL) AS do_hod
  FROM x
)
SELECT jsonb_build_object(
  'today', (SELECT today FROM t),
  'config', (SELECT to_jsonb(cfg) - 'id' - 'updated_at' FROM cfg),
  'owner',  (SELECT jsonb_build_object('id', m.id, 'name', m.name, 'email', m.email, 'company_id', m.company_id, 'department', m.department)
             FROM members m WHERE lower(m.email) = lower((SELECT owner_email FROM cfg)) AND m.is_active LIMIT 1),
  'esc1',   (SELECT jsonb_build_object('id', m.id, 'name', m.name, 'email', m.email, 'company_id', m.company_id, 'department', m.department)
             FROM members m WHERE lower(m.email) = lower((SELECT escalation1_email FROM cfg)) AND m.is_active LIMIT 1),
  'hod',    (SELECT jsonb_build_object('id', m.id, 'name', m.name, 'email', m.email, 'company_id', m.company_id, 'department', m.department)
             FROM members m WHERE lower(m.email) = lower((SELECT hod_email FROM cfg)) AND m.is_active LIMIT 1),
  'claims', COALESCE((SELECT jsonb_agg(to_jsonb(y) ORDER BY y.days_out DESC, y.claim_no)
                      FROM y WHERE y.do_bank_reminder OR y.do_create_task OR y.do_nudge OR y.do_escalate OR y.do_hod), '[]'::jsonb)
);
$$;

CREATE OR REPLACE FUNCTION public.ba_log_followup(p_claim_id uuid, p_event text, p_detail jsonb DEFAULT '{}'::jsonb)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF p_event NOT IN ('bank_reminder','task_created','task_nudge','escalated_45','hod_notice','hod_task_created') THEN
    RAISE EXCEPTION 'BAD_EVENT';
  END IF;
  INSERT INTO ba_claim_events (claim_id, event, detail, by_email) VALUES (p_claim_id, p_event, COALESCE(p_detail,'{}'::jsonb), 'system');
  IF p_event = 'bank_reminder' THEN UPDATE ba_claims SET last_reminder_at = now() WHERE id = p_claim_id; END IF;
END $$;

-- ---------------------------------------------------------------- task lock
-- A claim task can only change to Submitted / Completed / Cancelled (or be deleted, or be detached from its
-- claim) while money is still outstanding if it is the system closing it (nested inside the claim update).
CREATE OR REPLACE FUNCTION public.ba_guard_claim_task()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_claim uuid; v_out numeric; v_status text;
BEGIN
  IF tg_op = 'DELETE' THEN
    IF old.source_type IN ('bank_claim','bank_claim_hod') THEN
      SELECT c.status, c.bank_total - c.paid_total INTO v_status, v_out FROM ba_claims c WHERE c.id = old.source_record_id;
      IF old.status NOT IN ('Completed','Cancelled') AND v_status IS NOT NULL AND v_status NOT IN ('paid','cancelled') THEN
        RAISE EXCEPTION 'This task is linked to a bank payment that has not been received. It cannot be deleted.';
      END IF;
    END IF;
    RETURN old;
  END IF;

  IF old.source_type IN ('bank_claim','bank_claim_hod') THEN
    -- system close (set by ba_close_claim_tasks inside the claim trigger only)
    IF pg_trigger_depth() > 1 AND current_setting('app.ba_system_close', true) = 'on' THEN RETURN new; END IF;
    IF new.source_type IS DISTINCT FROM old.source_type OR new.source_record_id IS DISTINCT FROM old.source_record_id THEN
      RAISE EXCEPTION 'This task is linked to a bank payment and cannot be detached from it.';
    END IF;
    IF new.status IN ('Submitted','Completed','Cancelled') AND new.status IS DISTINCT FROM old.status THEN
      SELECT c.status, c.bank_total - c.paid_total INTO v_status, v_out FROM ba_claims c WHERE c.id = old.source_record_id;
      IF v_status IS NOT NULL AND v_status NOT IN ('paid','cancelled') AND v_out > 0.005 THEN
        RAISE EXCEPTION 'This task cannot be closed: PKR % is still outstanding from the bank. It closes by itself once the payment is recorded.',
          to_char(v_out, 'FM999,999,999,990.00');
      END IF;
    END IF;
  END IF;
  RETURN new;
END $$;

DROP TRIGGER IF EXISTS tasks_ba_claim_guard ON public.tasks;
CREATE TRIGGER tasks_ba_claim_guard BEFORE UPDATE OR DELETE ON public.tasks
  FOR EACH ROW EXECUTE FUNCTION public.ba_guard_claim_task();

-- The existing HOD sign-off rule must let the system close these tasks.
CREATE OR REPLACE FUNCTION public.enforce_task_completion_hod()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $function$
DECLARE
  actor_email text := auth.email();
  actor_role  text := public.get_user_role();
BEGIN
  IF pg_trigger_depth() > 1 AND current_setting('app.ba_system_close', true) = 'on'
     AND new.source_type IN ('bank_claim','bank_claim_hod') THEN
    RETURN new;
  END IF;
  IF new.status = 'Completed' AND (old.status IS DISTINCT FROM 'Completed') THEN

    IF coalesce(new.requires_manager_signoff, true) = false THEN
      IF actor_email IS NOT NULL
         AND new.assigned_to_email IS NOT NULL
         AND old.assigned_by_email IS NOT NULL
         AND lower(actor_email)            = lower(new.assigned_to_email)
         AND lower(old.assigned_by_email)  = lower(new.assigned_to_email)
      THEN
        RETURN new;
      END IF;
      IF public.is_admin_tier() OR actor_role = 'Executive' THEN
        RETURN new;
      END IF;
      RAISE EXCEPTION 'Only the assignee (or an Admin, CEO, or Executive) can mark this task Completed.';
    END IF;

    IF new.meeting_id IS NOT NULL THEN
      IF public.is_admin_tier() OR actor_role = 'Executive' THEN
        RETURN new;
      END IF;
      RAISE EXCEPTION 'Meeting tasks can only be marked Completed by the meeting organiser (Admin/CEO/Executive).';
    END IF;

    IF old.status IS DISTINCT FROM 'Submitted' THEN
      RAISE EXCEPTION 'A task can only be marked Completed once it has been Submitted for sign-off.';
    END IF;

    IF actor_email IS NULL OR new.assigned_to_email IS NULL THEN
      RAISE EXCEPTION 'Cannot verify who is closing this task.';
    END IF;

    IF lower(actor_email) = lower(new.assigned_to_email) THEN
      RETURN new;
    END IF;

    IF public.is_admin_tier() OR actor_role = 'Executive' THEN
      RETURN new;
    END IF;

    RAISE EXCEPTION 'Only the person this task was routed to (or an Admin, CEO, or Executive) can mark a task Completed.';
  END IF;

  RETURN new;
END;
$function$;

-- Close the linked tasks the moment a claim is fully paid or cancelled.
CREATE OR REPLACE FUNCTION public.ba_close_claim_tasks()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF new.status IN ('paid','cancelled') AND old.status IS DISTINCT FROM new.status THEN
    PERFORM set_config('app.ba_system_close', 'on', true);
    UPDATE tasks SET status = CASE WHEN new.status = 'paid' THEN 'Completed' ELSE 'Cancelled' END,
                     updated_at = now()
     WHERE source_type IN ('bank_claim','bank_claim_hod') AND source_record_id = new.id
       AND status NOT IN ('Completed','Cancelled');
    PERFORM set_config('app.ba_system_close', 'off', true);
  END IF;
  RETURN new;
END $$;

DROP TRIGGER IF EXISTS ba_claims_close_tasks ON public.ba_claims;
CREATE TRIGGER ba_claims_close_tasks AFTER UPDATE OF status ON public.ba_claims
  FOR EACH ROW EXECUTE FUNCTION public.ba_close_claim_tasks();

-- ---------------------------------------------------------------- grants (service_role only)
REVOKE ALL ON FUNCTION public.ba_outstanding_list(date)            FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.ba_followup_plan(timestamptz)        FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.ba_log_followup(uuid, text, jsonb)   FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.ba_guard_claim_task()                FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.ba_close_claim_tasks()               FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.ba_outstanding_list(date)          TO service_role;
GRANT EXECUTE ON FUNCTION public.ba_followup_plan(timestamptz)      TO service_role;
GRANT EXECUTE ON FUNCTION public.ba_log_followup(uuid, text, jsonb) TO service_role;
