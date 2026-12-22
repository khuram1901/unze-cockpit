-- 306l: one claim (= one Excel invoice) per BANK per COMPANY per month.
-- Companies = ba_groups: Baranh, Haute Dolci (HD), K&K Jhang, Elysian Sweets.
-- Decision by Khuram 22/12/2026: the bank file must not merge companies.
-- Only draft claims existed (6, nothing sent, no payments) so they are regenerated; no sent claim is touched.
-- Also: month filter on the claims summary and upload history.

ALTER TABLE public.ba_claims ADD COLUMN IF NOT EXISTS group_code text;
DROP INDEX IF EXISTS public.ba_claims_bank_month_uq;
CREATE UNIQUE INDEX IF NOT EXISTS ba_claims_bank_month_group_uq
  ON public.ba_claims (bank_id, month, group_code) WHERE status <> 'cancelled';

CREATE OR REPLACE FUNCTION public.ba_generate_claims(p_month date, p_by text)
 RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $function$
DECLARE
  r record; v_claim uuid; v_old record; v_no text;
  v_generated jsonb := '[]'::jsonb; v_skipped jsonb := '[]'::jsonb;
BEGIN
  IF p_month <> date_trunc('month', p_month)::date THEN RAISE EXCEPTION 'BAD_MONTH'; END IF;
  IF NOT EXISTS (SELECT 1 FROM ba_month_confirmations c WHERE c.month = p_month) THEN
    RAISE EXCEPTION 'SHARES_NOT_CONFIRMED';
  END IF;
  -- old combined drafts (one per bank, no company) are replaced by the per-company claims
  DELETE FROM ba_claims c WHERE c.month = p_month AND c.group_code IS NULL AND c.status = 'draft';
  FOR r IN
    SELECT DISTINCT t.bank_id AS bank_id, t.bank_short AS bank_short, t.group_code AS group_code, t.bank_sort AS bank_sort
    FROM ba_tx_resolved t WHERE t.tx_month = p_month AND t.status = 'counted'
    ORDER BY t.bank_sort, t.group_code
  LOOP
    IF EXISTS (SELECT 1 FROM ba_claims c WHERE c.bank_id = r.bank_id AND c.month = p_month AND c.group_code IS NULL AND c.status <> 'cancelled') THEN
      v_skipped := v_skipped || jsonb_build_object('bank', r.bank_short, 'company', r.group_code, 'reason', 'an older combined claim was already sent');
      CONTINUE;
    END IF;
    SELECT c.id AS id, c.status AS status INTO v_old
      FROM ba_claims c WHERE c.bank_id = r.bank_id AND c.month = p_month AND c.group_code = r.group_code AND c.status <> 'cancelled';
    IF FOUND THEN
      IF v_old.status <> 'draft' THEN
        v_skipped := v_skipped || jsonb_build_object('bank', r.bank_short, 'company', r.group_code, 'reason', 'already ' || v_old.status);
        CONTINUE;
      END IF;
      DELETE FROM ba_claims WHERE id = v_old.id;
    END IF;
    v_no := 'BA-' || to_char(p_month, 'YYYYMM') || '-' || r.bank_short || '-' || r.group_code;
    INSERT INTO ba_claims (claim_no, bank_id, month, group_code, generated_by) VALUES (v_no, r.bank_id, p_month, r.group_code, p_by) RETURNING id INTO v_claim;
    INSERT INTO ba_claim_lines (claim_id, tx_id, branch_id, group_code, mid, redeem_at, card_number, apr_code, bill_amount,
      discount, discount_pct, pre_tax, tax, actual, share_pct, rule_id, bank_amount, our_amount)
    SELECT v_claim, t.tx_id, t.branch_id, t.group_code, t.mid, t.redeem_at, t.card_number, t.apr_code, t.bill_amount,
      t.discount, t.type_pct, t.pre_tax, t.tax, t.actual, t.share_pct, t.rule_id, t.bank_amount, t.our_amount
    FROM ba_tx_resolved t
    WHERE t.tx_month = p_month AND t.status = 'counted' AND t.bank_id = r.bank_id AND t.group_code = r.group_code;
    UPDATE ba_claims c SET
      line_count     = (SELECT count(*) FROM ba_claim_lines l WHERE l.claim_id = c.id),
      bill_total     = (SELECT COALESCE(sum(l.bill_amount),0) FROM ba_claim_lines l WHERE l.claim_id = c.id),
      discount_total = (SELECT COALESCE(sum(l.discount),0) FROM ba_claim_lines l WHERE l.claim_id = c.id),
      bank_total     = (SELECT COALESCE(sum(l.bank_amount),0) FROM ba_claim_lines l WHERE l.claim_id = c.id),
      our_total      = (SELECT COALESCE(sum(l.our_amount),0) FROM ba_claim_lines l WHERE l.claim_id = c.id)
    WHERE c.id = v_claim;
    INSERT INTO ba_claim_events (claim_id, event, detail, by_email) VALUES (v_claim, 'generated', jsonb_build_object('claim_no', v_no), p_by);
    v_generated := v_generated || jsonb_build_object('bank', r.bank_short, 'company', r.group_code, 'claim_id', v_claim, 'claim_no', v_no);
  END LOOP;
  RETURN jsonb_build_object('generated', v_generated, 'skipped', v_skipped);
END $function$;

CREATE OR REPLACE FUNCTION public.ba_claim_detail(p_claim_id uuid, p_with_lines boolean DEFAULT true)
 RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $function$
  SELECT jsonb_build_object(
    'claim', (SELECT to_jsonb(c) || jsonb_build_object('bank_name', b.name, 'bank_short', b.short_name, 'balance', c.bank_total - c.paid_total,
                'group_label', (SELECT g.label FROM ba_groups g WHERE g.code = c.group_code))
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
$function$;

CREATE OR REPLACE FUNCTION public.ba_claim_list(p_month date DEFAULT NULL::date)
 RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $function$
  SELECT COALESCE(jsonb_agg(row_to_json(q)::jsonb ORDER BY q.month DESC, q.bank_sort, q.group_sort), '[]'::jsonb)
  FROM (
    SELECT c.id, c.claim_no, c.month, b.short_name AS bank_short, b.name AS bank_name, b.sort_order AS bank_sort,
           c.group_code, g.label AS group_label, COALESCE(g.sort_order, 99) AS group_sort, c.status,
           c.line_count, c.discount_total, c.bank_total, c.our_total, c.paid_total, (c.bank_total - c.paid_total) AS balance,
           c.generated_at, c.sent_at, c.sent_to, c.last_reminder_at,
           CASE WHEN c.sent_at IS NOT NULL AND c.status IN ('sent','part_paid')
                THEN (current_date - c.sent_at::date) END AS days_since_sent,
           (c.status IN ('sent','part_paid') AND c.sent_at < now() - interval '30 days') AS overdue
    FROM ba_claims c JOIN ba_banks b ON b.id = c.bank_id LEFT JOIN ba_groups g ON g.code = c.group_code
    WHERE c.status <> 'cancelled' AND (p_month IS NULL OR c.month = p_month)
  ) q;
$function$;

DROP FUNCTION IF EXISTS public.ba_claims_summary();
CREATE OR REPLACE FUNCTION public.ba_claims_summary(p_month date DEFAULT NULL::date)
 RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $function$
  SELECT jsonb_build_object(
    'awaiting_count',   count(*) FILTER (WHERE c.status IN ('sent','part_paid')),
    'awaiting_balance', COALESCE(sum(c.bank_total - c.paid_total) FILTER (WHERE c.status IN ('sent','part_paid')), 0),
    'overdue_count',    count(*) FILTER (WHERE c.status IN ('sent','part_paid') AND c.sent_at < now() - interval '30 days'),
    'overdue_balance',  COALESCE(sum(c.bank_total - c.paid_total) FILTER (WHERE c.status IN ('sent','part_paid') AND c.sent_at < now() - interval '30 days'), 0),
    'draft_count',      count(*) FILTER (WHERE c.status = 'draft')
  )
  FROM ba_claims c WHERE c.status <> 'cancelled' AND (p_month IS NULL OR c.month = p_month);
$function$;

DROP FUNCTION IF EXISTS public.ba_uploads_list();
CREATE OR REPLACE FUNCTION public.ba_uploads_list(p_month date DEFAULT NULL::date)
 RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $function$
  SELECT COALESCE(jsonb_agg(jsonb_build_object(
    'id', u.id, 'source', u.source_name, 'month', u.month, 'period_from', u.period_from, 'period_to', u.period_to,
    'rows', u.row_count, 'file', u.file_name, 'status', u.status, 'uploaded_by', u.uploaded_by, 'uploaded_at', u.uploaded_at
  ) ORDER BY u.month DESC, u.uploaded_at DESC), '[]'::jsonb)
  FROM ba_uploads u WHERE (p_month IS NULL OR u.month = p_month);
$function$;

-- Overview: a bank can now have several claims in a month (one per company).
CREATE OR REPLACE FUNCTION public.ba_month_overview(p_month date)
 RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $function$
  WITH t AS (SELECT * FROM ba_tx_resolved WHERE tx_month = p_month),
  bank_rows AS (
    SELECT b.sort_order, b.id AS bank_id, b.name, b.short_name,
      COALESCE(a.swipes,0) AS swipes, COALESCE(a.bill,0) AS bill, COALESCE(a.discount,0) AS discount,
      COALESCE(a.bank_owes,0) AS bank_owes, COALESCE(a.we_carry,0) AS we_carry,
      (SELECT COALESCE(sum(c.paid_total),0) FROM ba_claims c WHERE c.bank_id = b.id AND c.month = p_month AND c.status <> 'cancelled') AS paid_total,
      (SELECT COALESCE(jsonb_agg(jsonb_build_object('claim_id', c.id, 'claim_no', c.claim_no, 'group_code', c.group_code,
                'group_label', g.label, 'status', c.status, 'total', c.bank_total, 'paid', c.paid_total, 'sent_at', c.sent_at)
                ORDER BY COALESCE(g.sort_order, 99)), '[]'::jsonb)
         FROM ba_claims c LEFT JOIN ba_groups g ON g.code = c.group_code
        WHERE c.bank_id = b.id AND c.month = p_month AND c.status <> 'cancelled') AS claims
    FROM ba_banks b
    LEFT JOIN (
      SELECT bank_id, count(*) AS swipes, sum(bill_amount) AS bill, sum(discount) AS discount,
             sum(bank_amount) AS bank_owes, sum(our_amount) AS we_carry
      FROM t WHERE status = 'counted' GROUP BY bank_id
    ) a ON a.bank_id = b.id
    WHERE a.bank_id IS NOT NULL OR EXISTS (SELECT 1 FROM ba_claims c WHERE c.bank_id = b.id AND c.month = p_month AND c.status <> 'cancelled')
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
$function$;

REVOKE ALL ON FUNCTION public.ba_generate_claims(date, text), public.ba_claim_detail(uuid, boolean), public.ba_claim_list(date),
  public.ba_claims_summary(date), public.ba_uploads_list(date), public.ba_month_overview(date) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.ba_generate_claims(date, text), public.ba_claim_detail(uuid, boolean), public.ba_claim_list(date),
  public.ba_claims_summary(date), public.ba_uploads_list(date), public.ba_month_overview(date) TO service_role;
