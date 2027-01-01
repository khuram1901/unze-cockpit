-- 322: get_my_conversations(p_member_id, ...) let any signed-in user list ANYONE's chat
-- conversations (names, last message, sender) by passing another member's id.
-- Now the caller's own member id must match (server/service_role unaffected).
-- Tested 1/1/2027: own id OK, someone else's id denied, server OK.
-- Uses public._wrap_with_gate from 319. Undo: docs/backups/322_undo.sql
create or replace function public.assert_is_member(p_member_id uuid)
returns void language plpgsql stable security definer set search_path = public as $$
begin
  if coalesce(auth.jwt() ->> 'role','') = 'service_role' then return; end if;
  if not exists (select 1 from members where id = p_member_id and lower(email) = lower(coalesce(auth.email(),''))) then
    raise exception 'Not authorised' using errcode='42501';
  end if;
end $$;
revoke all on function public.assert_is_member(uuid) from public, anon;
grant execute on function public.assert_is_member(uuid) to authenticated, service_role;
select public._wrap_with_gate('get_my_conversations','public.assert_is_member(p_member_id)');
