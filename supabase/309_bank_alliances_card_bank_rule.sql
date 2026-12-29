-- 309: Bank Alliances - card-bank rule (29/12/2026)
-- Rule: the bank is normally chosen from the offer code on the swipe.
--  * HBL offers: foreign / other-bank cards are still claimed from HBL (unchanged).
--  * Any other offer: if the card belongs to another bank we know about, the swipe is claimed
--    from the CARD's bank (e.g. a JS Bank card on an Allied offer goes to JS Bank at its share).
--  * Any other offer + a named card bank we do not know (foreign etc.): status 'not_eligible', not claimed.
--  * Blank card bank name: unchanged (offer bank).
-- Same output columns as before. Backup of the old results: ba_backup_resolved_20261229.
create or replace view public.ba_tx_resolved as
SELECT tx_id, upload_id, ref_no, discount_name, type_pct, redeem_at, tx_month, mid, card_number, apr_code,
    card_bank_name, scheme, bill_amount, pre_tax, tax, discount, actual, trnx_type, res_code, ref_void,
    branch_id, branch_name, group_code, branch_sort, bank_id, bank_short, bank_name, bank_sort, rule_id,
    share_pct, cap_amount, status,
    CASE WHEN status = 'counted' THEN round(discount * share_pct / 100::numeric, 2) ELSE NULL::numeric END AS bank_amount,
    CASE WHEN status = 'counted' THEN discount - round(discount * share_pct / 100::numeric, 2) ELSE NULL::numeric END AS our_amount
FROM (
  SELECT j.tx_id, j.upload_id, j.ref_no, j.discount_name, j.type_pct, j.redeem_at, j.tx_month, j.mid, j.card_number,
    j.apr_code, j.card_bank_name, j.scheme, j.bill_amount, j.pre_tax, j.tax, j.discount, j.actual, j.trnx_type,
    j.res_code, j.ref_void, j.branch_id, j.branch_name, j.group_code, j.branch_sort, j.bank_id, j.bank_short,
    j.bank_name, j.bank_sort, j.rule_id, j.share_pct, j.cap_amount,
    CASE
      WHEN j.trnx_type = 'Void' THEN 'void_row'
      WHEN (EXISTS (SELECT 1 FROM ba_transactions v JOIN ba_uploads vu ON vu.id = v.upload_id AND vu.status = 'active'
                    WHERE v.trnx_type = 'Void' AND v.ref_void = j.ref_no)) THEN 'voided'
      WHEN j.trnx_type = 'Not Authorized' THEN 'declined'
      WHEN j.trnx_type = 'Not Availed' THEN 'not_availed'
      WHEN j.trnx_type IS DISTINCT FROM 'Authorized' THEN 'other'
      WHEN COALESCE(j.discount, 0) <= 0 THEN 'no_discount'
      WHEN lower(btrim(COALESCE(j.apr_code, ''))) = ANY (ARRAY['', 'null']) THEN 'no_approval'
      WHEN j.branch_id IS NULL THEN 'unknown_mid'
      WHEN j.not_eligible THEN 'not_eligible'
      WHEN j.bank_id IS NULL THEN 'unknown_bank'
      WHEN j.share_pct IS NULL THEN 'no_share'
      ELSE 'counted'
    END AS status
  FROM (
    SELECT t.id AS tx_id, t.upload_id, t.ref_no, t.discount_name, t.type_pct, t.redeem_at,
      date_trunc('month', t.redeem_at)::date AS tx_month, t.mid, t.card_number, t.apr_code, t.card_bank_name,
      t.scheme, t.entered AS bill_amount, t.pre_tax, t.tax, t.discount, t.actual, t.trnx_type, t.res_code, t.ref_void,
      br.id AS branch_id, br.name AS branch_name, br.group_code, br.sort_order AS branch_sort,
      bk.id AS bank_id, bk.short_name AS bank_short, bk.name AS bank_name, bk.sort_order AS bank_sort,
      rule.id AS rule_id, rule.bank_share_pct AS share_pct,
      "substring"(upper(t.discount_name), '-C([0-9]+(?:\.[0-9]+)?)K?(?:-|$)')::numeric * 1000::numeric AS cap_amount,
      (pk.offer_id IS NOT NULL AND pk.offer_short <> 'HBL' AND pk.card_id IS NULL
         AND btrim(COALESCE(t.card_bank_name, '')) <> '') AS not_eligible
    FROM ba_transactions t
      JOIN ba_uploads u ON u.id = t.upload_id AND u.status = 'active'
      LEFT JOIN ba_mids mm ON mm.mid = t.mid
      LEFT JOIN ba_branches br ON br.id = mm.branch_id
      LEFT JOIN LATERAL (
        SELECT ob.id AS offer_id, ob.short_name AS offer_short,
          (SELECT a.bank_id FROM ba_bank_aliases a JOIN ba_banks cb ON cb.id = a.bank_id AND cb.active
            WHERE a.alias = upper(btrim(t.card_bank_name))) AS card_id
        FROM (SELECT 1) x
        LEFT JOIN LATERAL (SELECT b.id, b.short_name FROM ba_banks b
            WHERE b.active AND b.offer_code = ANY (string_to_array(upper(t.discount_name), '-'))
            ORDER BY b.sort_order LIMIT 1) ob ON true
      ) pk ON true
      LEFT JOIN LATERAL (
        SELECT b.id, b.short_name, b.name, b.sort_order FROM ba_banks b
        WHERE b.active AND b.id = CASE
            WHEN pk.offer_id IS NULL THEN pk.card_id
            WHEN pk.offer_short = 'HBL' THEN pk.offer_id
            WHEN pk.card_id IS NOT NULL THEN pk.card_id
            ELSE pk.offer_id END
        LIMIT 1
      ) bk ON true
      LEFT JOIN LATERAL (
        SELECT r.id, r.bank_share_pct FROM ba_share_rules r
        WHERE r.bank_id = bk.id AND r.effective_from <= t.redeem_at::date
          AND (r.effective_to IS NULL OR r.effective_to >= t.redeem_at::date)
          AND (r.group_code IS NULL OR r.group_code = br.group_code)
          AND (r.mid IS NULL OR r.mid = t.mid)
          AND (r.bin_prefix IS NULL OR t.card_number ~~ (r.bin_prefix || '%'))
        ORDER BY (COALESCE(length(r.bin_prefix), 0)) DESC, (r.mid IS NOT NULL) DESC, (r.group_code IS NOT NULL) DESC,
                 r.effective_from DESC, r.created_at DESC
        LIMIT 1
      ) rule ON true
  ) j
) s;
