-- 308: Bank Alfalah (BAF) added to Bank Alliances. APPLIED LIVE 26/12/2026.
-- Per Nimra (accounts) 23/12/2026: bank share 70%, merchant share 30%, all companies.
-- Period confirmed by Nimra: Jun-2026 to Sep-2026; discontinued after Sep-2026.
-- Swipes after 30/09/2026 on a BAF offer will show as "no_share" (not claimed).
insert into public.ba_banks (name, short_name, offer_code, sort_order, active)
select 'Bank Alfalah Limited', 'BAF', 'BAF', 7, true
where not exists (select 1 from public.ba_banks where short_name = 'BAF');

insert into public.ba_bank_aliases (alias, bank_id)
select 'BANK ALFALAH LIMITED', b.id from public.ba_banks b
where b.short_name = 'BAF'
  and not exists (select 1 from public.ba_bank_aliases a where a.alias = 'BANK ALFALAH LIMITED');

insert into public.ba_share_rules (bank_id, group_code, mid, bin_prefix, bank_share_pct, effective_from, effective_to, note, created_by)
select b.id, null, null, null, 70, date '2026-06-01', date '2026-09-30',
       'Per Nimra 23/12/2026: Bank Alfalah 70/30, all companies, Jun-2026 to Sep-2026 (discontinued after Sep-2026)',
       'migration 308'
from public.ba_banks b
where b.short_name = 'BAF'
  and not exists (select 1 from public.ba_share_rules r where r.bank_id = b.id);
