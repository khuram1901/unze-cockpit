-- 306j: swipes with no approval code (code reads "null" / blank) are NOT claimed.
-- Decision by Khuram 21/12/2026: no approval code = not approved = not eligible for discount or claim.
-- Replaces the earlier decision (306f) that kept them claimed with a warning.
-- View/function change only: no rows are changed or deleted. The swipes stay in the data with status 'no_approval'.
CREATE OR REPLACE VIEW public.ba_tx_resolved AS
 SELECT tx_id, upload_id, ref_no, discount_name, type_pct, redeem_at, tx_month, mid, card_number, apr_code, card_bank_name, scheme,
    bill_amount, pre_tax, tax, discount, actual, trnx_type, res_code, ref_void, branch_id, branch_name, group_code, branch_sort,
    bank_id, bank_short, bank_name, bank_sort, rule_id, share_pct, cap_amount, status,
    CASE WHEN status = 'counted' THEN round(discount * share_pct / 100::numeric, 2) ELSE NULL::numeric END AS bank_amount,
    CASE WHEN status = 'counted' THEN discount - round(discount * share_pct / 100::numeric, 2) ELSE NULL::numeric END AS our_amount
 FROM ( SELECT j.*,
          CASE
            WHEN j.trnx_type = 'Void' THEN 'void_row'
            WHEN (EXISTS ( SELECT 1 FROM ba_transactions v JOIN ba_uploads vu ON vu.id = v.upload_id AND vu.status = 'active'
                            WHERE v.trnx_type = 'Void' AND v.ref_void = j.ref_no)) THEN 'voided'
            WHEN j.trnx_type = 'Not Authorized' THEN 'declined'
            WHEN j.trnx_type = 'Not Availed' THEN 'not_availed'
            WHEN j.trnx_type IS DISTINCT FROM 'Authorized' THEN 'other'
            WHEN COALESCE(j.discount, 0) <= 0 THEN 'no_discount'
            WHEN lower(btrim(COALESCE(j.apr_code, ''))) IN ('', 'null') THEN 'no_approval'
            WHEN j.branch_id IS NULL THEN 'unknown_mid'
            WHEN j.bank_id IS NULL THEN 'unknown_bank'
            WHEN j.share_pct IS NULL THEN 'no_share'
            ELSE 'counted'
          END AS status
        FROM ( SELECT t.id AS tx_id, t.upload_id, t.ref_no, t.discount_name, t.type_pct, t.redeem_at,
                 date_trunc('month', t.redeem_at)::date AS tx_month, t.mid, t.card_number, t.apr_code, t.card_bank_name, t.scheme,
                 t.entered AS bill_amount, t.pre_tax, t.tax, t.discount, t.actual, t.trnx_type, t.res_code, t.ref_void,
                 br.id AS branch_id, br.name AS branch_name, br.group_code, br.sort_order AS branch_sort,
                 bk.id AS bank_id, bk.short_name AS bank_short, bk.name AS bank_name, bk.sort_order AS bank_sort,
                 rule.id AS rule_id, rule.bank_share_pct AS share_pct,
                 "substring"(upper(t.discount_name), '-C([0-9]+(?:\.[0-9]+)?)K?(?:-|$)')::numeric * 1000 AS cap_amount
               FROM ba_transactions t
                 JOIN ba_uploads u ON u.id = t.upload_id AND u.status = 'active'
                 LEFT JOIN ba_mids mm ON mm.mid = t.mid
                 LEFT JOIN ba_branches br ON br.id = mm.branch_id
                 LEFT JOIN LATERAL ( SELECT b.id, b.short_name, b.name, b.sort_order FROM ba_banks b
                    WHERE b.active AND ((b.offer_code = ANY (string_to_array(upper(t.discount_name), '-'))) OR b.id = (( SELECT a.bank_id FROM ba_bank_aliases a WHERE a.alias = upper(btrim(t.card_bank_name)))))
                    ORDER BY (b.offer_code = ANY (string_to_array(upper(t.discount_name), '-'))) DESC, b.sort_order LIMIT 1) bk ON true
                 LEFT JOIN LATERAL ( SELECT r.id, r.bank_share_pct FROM ba_share_rules r
                    WHERE r.bank_id = bk.id AND r.effective_from <= t.redeem_at::date AND (r.effective_to IS NULL OR r.effective_to >= t.redeem_at::date)
                      AND (r.group_code IS NULL OR r.group_code = br.group_code) AND (r.mid IS NULL OR r.mid = t.mid)
                      AND (r.bin_prefix IS NULL OR t.card_number ~~ (r.bin_prefix || '%'))
                    ORDER BY (COALESCE(length(r.bin_prefix), 0)) DESC, (r.mid IS NOT NULL) DESC, (r.group_code IS NOT NULL) DESC, r.effective_from DESC, r.created_at DESC LIMIT 1) rule ON true) j) s;

-- Overview warning box now lists the swipes that were LEFT OUT (key name kept so the page still works).
CREATE OR REPLACE FUNCTION public.ba_month_exceptions(p_month date)
 RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $function$
  WITH t AS (SELECT * FROM ba_tx_resolved WHERE tx_month = p_month)
  SELECT jsonb_build_object(
    'issues', COALESCE((SELECT jsonb_agg(row_to_json(q)::jsonb ORDER BY q.status, q.discount DESC) FROM (
        SELECT status, bank_short, group_code, mid, branch_name, card_bank_name, count(*) AS swipes, sum(discount) AS discount
        FROM t WHERE status IN ('no_share','unknown_mid','unknown_bank')
        GROUP BY status, bank_short, group_code, mid, branch_name, card_bank_name) q), '[]'::jsonb),
    'voids', COALESCE((SELECT jsonb_agg(row_to_json(q)::jsonb ORDER BY q.redeem_at) FROM (
        SELECT v.ref_no AS void_ref, v.ref_void AS original_ref, to_char(v.redeem_at, 'DD/Mon/YYYY HH24:MI') AS redeem_at,
               v.branch_name, v.bank_short, o.bill_amount AS original_bill, o.discount AS original_discount
        FROM t v LEFT JOIN t o ON o.ref_no = v.ref_void WHERE v.status = 'void_row') q), '[]'::jsonb),
    'card_bank_mismatch', COALESCE((SELECT jsonb_agg(row_to_json(q)::jsonb ORDER BY q.discount DESC) FROM (
        SELECT c.bank_short AS claimed_from, c.card_bank_name, count(*) AS swipes, sum(c.discount) AS discount
        FROM t c WHERE c.status = 'counted'
          AND c.bank_id IS DISTINCT FROM (SELECT a.bank_id FROM ba_bank_aliases a WHERE a.alias = upper(btrim(c.card_bank_name)))
        GROUP BY c.bank_short, c.card_bank_name) q), '[]'::jsonb),
    'no_apr_code', COALESCE((SELECT jsonb_agg(row_to_json(q)::jsonb ORDER BY q.bank_owes DESC) FROM (
        SELECT COALESCE(c.bank_short, 'Unknown') AS bank_short, count(*) AS swipes, sum(c.discount) AS discount,
               sum(round(c.discount * COALESCE(c.share_pct, 0) / 100, 2)) AS bank_owes,
               count(*) FILTER (WHERE EXISTS (
                 SELECT 1 FROM t d WHERE d.tx_id <> c.tx_id AND d.status = 'counted' AND d.mid = c.mid AND d.bill_amount = c.bill_amount
                   AND abs(extract(epoch FROM (d.redeem_at - c.redeem_at))) <= 3600)) AS likely_duplicates
        FROM t c WHERE c.status = 'no_approval' GROUP BY COALESCE(c.bank_short, 'Unknown')) q), '[]'::jsonb)
  );
$function$;

ALTER VIEW public.ba_tx_resolved SET (security_invoker = true);
