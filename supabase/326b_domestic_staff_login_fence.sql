-- 326b — Domestic-staff logins can use nothing in the database directly (02/01/2027)
-- Their page talks only to /api/days-off/*. This refuses every direct REST/RPC call made with such a login,
-- including the tables that are readable by any signed-in user.
-- !! public.api_gate() runs before EVERY API request. Never drop or rename it without first running:
--    alter role authenticator reset pgrst.db_pre_request; notify pgrst, 'reload config';
create or replace function public.api_gate() returns void
language plpgsql stable set search_path = public as $$
begin
  if coalesce(nullif(current_setting('request.jwt.claims', true), '')::jsonb -> 'app_metadata' ->> 'domestic_staff', '') = 'true' then
    raise sqlstate 'PT403' using message = 'This login can only use the days-off page.';
  end if;
end $$;
grant execute on function public.api_gate() to anon, authenticated, service_role;
alter role authenticator set pgrst.db_pre_request = 'public.api_gate';
notify pgrst, 'reload config';

-- File storage does not go through the gate above, so it gets its own block.
create policy "Domestic staff logins have no file access" on storage.objects as restrictive for all to authenticated
  using (coalesce((select auth.jwt()) -> 'app_metadata' ->> 'domestic_staff', '') <> 'true')
  with check (coalesce((select auth.jwt()) -> 'app_metadata' ->> 'domestic_staff', '') <> 'true');
