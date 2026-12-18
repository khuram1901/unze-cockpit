-- Migration 306b: Bank Alliances — calculation view and RPCs
-- 18/12/2026
--
-- ALL maths lives here. The app only displays what these return.
-- Every function is SECURITY DEFINER with SET search_path = public and is
-- executable by the service role only (anon/authenticated cannot call them).

-- ── The one place a swipe is classified and priced ────────────────
-- status:
--   counted      Authorized, discount > 0, branch + bank + share all found
--   voided       Authorized, but a Void row cancels it (both are left out)
--   void_row     the Void row itself (negative amounts)
--   declined     Not Authorized
--   not_availed  card swiped, discount not taken
--   no_discount  Authorized with zero discount
--   unknown_mid  MID not set up (add the branch)
--   unknown_bank offer/bank not set up (add the bank)
--   no_share     bank known but no share rule applies (set the share)
-- Bank = the bank token in the offer name (e.g. BARANH-HBL-20%-C5K-W -> HBL);
-- the card's own bank name is only a fallback.
-- Share = most specific rule: BIN prefix > MID > company group > bank-wide,
-- newest effective_from wins, judged on the swipe date.
CREATE OR REPLACE VIEW public.ba_tx_resolved WITH (security_invoker = true) AS
SELECT s.*,
  CASE WHEN s.status = 'counted' THEN round(s.discount * s.share_pct / 100, 2) END AS bank_amount,
  CASE WHEN s.status = 'counted' THEN s.discount - round(s.discount * s.share_pct / 100, 2) END AS our_amount
FROM (
  SELECT j.*,
    CASE
      WHEN j.trnx_type = 'Void' THEN 'void_row'
      WHEN EXISTS (
        SELECT 1 FROM public.ba_transactions v
        JOIN public.ba_uploads vu ON vu.id = v.upload_id AND vu.status = 'active'
        WHERE v.trnx_type = 'Void' AND v.ref_void = j.ref_no
      ) THEN 'voided'
      WHEN j.trnx_type = 'Not Authorized' THEN 'declined'
      WHEN j.trnx_type = 'Not Availed' THEN 'not_availed'
      WHEN j.trnx_type IS DISTINCT FROM 'Authorized' THEN 'other'
      WHEN COALESCE(j.discount, 0) <= 0 THEN 'no_discount'
      WHEN j.branch_id IS NULL THEN 'unknown_mid'
      WHEN j.bank_id IS NULL THEN 'unknown_bank'
      WHEN j.share_pct IS NULL THEN 'no_share'
      ELSE 'counted'
    END AS status
  FROM (
    SELECT
      t.id AS tx_id, t.upload_id, t.ref_no, t.discount_name, t.type_pct, t.redeem_at,
      date_trunc('month', t.redeem_at)::date AS tx_month,
      t.mid, t.card_number, t.apr_code, t.card_bank_name, t.scheme,
      t.entered AS bill_amount, t.pre_tax, t.tax, t.discount, t.actual, t.trnx_type, t.res_code, t.ref_void,
      br.id AS branch_id, br.name AS branch_name, br.group_code, br.sort_order AS branch_sort,
      bk.id AS bank_id, bk.short_name AS bank_short, bk.name AS bank_name, bk.sort_order AS bank_sort,
      rule.id AS rule_id, rule.bank_share_pct AS share_pct,
      (substring(upper(t.discount_name) from '-C([0-9]+(?:\.[0-9]+)?)K?(?:-|$)'))::numeric * 1000 AS cap_amount
    FROM public.ba_transactions t
    JOIN public.ba_uploads u ON u.id = t.upload_id AND u.status = 'active'
    LEFT JOIN public.ba_mids mm ON mm.mid = t.mid
    LEFT JOIN public.ba_branches br ON br.id = mm.branch_id
    LEFT JOIN LATERAL (
      SELECT b.id, b.short_name, b.name, b.sort_order
      FROM public.ba_banks b
      WHERE b.active
        AND ( b.offer_code = ANY (string_to_array(upper(t.discount_name), '-'))
              OR b.id = (SELECT a.bank_id FROM public.ba_bank_aliases a WHERE a.alias = upper(btrim(t.card_bank_name))) )
      ORDER BY (b.offer_code = ANY (string_to_array(upper(t.discount_name), '-'))) DESC, b.sort_order
      LIMIT 1
    ) bk ON true
    LEFT JOIN LATERAL (
      SELECT r.id, r.bank_share_pct
      FROM public.ba_share_rules r
      WHERE r.bank_id = bk.id
        AND r.effective_from <= t.redeem_at::date
        AND (r.effective_to IS NULL OR r.effective_to >= t.redeem_at::date)
        AND (r.group_code IS NULL OR r.group_code = br.group_code)
        AND (r.mid IS NULL OR r.mid = t.mid)
        AND (r.bin_prefix IS NULL OR t.card_number LIKE r.bin_prefix || '%')
      ORDER BY COALESCE(length(r.bin_prefix), 0) DESC,
               (r.mid IS NOT NULL) DESC,
               (r.group_code IS NOT NULL) DESC,
               r.effective_from DESC, r.created_at DESC
      LIMIT 1
    ) rule ON true
  ) j
) s;

REVOKE ALL ON public.ba_tx_resolved FROM anon, authenticated;

-- ── Upload: check, then import ────────────────────────────────────
CREATE OR REPLACE FUNCTION public.ba_upload_check(p_source text, p_from date, p_to date)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT jsonb_build_object(
    'same_period', (SELECT jsonb_build_object('id', u.id, 'rows', u.row_count, 'uploaded_at', u.uploaded_at, 'uploaded_by', u.uploaded_by)
                    FROM ba_uploads u WHERE u.status = 'active' AND upper(u.source_name) = upper(p_source)
                      AND u.period_from = p_from AND u.period_to = p_to LIMIT 1),
    'overlap', (SELECT jsonb_build_object('id', u.id, 'period_from', u.period_from, 'period_to', u.period_to)
                FROM ba_uploads u WHERE u.status = 'active' AND upper(u.source_name) = upper(p_source)
                  AND NOT (u.period_from = p_from AND u.period_to = p_to)
                  AND u.period_from <= p_to AND u.period_to >= p_from LIMIT 1),
    'sent_claims', (SELECT count(*) FROM ba_claims c
                    WHERE c.month = date_trunc('month', p_from)::date AND c.status NOT IN ('draft','cancelled'))
  );
$$;

CREATE OR REPLACE FUNCTION public.ba_import_upload(
  p_source text, p_from date, p_to date, p_file text, p_by text, p_rows jsonb, p_replace boolean
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_month date := date_trunc('month', p_from)::date;
  v_id uuid := gen_random_uuid();
  v_old uuid;
  v_n int;
BEGIN
  IF p_rows IS NULL OR jsonb_typeof(p_rows) <> 'array' OR jsonb_array_length(p_rows) = 0 THEN
    RAISE EXCEPTION 'NO_ROWS';
  END IF;
  IF EXISTS (SELECT 1 FROM ba_uploads u WHERE u.status = 'active' AND upper(u.source_name) = upper(p_source)
             AND NOT (u.period_from = p_from AND u.period_to = p_to)
             AND u.period_from <= p_to AND u.period_to >= p_from) THEN
    RAISE EXCEPTION 'PERIOD_OVERLAP';
  END IF;
  SELECT u.id INTO v_old FROM ba_uploads u
   WHERE u.status = 'active' AND upper(u.source_name) = upper(p_source) AND u.period_from = p_from AND u.period_to = p_to;
  IF v_old IS NOT NULL THEN
    IF NOT COALESCE(p_replace, false) THEN RAISE EXCEPTION 'REPLACE_REQUIRED'; END IF;
    IF EXISTS (SELECT 1 FROM ba_claims c WHERE c.month = v_month AND c.status NOT IN ('draft','cancelled')) THEN
      RAISE EXCEPTION 'CLAIM_ALREADY_SENT';
    END IF;
    UPDATE ba_uploads SET status = 'superseded', superseded_at = now(), superseded_by = v_id WHERE id = v_old;
    DELETE FROM ba_claims c WHERE c.month = v_month AND c.status = 'draft';
  END IF;

  INSERT INTO ba_uploads (id, source_name, period_from, period_to, month, file_name, uploaded_by)
  VALUES (v_id, p_source, p_from, p_to, v_month, p_file, p_by);

  INSERT INTO ba_transactions (upload_id, ref_no, discount_name, type_pct, redeem_at, mid, tid, card_number, bin,
    card_bank_name, scheme, entered, pre_tax, tax, discount, tip, actual, trnx_type, res_code, apr_code, ref_void)
  SELECT v_id, r.ref_no, r.discount_name, r.type_pct, r.redeem_at::timestamp, r.mid, r.tid, r.card_number, r.bin,
    r.card_bank, r.scheme, COALESCE(r.entered,0), COALESCE(r.pre_tax,0), COALESCE(r.tax,0), COALESCE(r.discount,0),
    COALESCE(r.tip,0), COALESCE(r.actual,0), r.trnx_type, r.res_code, r.apr_code, NULLIF(r.ref_void,'')
  FROM jsonb_to_recordset(p_rows) AS r(
    ref_no text, discount_name text, type_pct numeric, redeem_at text, mid text, tid text, card_number text, bin text,
    card_bank text, scheme text, entered numeric, pre_tax numeric, tax numeric, discount numeric, tip numeric,
    actual numeric, trnx_type text, res_code text, apr_code text, ref_void text)
  WHERE r.ref_no IS NOT NULL AND r.redeem_at IS NOT NULL
  ON CONFLICT (upload_id, ref_no) DO NOTHING;
  GET DIAGNOSTICS v_n = ROW_COUNT;

  UPDATE ba_uploads SET row_count = v_n WHERE id = v_id;
  RETURN jsonb_build_object('upload_id', v_id, 'rows', v_n, 'replaced_upload_id', v_old, 'month', v_month);
END $$;

CREATE OR REPLACE FUNCTION public.ba_uploads_list()
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT COALESCE(jsonb_agg(jsonb_build_object(
    'id', u.id, 'source', u.source_name, 'month', u.month, 'period_from', u.period_from, 'period_to', u.period_to,
    'rows', u.row_count, 'file', u.file_name, 'status', u.status, 'uploaded_by', u.uploaded_by, 'uploaded_at', u.uploaded_at
  ) ORDER BY u.month DESC, u.uploaded_at DESC), '[]'::jsonb)
  FROM ba_uploads u;
$$;

CREATE OR REPLACE FUNCTION public.ba_months()
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT COALESCE(jsonb_agg(m.month ORDER BY m.month DESC), '[]'::jsonb)
  FROM (SELECT DISTINCT u.month FROM ba_uploads u WHERE u.status = 'active') m;
$$;

-- ── Month views ───────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.ba_month_shares_in_use(p_month date)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT COALESCE(jsonb_agg(row_to_json(q)::jsonb ORDER BY q.bank_sort, q.group_sort, q.share_pct DESC), '[]'::jsonb)
  FROM (
    SELECT t.bank_short, t.bank_name, t.bank_sort, g.label AS group_label, g.sort_order AS group_sort, t.group_code,
           t.share_pct, t.rule_id, r.bin_prefix, r.mid AS rule_mid, r.effective_from, r.note,
           count(*) AS swipes, sum(t.discount) AS discount, sum(t.bank_amount) AS bank_amount, sum(t.our_amount) AS our_amount
    FROM ba_tx_resolved t
    JOIN ba_groups g ON g.code = t.group_code
    JOIN ba_share_rules r ON r.id = t.rule_id
    WHERE t.tx_month = p_month AND t.status = 'counted'
    GROUP BY t.bank_short, t.bank_name, t.bank_sort, g.label, g.sort_order, t.group_code, t.share_pct, t.rule_id,
             r.bin_prefix, r.mid, r.effective_from, r.note
  ) q;
$$;

CREATE OR REPLACE FUNCTION public.ba_month_overview(p_month date)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  WITH t AS (SELECT * FROM ba_tx_resolved WHERE tx_month = p_month),
  bank_rows AS (
    SELECT b.sort_order, b.id AS bank_id, b.name, b.short_name,
      COALESCE(a.swipes,0) AS swipes, COALESCE(a.bill,0) AS bill, COALESCE(a.discount,0) AS discount,
      COALESCE(a.bank_owes,0) AS bank_owes, COALESCE(a.we_carry,0) AS we_carry,
      c.id AS claim_id, c.claim_no, c.status AS claim_status, c.bank_total AS claim_total, c.paid_total, c.sent_at
    FROM ba_banks b
    LEFT JOIN (
      SELECT bank_id, count(*) AS swipes, sum(bill_amount) AS bill, sum(discount) AS discount,
             sum(bank_amount) AS bank_owes, sum(our_amount) AS we_carry
      FROM t WHERE status = 'counted' GROUP BY bank_id
    ) a ON a.bank_id = b.id
    LEFT JOIN ba_claims c ON c.bank_id = b.id AND c.month = p_month AND c.status <> 'cancelled'
    WHERE a.bank_id IS NOT NULL OR c.id IS NOT NULL
  )
  SELECT jsonb_build_object(
    'month', p_month,
    'confirmed', (SELECT jsonb_build_object('by', c.confirmed_by, 'at', c.confirmed_at) FROM ba_month_confirmations c WHERE c.month = p_month),
    'uploads', COALESCE((SELECT jsonb_agg(jsonb_build_object('id', u.id, 'source', u.source_name, 'period_from', u.period_from,
                 'period_to', u.period_to, 'rows', u.row_count, 'file', u.file_name, 'uploaded_by', u.uploaded_by, 'uploaded_at', u.uploaded_at)
                 ORDER BY u.uploaded_at) FROM ba_uploads u WHERE u.status = 'active' AND u.month = p_month), '[]'::jsonb),
    'banks', COALESCE((SELECT jsonb_agg(to_jsonb(x) - 'sort_order' ORDER BY x.sort_order) FROM bank_rows x), '[]'::jsonb),
    'totals', (SELECT jsonb_build_object('swipes', COALESCE(sum(swipes),0), 'bill', COALESCE(sum(bill),0),
                'discount', COALESCE(sum(discount),0), 'bank_owes', COALESCE(sum(bank_owes),0), 'we_carry', COALESCE(sum(we_carry),0),
                'paid', COALESCE(sum(paid_total),0)) FROM bank_rows),
    'issues', COALESCE((SELECT jsonb_agg(jsonb_build_object('status', i.status, 'swipes', i.swipes, 'discount', i.discount))
                FROM (SELECT status, count(*) AS swipes, sum(discount) AS discount FROM t
                      WHERE status IN ('no_share','unknown_mid','unknown_bank') GROUP BY status) i), '[]'::jsonb),
    'funnel', COALESCE((SELECT jsonb_object_agg(f.status, jsonb_build_object('swipes', f.swipes, 'bill', f.bill))
                FROM (SELECT status, count(*) AS swipes, sum(bill_amount) AS bill FROM t GROUP BY status) f), '{}'::jsonb)
  );
$$;

CREATE OR REPLACE FUNCTION public.ba_month_by_branch(p_month date)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT COALESCE(jsonb_agg(row_to_json(q)::jsonb ORDER BY q.branch_sort, q.bank_sort), '[]'::jsonb)
  FROM (
    SELECT t.branch_id, t.branch_name, t.group_code, t.branch_sort, t.bank_short, t.bank_sort,
           count(*) AS swipes, sum(t.bill_amount) AS bill, sum(t.discount) AS discount,
           sum(t.bank_amount) AS bank_owes, sum(t.our_amount) AS we_carry
    FROM ba_tx_resolved t
    WHERE t.tx_month = p_month AND t.status = 'counted'
    GROUP BY t.branch_id, t.branch_name, t.group_code, t.branch_sort, t.bank_short, t.bank_sort
  ) q;
$$;

CREATE OR REPLACE FUNCTION public.ba_month_exceptions(p_month date)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  WITH t AS (SELECT * FROM ba_tx_resolved WHERE tx_month = p_month)
  SELECT jsonb_build_object(
    'issues', COALESCE((SELECT jsonb_agg(row_to_json(q)::jsonb ORDER BY q.status, q.discount DESC) FROM (
        SELECT status, bank_short, group_code, mid, branch_name, card_bank_name, count(*) AS swipes, sum(discount) AS discount
        FROM t WHERE status IN ('no_share','unknown_mid','unknown_bank')
        GROUP BY status, bank_short, group_code, mid, branch_name, card_bank_name) q), '[]'::jsonb),
    'voids', COALESCE((SELECT jsonb_agg(row_to_json(q)::jsonb ORDER BY q.redeem_at) FROM (
        SELECT v.ref_no AS void_ref, v.ref_void AS original_ref, to_char(v.redeem_at, 'DD/Mon/YYYY HH24:MI') AS redeem_at,
               v.branch_name, v.bank_short, o.bill_amount AS original_bill, o.discount AS original_discount
        FROM t v LEFT JOIN t o ON o.ref_no = v.ref_void
        WHERE v.status = 'void_row') q), '[]'::jsonb),
    'card_bank_mismatch', COALESCE((SELECT jsonb_agg(row_to_json(q)::jsonb ORDER BY q.discount DESC) FROM (
        SELECT c.bank_short AS claimed_from, c.card_bank_name, count(*) AS swipes, sum(c.discount) AS discount
        FROM t c
        WHERE c.status = 'counted'
          AND c.bank_id IS DISTINCT FROM (SELECT a.bank_id FROM ba_bank_aliases a WHERE a.alias = upper(btrim(c.card_bank_name)))
        GROUP BY c.bank_short, c.card_bank_name) q), '[]'::jsonb)
  );
$$;

CREATE OR REPLACE FUNCTION public.ba_month_analysis(p_month date)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  WITH t AS (SELECT * FROM ba_tx_resolved WHERE tx_month = p_month),
  c AS (SELECT * FROM t WHERE status = 'counted'),
  card AS (
    SELECT card_number, max(bank_short) AS bank_short, count(*) AS swipes, sum(discount) AS discount, sum(bank_amount) AS bank_owes
    FROM c GROUP BY card_number
  )
  SELECT jsonb_build_object(
    'kpis', (SELECT jsonb_build_object(
        'swipes', count(*), 'bill', COALESCE(sum(bill_amount),0), 'discount', COALESCE(sum(discount),0),
        'bank_owes', COALESCE(sum(bank_amount),0), 'we_carry', COALESCE(sum(our_amount),0),
        'avg_bill', COALESCE(round(avg(bill_amount),2),0),
        'discount_rate_pct', CASE WHEN sum(bill_amount) > 0 THEN round(sum(discount) / sum(bill_amount) * 100, 2) ELSE 0 END,
        'bank_cover_pct', CASE WHEN sum(discount) > 0 THEN round(sum(bank_amount) / sum(discount) * 100, 1) ELSE 0 END,
        'distinct_cards', count(DISTINCT card_number),
        'cap_hits', count(*) FILTER (WHERE cap_amount IS NOT NULL AND discount >= cap_amount - 0.01),
        'cap_hit_discount', COALESCE(sum(discount) FILTER (WHERE cap_amount IS NOT NULL AND discount >= cap_amount - 0.01), 0)
      ) FROM c),
    'funnel', COALESCE((SELECT jsonb_agg(jsonb_build_object('status', f.status, 'swipes', f.swipes, 'bill', f.bill) ORDER BY f.swipes DESC)
                FROM (SELECT status, count(*) AS swipes, COALESCE(sum(bill_amount),0) AS bill FROM t
                      WHERE status IN ('counted','declined','not_availed','voided','no_discount') GROUP BY status) f), '[]'::jsonb),
    'by_bank', COALESCE((SELECT jsonb_agg(row_to_json(q)::jsonb ORDER BY q.discount DESC) FROM (
        SELECT bank_short, count(*) AS swipes, sum(bill_amount) AS bill, sum(discount) AS discount,
               sum(bank_amount) AS bank_owes, sum(our_amount) AS we_carry,
               CASE WHEN sum(bill_amount) > 0 THEN round(sum(discount) / sum(bill_amount) * 100, 2) ELSE 0 END AS discount_rate_pct
        FROM c GROUP BY bank_short) q), '[]'::jsonb),
    'by_offer', COALESCE((SELECT jsonb_agg(row_to_json(q)::jsonb ORDER BY q.discount DESC) FROM (
        SELECT discount_name, max(bank_short) AS bank_short, count(*) AS swipes, sum(bill_amount) AS bill, sum(discount) AS discount,
               sum(bank_amount) AS bank_owes, sum(our_amount) AS we_carry,
               count(*) FILTER (WHERE cap_amount IS NOT NULL AND discount >= cap_amount - 0.01) AS cap_hits
        FROM c GROUP BY discount_name) q), '[]'::jsonb),
    'by_day', COALESCE((SELECT jsonb_agg(row_to_json(q)::jsonb ORDER BY q.day) FROM (
        SELECT redeem_at::date AS day, count(*) AS swipes, sum(bill_amount) AS bill, sum(discount) AS discount, sum(our_amount) AS we_carry
        FROM c GROUP BY redeem_at::date) q), '[]'::jsonb),
    'by_hour', COALESCE((SELECT jsonb_agg(row_to_json(q)::jsonb ORDER BY q.hour) FROM (
        SELECT extract(hour FROM redeem_at)::int AS hour, count(*) AS swipes, sum(discount) AS discount
        FROM c GROUP BY extract(hour FROM redeem_at)::int) q), '[]'::jsonb),
    'top_cards', COALESCE((SELECT jsonb_agg(row_to_json(q)::jsonb ORDER BY q.discount DESC) FROM (
        SELECT cd.card_number, cd.bank_short, cd.swipes, cd.discount, cd.bank_owes,
               round(cd.discount / NULLIF((SELECT sum(discount) FROM c), 0) * 100, 1) AS pct_of_total
        FROM card cd ORDER BY cd.discount DESC LIMIT 15) q), '[]'::jsonb),
    'repeat_cards', (SELECT jsonb_build_object('cards', count(*), 'swipes', COALESCE(sum(swipes),0), 'discount', COALESCE(sum(discount),0))
                     FROM card WHERE swipes >= 5)
  );
$$;

-- ── Month shares confirmation ─────────────────────────────────────
CREATE OR REPLACE FUNCTION public.ba_confirm_month_shares(p_month date, p_by text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_snap jsonb;
BEGIN
  IF p_month <> date_trunc('month', p_month)::date THEN RAISE EXCEPTION 'BAD_MONTH'; END IF;
  v_snap := ba_month_shares_in_use(p_month);
  INSERT INTO ba_month_confirmations (month, confirmed_by, confirmed_at, rules_snapshot)
  VALUES (p_month, p_by, now(), v_snap)
  ON CONFLICT (month) DO UPDATE SET confirmed_by = EXCLUDED.confirmed_by, confirmed_at = now(), rules_snapshot = EXCLUDED.rules_snapshot;
  RETURN jsonb_build_object('month', p_month, 'confirmed_by', p_by);
END $$;

-- ── Share rules: change a share from a date (never edits history) ─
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
  RETURN jsonb_build_object('rule_id', v_new, 'ended_previous', v_ended);
END $$;

CREATE OR REPLACE FUNCTION public.ba_end_share(p_rule_id uuid, p_to date)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  UPDATE ba_share_rules r SET effective_to = p_to WHERE r.id = p_rule_id AND r.effective_from <= p_to;
  IF NOT FOUND THEN RAISE EXCEPTION 'RULE_NOT_FOUND_OR_BAD_DATE'; END IF;
  RETURN jsonb_build_object('rule_id', p_rule_id, 'effective_to', p_to);
END $$;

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
    'contacts', (SELECT COALESCE(jsonb_agg(to_jsonb(c) ORDER BY c.created_at), '[]'::jsonb) FROM ba_bank_contacts c WHERE c.active)
  );
$$;

-- ── Claims ────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.ba_generate_claims(p_month date, p_by text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  r record; v_claim uuid; v_old record; v_no text;
  v_generated jsonb := '[]'::jsonb; v_skipped jsonb := '[]'::jsonb;
BEGIN
  IF p_month <> date_trunc('month', p_month)::date THEN RAISE EXCEPTION 'BAD_MONTH'; END IF;
  IF NOT EXISTS (SELECT 1 FROM ba_month_confirmations c WHERE c.month = p_month) THEN
    RAISE EXCEPTION 'SHARES_NOT_CONFIRMED';
  END IF;
  FOR r IN
    SELECT q.bank_id AS bank_id, q.bank_short AS bank_short
    FROM (SELECT DISTINCT t.bank_id, t.bank_short FROM ba_tx_resolved t WHERE t.tx_month = p_month AND t.status = 'counted') q
    ORDER BY q.bank_short
  LOOP
    SELECT c.id AS id, c.status AS status INTO v_old
      FROM ba_claims c WHERE c.bank_id = r.bank_id AND c.month = p_month AND c.status <> 'cancelled';
    IF FOUND THEN
      IF v_old.status <> 'draft' THEN
        v_skipped := v_skipped || jsonb_build_object('bank', r.bank_short, 'reason', 'already ' || v_old.status);
        CONTINUE;
      END IF;
      DELETE FROM ba_claims WHERE id = v_old.id;
    END IF;
    v_no := 'BA-' || to_char(p_month, 'YYYYMM') || '-' || r.bank_short;
    INSERT INTO ba_claims (claim_no, bank_id, month, generated_by) VALUES (v_no, r.bank_id, p_month, p_by) RETURNING id INTO v_claim;
    INSERT INTO ba_claim_lines (claim_id, tx_id, branch_id, group_code, mid, redeem_at, card_number, apr_code, bill_amount,
      discount, discount_pct, pre_tax, tax, actual, share_pct, rule_id, bank_amount, our_amount)
    SELECT v_claim, t.tx_id, t.branch_id, t.group_code, t.mid, t.redeem_at, t.card_number, t.apr_code, t.bill_amount,
      t.discount, t.type_pct, t.pre_tax, t.tax, t.actual, t.share_pct, t.rule_id, t.bank_amount, t.our_amount
    FROM ba_tx_resolved t
    WHERE t.tx_month = p_month AND t.status = 'counted' AND t.bank_id = r.bank_id;
    UPDATE ba_claims c SET
      line_count     = (SELECT count(*) FROM ba_claim_lines l WHERE l.claim_id = c.id),
      bill_total     = (SELECT COALESCE(sum(l.bill_amount),0) FROM ba_claim_lines l WHERE l.claim_id = c.id),
      discount_total = (SELECT COALESCE(sum(l.discount),0) FROM ba_claim_lines l WHERE l.claim_id = c.id),
      bank_total     = (SELECT COALESCE(sum(l.bank_amount),0) FROM ba_claim_lines l WHERE l.claim_id = c.id),
      our_total      = (SELECT COALESCE(sum(l.our_amount),0) FROM ba_claim_lines l WHERE l.claim_id = c.id)
    WHERE c.id = v_claim;
    INSERT INTO ba_claim_events (claim_id, event, detail, by_email) VALUES (v_claim, 'generated', jsonb_build_object('claim_no', v_no), p_by);
    v_generated := v_generated || jsonb_build_object('bank', r.bank_short, 'claim_id', v_claim, 'claim_no', v_no);
  END LOOP;
  RETURN jsonb_build_object('generated', v_generated, 'skipped', v_skipped);
END $$;

CREATE OR REPLACE FUNCTION public.ba_claim_list(p_month date DEFAULT NULL)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT COALESCE(jsonb_agg(row_to_json(q)::jsonb ORDER BY q.month DESC, q.bank_sort), '[]'::jsonb)
  FROM (
    SELECT c.id, c.claim_no, c.month, b.short_name AS bank_short, b.name AS bank_name, b.sort_order AS bank_sort, c.status,
           c.line_count, c.discount_total, c.bank_total, c.our_total, c.paid_total, (c.bank_total - c.paid_total) AS balance,
           c.generated_at, c.sent_at, c.sent_to, c.last_reminder_at,
           CASE WHEN c.sent_at IS NOT NULL AND c.status IN ('sent','part_paid')
                THEN (current_date - c.sent_at::date) END AS days_since_sent,
           (c.status IN ('sent','part_paid') AND c.sent_at < now() - interval '30 days') AS overdue
    FROM ba_claims c JOIN ba_banks b ON b.id = c.bank_id
    WHERE c.status <> 'cancelled' AND (p_month IS NULL OR c.month = p_month)
  ) q;
$$;

CREATE OR REPLACE FUNCTION public.ba_claim_detail(p_claim_id uuid, p_with_lines boolean DEFAULT true)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT jsonb_build_object(
    'claim', (SELECT to_jsonb(c) || jsonb_build_object('bank_name', b.name, 'bank_short', b.short_name, 'balance', c.bank_total - c.paid_total)
              FROM ba_claims c JOIN ba_banks b ON b.id = c.bank_id WHERE c.id = p_claim_id),
    'branches', COALESCE((SELECT jsonb_agg(to_jsonb(x) - 'branch_sort' ORDER BY x.branch_sort) FROM (
        SELECT br.sort_order AS branch_sort, br.id AS branch_id, br.name AS branch_name, br.group_code,
               count(*) AS swipes, sum(l.bill_amount) AS bill_amount, sum(l.discount) AS discount, sum(l.pre_tax) AS pre_tax,
               sum(l.tax) AS tax, sum(l.actual) AS actual, sum(l.bank_amount) AS bank_amount, sum(l.our_amount) AS our_amount,
               CASE WHEN p_with_lines THEN (
                 SELECT jsonb_agg(jsonb_build_object(
                   'redeem_at', to_char(l2.redeem_at, 'DD/Mon/YYYY HH24:MI:SS'), 'card_number', l2.card_number, 'apr_code', l2.apr_code,
                   'bill_amount', l2.bill_amount, 'discount', l2.discount, 'discount_pct', l2.discount_pct, 'pre_tax', l2.pre_tax,
                   'tax', l2.tax, 'actual', l2.actual, 'share_pct', l2.share_pct, 'bank_amount', l2.bank_amount, 'our_amount', l2.our_amount)
                   ORDER BY l2.redeem_at, l2.id)
                 FROM ba_claim_lines l2 WHERE l2.claim_id = p_claim_id AND l2.branch_id = br.id) END AS lines
        FROM ba_claim_lines l JOIN ba_branches br ON br.id = l.branch_id
        WHERE l.claim_id = p_claim_id
        GROUP BY br.id, br.name, br.group_code, br.sort_order) x), '[]'::jsonb),
    'payments', COALESCE((SELECT jsonb_agg(to_jsonb(p) ORDER BY p.received_on, p.recorded_at) FROM ba_claim_payments p WHERE p.claim_id = p_claim_id), '[]'::jsonb),
    'events', COALESCE((SELECT jsonb_agg(to_jsonb(e) ORDER BY e.at DESC) FROM ba_claim_events e WHERE e.claim_id = p_claim_id), '[]'::jsonb),
    'contacts', COALESCE((SELECT jsonb_agg(to_jsonb(k) ORDER BY k.is_primary DESC, k.created_at) FROM ba_bank_contacts k
                          WHERE k.active AND k.bank_id = (SELECT c.bank_id FROM ba_claims c WHERE c.id = p_claim_id)), '[]'::jsonb)
  );
$$;

CREATE OR REPLACE FUNCTION public.ba_log_event(p_claim_id uuid, p_event text, p_detail jsonb, p_by text)
RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path = public AS $$
  INSERT INTO ba_claim_events (claim_id, event, detail, by_email) VALUES (p_claim_id, p_event, p_detail, p_by);
$$;

CREATE OR REPLACE FUNCTION public.ba_mark_sent(p_claim_id uuid, p_to text[], p_by text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_status text;
BEGIN
  SELECT c.status INTO v_status FROM ba_claims c WHERE c.id = p_claim_id;
  IF v_status IS NULL THEN RAISE EXCEPTION 'CLAIM_NOT_FOUND'; END IF;
  IF v_status = 'cancelled' THEN RAISE EXCEPTION 'CLAIM_CANCELLED'; END IF;
  IF v_status = 'draft' THEN
    UPDATE ba_claims SET status = 'sent', sent_at = now(), sent_by = p_by, sent_to = p_to WHERE id = p_claim_id;
    INSERT INTO ba_claim_events (claim_id, event, detail, by_email) VALUES (p_claim_id, 'sent', jsonb_build_object('to', p_to), p_by);
  ELSE
    UPDATE ba_claims SET last_reminder_at = now(), sent_to = p_to WHERE id = p_claim_id;
    INSERT INTO ba_claim_events (claim_id, event, detail, by_email) VALUES (p_claim_id, 'resent', jsonb_build_object('to', p_to), p_by);
  END IF;
  RETURN jsonb_build_object('claim_id', p_claim_id, 'status', (SELECT c.status FROM ba_claims c WHERE c.id = p_claim_id));
END $$;

CREATE OR REPLACE FUNCTION public.ba_refresh_claim_paid(p_claim_id uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_paid numeric; v_total numeric; v_status text;
BEGIN
  SELECT COALESCE(sum(p.amount),0) INTO v_paid FROM ba_claim_payments p WHERE p.claim_id = p_claim_id AND NOT p.voided;
  SELECT c.bank_total, c.status INTO v_total, v_status FROM ba_claims c WHERE c.id = p_claim_id;
  UPDATE ba_claims SET paid_total = v_paid,
    status = CASE WHEN v_status IN ('draft','cancelled') THEN v_status
                  WHEN v_paid >= v_total - 0.005 AND v_paid > 0 THEN 'paid'
                  WHEN v_paid > 0 THEN 'part_paid'
                  ELSE 'sent' END
  WHERE id = p_claim_id;
END $$;

CREATE OR REPLACE FUNCTION public.ba_record_payment(
  p_claim_id uuid, p_amount numeric, p_received_on date, p_reference text, p_note text, p_by text
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_status text; v_id uuid;
BEGIN
  SELECT c.status INTO v_status FROM ba_claims c WHERE c.id = p_claim_id;
  IF v_status IS NULL THEN RAISE EXCEPTION 'CLAIM_NOT_FOUND'; END IF;
  IF v_status IN ('draft','cancelled') THEN RAISE EXCEPTION 'CLAIM_NOT_SENT'; END IF;
  IF p_amount IS NULL OR p_amount <= 0 THEN RAISE EXCEPTION 'BAD_AMOUNT'; END IF;
  INSERT INTO ba_claim_payments (claim_id, amount, received_on, reference, note, recorded_by)
  VALUES (p_claim_id, p_amount, p_received_on, p_reference, p_note, p_by) RETURNING id INTO v_id;
  PERFORM ba_refresh_claim_paid(p_claim_id);
  INSERT INTO ba_claim_events (claim_id, event, detail, by_email)
  VALUES (p_claim_id, 'payment', jsonb_build_object('amount', p_amount, 'received_on', p_received_on, 'reference', p_reference), p_by);
  RETURN jsonb_build_object('payment_id', v_id, 'claim', (SELECT jsonb_build_object('status', c.status, 'paid_total', c.paid_total,
           'balance', c.bank_total - c.paid_total) FROM ba_claims c WHERE c.id = p_claim_id));
END $$;

CREATE OR REPLACE FUNCTION public.ba_void_payment(p_payment_id uuid, p_by text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_claim uuid;
BEGIN
  UPDATE ba_claim_payments SET voided = true WHERE id = p_payment_id AND NOT voided RETURNING claim_id INTO v_claim;
  IF v_claim IS NULL THEN RAISE EXCEPTION 'PAYMENT_NOT_FOUND'; END IF;
  PERFORM ba_refresh_claim_paid(v_claim);
  INSERT INTO ba_claim_events (claim_id, event, detail, by_email) VALUES (v_claim, 'payment_voided', jsonb_build_object('payment_id', p_payment_id), p_by);
  RETURN jsonb_build_object('claim_id', v_claim);
END $$;

CREATE OR REPLACE FUNCTION public.ba_cancel_claim(p_claim_id uuid, p_reason text, p_by text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM ba_claim_payments p WHERE p.claim_id = p_claim_id AND NOT p.voided) THEN RAISE EXCEPTION 'HAS_PAYMENTS'; END IF;
  UPDATE ba_claims SET status = 'cancelled' WHERE id = p_claim_id AND status <> 'cancelled';
  IF NOT FOUND THEN RAISE EXCEPTION 'CLAIM_NOT_FOUND'; END IF;
  INSERT INTO ba_claim_events (claim_id, event, detail, by_email) VALUES (p_claim_id, 'cancelled', jsonb_build_object('reason', p_reason), p_by);
  RETURN jsonb_build_object('claim_id', p_claim_id);
END $$;

-- ── Lock the functions to the service role ────────────────────────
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
