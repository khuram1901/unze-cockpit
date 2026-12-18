-- 306i — Bank Alliances: share periods, lock after claim, change history.
-- * A share can have a "from" and an optional "to" date. "To" is INCLUSIVE: a swipe on the last day still uses
--   that share (already how ba_tx_resolved judges it: effective_to >= swipe date).
-- * Once a claim has been generated for a month (any status except cancelled), share changes that touch that
--   month can only be made by an Admin/CEO (p_is_admin, decided by the server, never by the browser).
-- * Rules are never deleted any more: add / edit / end, all written to ba_share_rule_log.
-- Applied manually via the Supabase SQL editor / MCP.

CREATE TABLE IF NOT EXISTS public.ba_share_rule_log (
  id           bigserial PRIMARY KEY,
  rule_id      uuid,
  action       text NOT NULL CHECK (action IN ('add','edit','end','auto_end')),
  old_values   jsonb,
  new_values   jsonb,
  changed_by   text,
  admin_override boolean NOT NULL DEFAULT false,
  changed_at   timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.ba_share_rule_log ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.ba_share_rule_log FROM anon, authenticated;

-- Months (first day) that already have a generated claim.
CREATE OR REPLACE FUNCTION public.ba_claimed_months()
RETURNS date[] LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT COALESCE(array_agg(DISTINCT c.month ORDER BY c.month), '{}') FROM ba_claims c WHERE c.status <> 'cancelled';
$$;

-- Does a change covering [p_from, p_to] (p_to NULL = open ended) touch a month that has a claim?
CREATE OR REPLACE FUNCTION public.ba_share_period_locked(p_from date, p_to date)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT EXISTS (
    SELECT 1 FROM ba_claims c
     WHERE c.status <> 'cancelled'
       AND c.month >= date_trunc('month', p_from)::date
       AND (p_to IS NULL OR c.month <= date_trunc('month', p_to)::date)
  );
$$;

DROP FUNCTION IF EXISTS public.ba_set_share(uuid, text, text, text, numeric, date, text, text);
DROP FUNCTION IF EXISTS public.ba_end_share(uuid, date);

CREATE OR REPLACE FUNCTION public.ba_set_share(
  p_bank_id uuid, p_group text, p_mid text, p_bin text, p_pct numeric, p_from date, p_to date,
  p_note text, p_by text, p_is_admin boolean
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_new uuid; v_prev record; v_ended int := 0; v_override boolean := false;
BEGIN
  IF p_pct IS NULL OR p_pct < 0 OR p_pct > 100 THEN RAISE EXCEPTION 'BAD_PERCENT'; END IF;
  IF p_bin IS NOT NULL AND p_bin !~ '^[0-9]{4,8}$' THEN RAISE EXCEPTION 'BAD_BIN'; END IF;
  IF p_from IS NULL OR (p_to IS NOT NULL AND p_to < p_from) THEN RAISE EXCEPTION 'BAD_RANGE'; END IF;
  IF ba_share_period_locked(p_from, p_to) THEN
    IF NOT COALESCE(p_is_admin, false) THEN RAISE EXCEPTION 'SHARE_LOCKED'; END IF;
    v_override := true;
  END IF;
  IF EXISTS (SELECT 1 FROM ba_share_rules r
              WHERE r.bank_id = p_bank_id AND r.group_code IS NOT DISTINCT FROM p_group AND r.mid IS NOT DISTINCT FROM p_mid
                AND r.bin_prefix IS NOT DISTINCT FROM p_bin AND r.effective_from = p_from) THEN
    RAISE EXCEPTION 'DUPLICATE_START';
  END IF;
  IF EXISTS (SELECT 1 FROM ba_share_rules r
              WHERE r.bank_id = p_bank_id AND r.group_code IS NOT DISTINCT FROM p_group AND r.mid IS NOT DISTINCT FROM p_mid
                AND r.bin_prefix IS NOT DISTINCT FROM p_bin AND r.effective_from > p_from
                AND (p_to IS NULL OR r.effective_from <= p_to)) THEN
    RAISE EXCEPTION 'OVERLAP';
  END IF;
  -- close the previous rule for the same scope the day before this one starts
  FOR v_prev IN
    SELECT r.id, r.effective_to FROM ba_share_rules r
     WHERE r.bank_id = p_bank_id AND r.group_code IS NOT DISTINCT FROM p_group AND r.mid IS NOT DISTINCT FROM p_mid
       AND r.bin_prefix IS NOT DISTINCT FROM p_bin AND r.effective_from < p_from
       AND (r.effective_to IS NULL OR r.effective_to >= p_from)
  LOOP
    UPDATE ba_share_rules SET effective_to = p_from - 1 WHERE id = v_prev.id;
    INSERT INTO ba_share_rule_log (rule_id, action, old_values, new_values, changed_by, admin_override)
    VALUES (v_prev.id, 'auto_end', jsonb_build_object('effective_to', v_prev.effective_to),
            jsonb_build_object('effective_to', p_from - 1), p_by, v_override);
    v_ended := v_ended + 1;
  END LOOP;
  INSERT INTO ba_share_rules (bank_id, group_code, mid, bin_prefix, bank_share_pct, effective_from, effective_to, note, created_by)
  VALUES (p_bank_id, p_group, p_mid, p_bin, p_pct, p_from, p_to, p_note, p_by) RETURNING id INTO v_new;
  INSERT INTO ba_share_rule_log (rule_id, action, new_values, changed_by, admin_override)
  VALUES (v_new, 'add', jsonb_build_object('bank_id', p_bank_id, 'group_code', p_group, 'mid', p_mid, 'bin_prefix', p_bin,
          'pct', p_pct, 'from', p_from, 'to', p_to, 'note', p_note), p_by, v_override);
  PERFORM ba_invalidate_confirmations(p_from);
  RETURN jsonb_build_object('rule_id', v_new, 'ended_previous', v_ended);
END $$;

CREATE OR REPLACE FUNCTION public.ba_update_share(
  p_rule_id uuid, p_pct numeric, p_from date, p_to date, p_note text, p_by text, p_is_admin boolean
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE r ba_share_rules%ROWTYPE; v_override boolean := false;
BEGIN
  SELECT * INTO r FROM ba_share_rules WHERE id = p_rule_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'RULE_NOT_FOUND'; END IF;
  IF p_pct IS NULL OR p_pct < 0 OR p_pct > 100 THEN RAISE EXCEPTION 'BAD_PERCENT'; END IF;
  IF p_from IS NULL OR (p_to IS NOT NULL AND p_to < p_from) THEN RAISE EXCEPTION 'BAD_RANGE'; END IF;
  IF ba_share_period_locked(r.effective_from, r.effective_to) OR ba_share_period_locked(p_from, p_to) THEN
    IF NOT COALESCE(p_is_admin, false) THEN RAISE EXCEPTION 'SHARE_LOCKED'; END IF;
    v_override := true;
  END IF;
  IF EXISTS (SELECT 1 FROM ba_share_rules o
              WHERE o.id <> r.id AND o.bank_id = r.bank_id AND o.group_code IS NOT DISTINCT FROM r.group_code
                AND o.mid IS NOT DISTINCT FROM r.mid AND o.bin_prefix IS NOT DISTINCT FROM r.bin_prefix
                AND o.effective_from <= COALESCE(p_to, 'infinity'::date) AND COALESCE(o.effective_to, 'infinity'::date) >= p_from) THEN
    RAISE EXCEPTION 'OVERLAP';
  END IF;
  UPDATE ba_share_rules SET bank_share_pct = p_pct, effective_from = p_from, effective_to = p_to, note = p_note WHERE id = r.id;
  INSERT INTO ba_share_rule_log (rule_id, action, old_values, new_values, changed_by, admin_override)
  VALUES (r.id, 'edit',
          jsonb_build_object('pct', r.bank_share_pct, 'from', r.effective_from, 'to', r.effective_to, 'note', r.note),
          jsonb_build_object('pct', p_pct, 'from', p_from, 'to', p_to, 'note', p_note), p_by, v_override);
  PERFORM ba_invalidate_confirmations(LEAST(r.effective_from, p_from));
  RETURN jsonb_build_object('rule_id', r.id);
END $$;

CREATE OR REPLACE FUNCTION public.ba_end_share(p_rule_id uuid, p_to date, p_by text, p_is_admin boolean)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE r ba_share_rules%ROWTYPE; v_override boolean := false;
BEGIN
  SELECT * INTO r FROM ba_share_rules WHERE id = p_rule_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'RULE_NOT_FOUND'; END IF;
  IF p_to IS NULL OR p_to < r.effective_from THEN RAISE EXCEPTION 'BAD_RANGE'; END IF;
  IF ba_share_period_locked(p_to + 1, r.effective_to) THEN
    IF NOT COALESCE(p_is_admin, false) THEN RAISE EXCEPTION 'SHARE_LOCKED'; END IF;
    v_override := true;
  END IF;
  UPDATE ba_share_rules SET effective_to = p_to WHERE id = r.id;
  INSERT INTO ba_share_rule_log (rule_id, action, old_values, new_values, changed_by, admin_override)
  VALUES (r.id, 'end', jsonb_build_object('to', r.effective_to), jsonb_build_object('to', p_to), p_by, v_override);
  PERFORM ba_invalidate_confirmations(p_to + 1);
  RETURN jsonb_build_object('rule_id', r.id, 'effective_to', p_to);
END $$;

-- Preview: how many swipes (in all uploaded data) a share would touch, and the effect on what the bank owes.
CREATE OR REPLACE FUNCTION public.ba_share_preview(
  p_bank_id uuid, p_group text, p_mid text, p_bin text, p_pct numeric, p_from date, p_to date
) RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT jsonb_build_object(
    'swipes', count(*),
    'discount', COALESCE(sum(t.discount), 0),
    'current_bank', COALESCE(sum(t.bank_amount), 0),
    'new_bank', COALESCE(sum(round(t.discount * COALESCE(p_pct, 0) / 100, 2)), 0),
    'locked', ba_share_period_locked(p_from, p_to),
    'claimed_months', ba_claimed_months()
  )
  FROM ba_tx_resolved t
  WHERE t.bank_id = p_bank_id AND t.status IN ('counted', 'no_share')
    AND t.redeem_at::date >= p_from AND (p_to IS NULL OR t.redeem_at::date <= p_to)
    AND (p_group IS NULL OR t.group_code = p_group)
    AND (p_mid IS NULL OR t.mid = p_mid)
    AND (p_bin IS NULL OR t.card_number LIKE p_bin || '%');
$$;

CREATE OR REPLACE FUNCTION public.ba_share_log(p_limit int DEFAULT 60)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT COALESCE(jsonb_agg(x ORDER BY x.changed_at DESC), '[]'::jsonb) FROM (
    SELECT l.id, l.action, l.old_values, l.new_values, l.changed_by, l.admin_override, l.changed_at,
           k.short_name AS bank_short, r.group_code
      FROM ba_share_rule_log l LEFT JOIN ba_share_rules r ON r.id = l.rule_id LEFT JOIN ba_banks k ON k.id = r.bank_id
     ORDER BY l.changed_at DESC LIMIT GREATEST(1, LEAST(p_limit, 200))
  ) x;
$$;

-- ba_config now also says which months already have a claim (so the screen can show the lock).
CREATE OR REPLACE FUNCTION public.ba_config()
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT jsonb_build_object(
    'groups', (SELECT COALESCE(jsonb_agg(to_jsonb(g) ORDER BY g.sort_order), '[]'::jsonb) FROM ba_groups g),
    'branches', (SELECT COALESCE(jsonb_agg(jsonb_build_object('id', b.id, 'name', b.name, 'group_code', b.group_code, 'active', b.active,
                   'mids', (SELECT COALESCE(jsonb_agg(m.mid ORDER BY m.mid), '[]'::jsonb) FROM ba_mids m WHERE m.branch_id = b.id)) ORDER BY b.sort_order), '[]'::jsonb)
                 FROM ba_branches b),
    'banks', (SELECT COALESCE(jsonb_agg(to_jsonb(k) ORDER BY k.sort_order), '[]'::jsonb) FROM ba_banks k),
    'rules', (SELECT COALESCE(jsonb_agg(jsonb_build_object('id', r.id, 'bank_id', r.bank_id, 'bank_short', k.short_name, 'group_code', r.group_code,
                  'mid', r.mid, 'bin_prefix', r.bin_prefix, 'bank_share_pct', r.bank_share_pct, 'effective_from', r.effective_from,
                  'effective_to', r.effective_to, 'note', r.note, 'created_by', r.created_by)
                  ORDER BY k.sort_order, r.group_code NULLS FIRST, r.effective_from DESC), '[]'::jsonb)
              FROM ba_share_rules r JOIN ba_banks k ON k.id = r.bank_id),
    'contacts', (SELECT COALESCE(jsonb_agg(to_jsonb(c) ORDER BY c.created_at), '[]'::jsonb) FROM ba_bank_contacts c WHERE c.active),
    'claimed_months', to_jsonb(ba_claimed_months())
  );
$$;

DO $$
DECLARE r record;
BEGIN
  FOR r IN SELECT p.oid::regprocedure AS sig FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
           WHERE n.nspname = 'public' AND p.proname LIKE 'ba\_%'
  LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated', r.sig);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO service_role', r.sig);
  END LOOP;
END $$;
