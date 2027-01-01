-- Undo for migration 324 (generator gates): restores each original under its own name, open to signed-in users as before.
do $undo$
declare f record; base text;
begin
  for f in select p.proname, pg_get_function_identity_arguments(p.oid) ident from pg_proc p
           where p.pronamespace='public'::regnamespace and p.proname like '%generator%\_\_impl' escape '\'
  loop
    base := replace(f.proname, '__impl', '');
    execute format('drop function public.%I(%s)', base, f.ident);
    execute format('alter function public.%I(%s) rename to %I', f.proname, f.ident, base);
    execute format('grant execute on function public.%I(%s) to authenticated, service_role', base, f.ident);
  end loop;
end $undo$;
