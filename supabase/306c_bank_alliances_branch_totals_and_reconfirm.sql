-- 306c: per-branch totals from the database (page never sums in JS) and stale-confirmation guard.

CREATE OR REPLACE FUNCTION public.ba_month_by_branch(p_month date)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  WITH c AS (SELECT * FROM ba_tx_resolved WHERE tx_month = p_month AND status = 'counted'),
  per_bank AS (
    SELECT branch_id, bank_short, min(bank_sort) AS bank_sort, count(*) AS swipes, sum(bill_amount) AS bill,
           sum(discount) AS discount, sum(bank_amount) AS bank_owes, sum(our_amount) AS we_carry
    FROM c GROUP BY branch_id, bank_short
  ),
  per_branch AS (
    SELECT branch_id, max(branch_name) AS branch_name, max(group_code) AS group_code, min(branch_sort) AS branch_sort,
           count(*) AS swipes, sum(bill_amount) AS bill, sum(discount) AS discount,
           sum(bank_amount) AS bank_owes, sum(our_amount) AS we_carry
    FROM c GROUP BY branch_id
  )
  SELECT jsonb_build_object(
    'branches', COALESCE((SELECT jsonb_agg(jsonb_build_object(
        'branch_id', b.branch_id, 'branch_name', b.branch_name, 'group_code', b.group_code,
        'swipes', b.swipes, 'bill', b.bill, 'discount', b.discount, 'bank_owes', b.bank_owes, 'we_carry', b.we_carry,
        'banks', (SELECT jsonb_agg(jsonb_build_object('bank_short', k.bank_short, 'swipes', k.swipes, 'bill', k.bill,
                    'discount', k.discount, 'bank_owes', k.bank_owes, 'we_carry', k.we_carry) ORDER BY k.bank_sort)
                  FROM per_bank k WHERE k.branch_id = b.branch_id)
      ) ORDER BY b.branch_sort) FROM per_branch b), '[]'::jsonb),
    'totals', (SELECT jsonb_build_object('swipes', count(*), 'bill', COALESCE(sum(bill_amount),0), 'discount', COALESCE(sum(discount),0),
                 'bank_owes', COALESCE(sum(bank_amount),0), 'we_carry', COALESCE(sum(our_amount),0)) FROM c)
  );
$$;

-- A share change makes an earlier confirmation stale: clear confirmations for every
-- month the change touches, unless a claim for that month has already been sent.
CREATE OR REPLACE FUNCTION public.ba_invalidate_confirmations(p_from date)
RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path = public AS $$
  DELETE FROM ba_month_confirmations m
   WHERE m.month >= date_trunc('month', p_from)::date
     AND NOT EXISTS (SELECT 1 FROM ba_claims c WHERE c.month = m.month AND c.status NOT IN ('draft','cancelled'));
$$;

CREATE OR REPLACE FUNCTION public.ba_set_share(
  p_bank_id uuid, p_group text, p_mid text, p_bin text, p_pct numeric, p_from date, p_note text, p_by text
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_new uuid; v_ended int;
BEGIN
  IF p_pct < 0 OR p_pct > 100 THEN RAISE EXCEPTION 'BAD_PERCENT'; END IF;
  IF p_bin IS NOT NULL AND p_bin !~ '^[0-9]{4,8}$' THEN RAISE EXCEPTION 'BAD_BIN'; END IF;
  UPDATE ba_share_rules r SET effective_to = p_from - 1
   WHERE r.bank_id = p_bank_id AND r.group_code IS NOT DISTINCT FROM p_group AND r.mid IS NOT DISTINCT FROM p_mid
     AND r.bin_prefix IS NOT DISTINCT FROM p_bin AND r.effective_from < p_from
     AND (r.effective_to IS NULL OR r.effective_to >= p_from);
  GET DIAGNOSTICS v_ended = ROW_COUNT;
  DELETE FROM ba_share_rules r
   WHERE r.bank_id = p_bank_id AND r.group_code IS NOT DISTINCT FROM p_group AND r.mid IS NOT DISTINCT FROM p_mid
     AND r.bin_prefix IS NOT DISTINCT FROM p_bin AND r.effective_from = p_from;
  INSERT INTO ba_share_rules (bank_id, group_code, mid, bin_prefix, bank_share_pct, effective_from, note, created_by)
  VALUES (p_bank_id, p_group, p_mid, p_bin, p_pct, p_from, p_note, p_by) RETURNING id INTO v_new;
  PERFORM ba_invalidate_confirmations(p_from);
  RETURN jsonb_build_object('rule_id', v_new, 'ended_previous', v_ended);
END $$;

CREATE OR REPLACE FUNCTION public.ba_end_share(p_rule_id uuid, p_to date)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  UPDATE ba_share_rules r SET effective_to = p_to WHERE r.id = p_rule_id AND r.effective_from <= p_to;
  IF NOT FOUND THEN RAISE EXCEPTION 'RULE_NOT_FOUND_OR_BAD_DATE'; END IF;
  PERFORM ba_invalidate_confirmations(p_to + 1);
  RETURN jsonb_build_object('rule_id', p_rule_id, 'effective_to', p_to);
END $$;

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
