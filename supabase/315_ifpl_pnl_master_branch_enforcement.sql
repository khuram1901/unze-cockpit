-- Migration 315: Imperial P&L branches must come from the master locations list.
-- 30/12/2026. Applied to production 30/12/2026 via execute_sql.
--
-- Problem: the P&L upload stored any branch spelling it was given. A name the
-- master list (admin_locations) didn't recognise was kept as free text, so the
-- file — not the app — decided which branches existed ("Sialkot Store" showed
-- as a second Sialkot; "Sheikhu pura" and "Medison Mall" appeared from nowhere).
--
-- 1. Backup of every unmapped P&L row (183) before any change.
-- 2. Aliases (approved by Khuram 30/12/2026): the file's spellings point at the
--    master location. Master names are unchanged.
-- 3. ifpl_resolve_branch(): one rule for "which master location is this
--    branch?" — alias first, then exact active IFPL location name.
-- 4. ifpl_unmatched_branches(): the upload route calls this and REJECTS the
--    month (nothing stored, previous figures kept) if any branch is unknown.
-- 5. Trigger on ifpl_pnl_lines: the database itself refuses a line whose branch
--    is not in the master list, and fills location_id on insert. So no code
--    path, present or future, can add a branch the master list doesn't hold.
-- To add a new branch: add it to admin_locations (entity IFPL) — or add an
-- alias in pnl_branch_aliases — then re-upload the month.

begin;

-- 1. Backup (service role only)
create table if not exists public.ifpl_pnl_lines_unmapped_backup_20261230 as
  select * from public.ifpl_pnl_lines where location_id is null;
alter table public.ifpl_pnl_lines_unmapped_backup_20261230 enable row level security;

-- 2. Aliases
insert into public.pnl_branch_aliases (company, branch, location_id)
select 'IFPL', v.branch, l.id
from (values
  ('Sialkot Store', 'Mall of Sialkot'),
  ('Sheikhu pura',  'Sheikhupura'),
  ('Medison Mall',  'Madison Mall'),
  ('Kooh I Noor',   'Faisalabad KN')
) as v(branch, master)
join public.admin_locations l on l.name = v.master and l.entity = 'IFPL'
where not exists (
  select 1 from public.pnl_branch_aliases a where a.company = 'IFPL' and a.branch = v.branch
);

-- Link the rows already stored.
select public.match_pnl_branches();

-- 3. One resolver
create or replace function public.ifpl_resolve_branch(p_branch text)
returns uuid language sql stable security definer set search_path = public as $$
  select coalesce(
    (select a.location_id from pnl_branch_aliases a
       where a.company = 'IFPL' and a.branch = p_branch limit 1),
    (select l.id from admin_locations l
       where l.entity = 'IFPL' and lower(l.name) = lower(p_branch)
       order by l.is_active desc limit 1)
  );
$$;
revoke execute on function public.ifpl_resolve_branch(text) from anon, authenticated, public;

-- 4. Pre-check used by the upload route (service role)
create or replace function public.ifpl_unmatched_branches(p_branches text[])
returns text[] language sql stable security definer set search_path = public as $$
  select coalesce(array_agg(b order by b), '{}')
  from (select distinct unnest(p_branches) as b) x
  where ifpl_resolve_branch(x.b) is null;
$$;
revoke execute on function public.ifpl_unmatched_branches(text[]) from anon, authenticated, public;

-- 5. Hard stop in the table itself
create or replace function public.ifpl_pnl_lines_require_master()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  new.location_id := coalesce(new.location_id, ifpl_resolve_branch(new.branch));
  if new.location_id is null then
    raise exception 'Branch "%" is not in the master locations list. Add it to Locations (or add an alias) before uploading.', new.branch
      using errcode = '23514';
  end if;
  return new;
end $$;
revoke execute on function public.ifpl_pnl_lines_require_master() from anon, authenticated, public;

create trigger ifpl_pnl_lines_require_master
  before insert on public.ifpl_pnl_lines
  for each row execute function public.ifpl_pnl_lines_require_master();

commit;
