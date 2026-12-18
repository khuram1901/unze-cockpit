-- 306f: Bank Alliances - Overview flag for swipes that are Approved but have no approval code (still claimed).
CREATE OR REPLACE FUNCTION public.ba_month_exceptions(p_month date)
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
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
        GROUP BY c.bank_short, c.card_bank_name) q), '[]'::jsonb),
    'no_apr_code', COALESCE((SELECT jsonb_agg(row_to_json(q)::jsonb ORDER BY q.bank_owes DESC) FROM (
        SELECT c.bank_short, count(*) AS swipes, sum(c.discount) AS discount, sum(c.bank_amount) AS bank_owes,
               count(*) FILTER (WHERE EXISTS (
                 SELECT 1 FROM t d WHERE d.tx_id <> c.tx_id AND d.status = 'counted' AND d.mid = c.mid
                   AND d.bill_amount = c.bill_amount
                   AND lower(btrim(COALESCE(d.apr_code,''))) NOT IN ('', 'null')
                   AND abs(extract(epoch FROM (d.redeem_at - c.redeem_at))) <= 3600)) AS likely_duplicates
        FROM t c
        WHERE c.status = 'counted' AND lower(btrim(COALESCE(c.apr_code,''))) IN ('', 'null')
        GROUP BY c.bank_short) q), '[]'::jsonb)
  );
$function$;
REVOKE ALL ON FUNCTION public.ba_month_exceptions(date) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.ba_month_exceptions(date) TO service_role;
