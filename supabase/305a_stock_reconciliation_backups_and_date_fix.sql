-- 305a — Stock reconciliation 10/12/2026: backups + fix 8 impossible dispatch dates.
-- ALREADY APPLIED LIVE (record of what was run).
create table if not exists backup_20261210_dispatch_records_baddates as
  select * from dispatch_records where id in (
    '3c4de23c-103f-4fde-ad1f-9d8dc025342a','2b3b6dc9-8c01-4d2c-bb36-04ae84bfe696','a1d0d246-0897-4399-a735-54c4e67ebd59',
    '7963a48b-8470-4d9c-b910-562e59b2a45c','ecc95b27-e8af-46c5-99b8-ca97f59550b3','77843bfe-f842-43bd-9018-85013e080607',
    '89168749-9e97-48bc-8ff1-4dd082d1fdac','7a49f669-0549-470b-b9e8-e38e811f1752');
create table if not exists backup_20261210_dispatch_entries as select * from dispatch_entries;
create table if not exists backup_20261210_opening_balances as select * from opening_balances;
alter table backup_20261210_dispatch_records_baddates enable row level security;
alter table backup_20261210_dispatch_entries enable row level security;
alter table backup_20261210_opening_balances enable row level security;
revoke all on backup_20261210_dispatch_records_baddates, backup_20261210_dispatch_entries, backup_20261210_opening_balances from anon, authenticated;

-- Typo years -> 2026 (0202-07-12, 0202-07-31, 0202-09-26, 0226-09-14, 2006-05-07, 2022-05-05, 2022-10-13)
update dispatch_records set dispatch_date = make_date(2026, extract(month from dispatch_date)::int, extract(day from dispatch_date)::int)
 where id in (
    '3c4de23c-103f-4fde-ad1f-9d8dc025342a','2b3b6dc9-8c01-4d2c-bb36-04ae84bfe696','a1d0d246-0897-4399-a735-54c4e67ebd59',
    '7963a48b-8470-4d9c-b910-562e59b2a45c','ecc95b27-e8af-46c5-99b8-ca97f59550b3','77843bfe-f842-43bd-9018-85013e080607',
    '89168749-9e97-48bc-8ff1-4dd082d1fdac','7a49f669-0549-470b-b9e8-e38e811f1752');
