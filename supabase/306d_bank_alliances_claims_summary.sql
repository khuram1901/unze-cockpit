-- 306d: headline numbers for the Claims tab, computed in the database.
CREATE OR REPLACE FUNCTION public.ba_claims_summary()
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT jsonb_build_object(
    'awaiting_count',   count(*) FILTER (WHERE c.status IN ('sent','part_paid')),
    'awaiting_balance', COALESCE(sum(c.bank_total - c.paid_total) FILTER (WHERE c.status IN ('sent','part_paid')), 0),
    'overdue_count',    count(*) FILTER (WHERE c.status IN ('sent','part_paid') AND c.sent_at < now() - interval '30 days'),
    'overdue_balance',  COALESCE(sum(c.bank_total - c.paid_total) FILTER (WHERE c.status IN ('sent','part_paid') AND c.sent_at < now() - interval '30 days'), 0),
    'draft_count',      count(*) FILTER (WHERE c.status = 'draft')
  )
  FROM ba_claims c WHERE c.status <> 'cancelled';
$$;
REVOKE ALL ON FUNCTION public.ba_claims_summary() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.ba_claims_summary() TO service_role;
