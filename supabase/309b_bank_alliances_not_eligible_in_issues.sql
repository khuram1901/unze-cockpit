-- 309b: show 'not_eligible' swipes in the Exceptions / Overview issue lists (29/12/2026)
do $$
declare r record; d text;
begin
  for r in select p.oid from pg_proc p join pg_namespace n on n.oid=p.pronamespace
           where n.nspname='public' and p.proname in ('ba_month_exceptions','ba_month_overview') loop
    d := pg_get_functiondef(r.oid);
    d := replace(d, '''no_share'',''unknown_mid'',''unknown_bank''', '''no_share'',''unknown_mid'',''unknown_bank'',''not_eligible''');
    execute d;
  end loop;
end $$;
