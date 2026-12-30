-- Migration 316: add the three stores that were trading (in the P&L) but missing
-- from the stores table. 30/12/2026. Applied to production the same day.
-- FM codes given by Khuram: 063 Sheikhupura, 064 Madison Mall, 065 Daska.
-- Rows only — no logins created (store logins need separate approval).
insert into public.stores (fm_code, name, email, admin_location_id, pnl_branch_name, manual_entry_start_date, is_active)
select v.fm, l.name, 'store'||v.fm||'@unze.co.uk', l.id, l.name, date '2026-12-30', true
from (values ('063','Sheikhupura'),('064','Madison Mall'),('065','Daska')) v(fm, loc)
join public.admin_locations l on l.name = v.loc and l.entity='IFPL' and l.is_active
where not exists (select 1 from public.stores s where s.fm_code = v.fm);
