-- 306h — Allied (ABL) share for Elysian Sweets corrected 80% -> 70% by Khuram 18/12/2026. Applied live.
-- Backup of the row before change: id 6529f08c-eac5-419f-8d87-9f77584589f7, bank_share_pct 80.00, effective_from 2026-01-01.
update ba_share_rules
   set bank_share_pct = 70,
       note = 'Corrected by Khuram 18/12/2026: Allied 70% for Elysian (was 80%)'
 where id = '6529f08c-eac5-419f-8d87-9f77584589f7' and group_code = 'ELYSIAN' and bank_share_pct = 80;
