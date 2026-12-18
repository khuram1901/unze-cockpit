-- 306e: Bank Alliances - never double-count a swipe that is already in another active upload
-- (e.g. from December Islamabad is inside the master file; if it is also uploaded separately, the repeats are skipped).
CREATE OR REPLACE FUNCTION public.ba_import_upload(p_source text, p_from date, p_to date, p_file text, p_by text, p_rows jsonb, p_replace boolean)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_month date := date_trunc('month', p_from)::date;
  v_id uuid := gen_random_uuid();
  v_old uuid;
  v_n int;
  v_total int;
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

  SELECT count(*) INTO v_total
    FROM jsonb_to_recordset(p_rows) AS r(ref_no text, redeem_at text)
   WHERE r.ref_no IS NOT NULL AND r.redeem_at IS NOT NULL;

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
    AND NOT EXISTS (SELECT 1 FROM ba_transactions t2 JOIN ba_uploads u2 ON u2.id = t2.upload_id
                     WHERE u2.status = 'active' AND u2.id <> v_id AND t2.ref_no = r.ref_no)
  ON CONFLICT (upload_id, ref_no) DO NOTHING;
  GET DIAGNOSTICS v_n = ROW_COUNT;

  UPDATE ba_uploads SET row_count = v_n WHERE id = v_id;
  RETURN jsonb_build_object('upload_id', v_id, 'rows', v_n, 'duplicates_skipped', v_total - v_n,
                            'replaced_upload_id', v_old, 'month', v_month);
END $function$;
REVOKE ALL ON FUNCTION public.ba_import_upload(text,date,date,text,text,jsonb,boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.ba_import_upload(text,date,date,text,text,jsonb,boolean) TO service_role;
