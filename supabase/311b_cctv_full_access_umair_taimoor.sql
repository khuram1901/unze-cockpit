-- 311b: full CCTV access for Umair Ahmad and Taimoor Raza (Khuram, 28/12/2026).
-- Their emails had a capital letter, so the app did not recognise them at sign-in. Old values are kept in the backup table.
CREATE TABLE IF NOT EXISTS public.backup_311b_members AS
  SELECT id, email, now() AS backed_up_at FROM public.members WHERE lower(email) IN ('umair.ahmad@unze.co.uk','taimoor.raza@unze.co.uk');
ALTER TABLE public.backup_311b_members ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.backup_311b_members FROM anon, authenticated;

UPDATE public.members SET email = lower(email) WHERE lower(email) IN ('umair.ahmad@unze.co.uk','taimoor.raza@unze.co.uk') AND email <> lower(email);

INSERT INTO public.member_widget_overrides (member_id, widget_key, visible, updated_at)
SELECT m.id, k, true, now() FROM public.members m CROSS JOIN unnest(ARRAY['cctv.view','cctv.entry']) AS k
WHERE m.email IN ('umair.ahmad@unze.co.uk','taimoor.raza@unze.co.uk')
ON CONFLICT (member_id, widget_key) DO UPDATE SET visible = true, updated_at = now();
