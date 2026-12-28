-- 312: member emails are always small letters (Khuram, 28/12/2026).
-- The app matches the sign-in email exactly, so "Qasim@" locked that person out.

-- 1. Backup of what changes
CREATE TABLE IF NOT EXISTS public.backup_312_emails AS
  SELECT 'members' AS tbl, m.id AS row_id, m.email AS old_email, now() AS backed_up_at FROM public.members m WHERE m.email <> lower(btrim(m.email))
  UNION ALL SELECT 'tasks', t.id, t.assigned_to_email, now() FROM public.tasks t WHERE t.assigned_to_email IN ('Qasim@unze.co.uk','Sanwal@unze.co.uk') AND t.status <> 'Completed'
  UNION ALL SELECT 'task_assignees', a.id, a.member_email, now() FROM public.task_assignees a WHERE a.member_email IN ('Qasim@unze.co.uk','Sanwal@unze.co.uk');
ALTER TABLE public.backup_312_emails ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.backup_312_emails FROM anon, authenticated;

-- 2. From now on every member email is stored trimmed and in small letters, however it arrives
CREATE OR REPLACE FUNCTION public.members_email_lower() RETURNS trigger
LANGUAGE plpgsql SET search_path = public AS $$
BEGIN NEW.email := lower(btrim(NEW.email)); RETURN NEW; END $$;
CREATE TRIGGER trg_members_email_lower BEFORE INSERT OR UPDATE OF email ON public.members FOR EACH ROW EXECUTE FUNCTION public.members_email_lower();

-- 3. The reassignment guard: the same email in different capitals is the same person, not a reassignment
DO $patch$
DECLARE s text := pg_get_functiondef('public.enforce_field_change_restrictions()'::regprocedure);
  o text := 'NEW.assigned_to_email IS DISTINCT FROM OLD.assigned_to_email'; n text := 'lower(NEW.assigned_to_email) IS DISTINCT FROM lower(OLD.assigned_to_email)';
BEGIN
  IF position(n IN s) = 0 THEN
    IF position(o IN s) = 0 THEN RAISE EXCEPTION 'enforce_field_change_restrictions is not the expected version'; END IF;
    EXECUTE replace(s, o, n);
  END IF;
END $patch$;

-- 4. Fix the two members and their open tasks (completed tasks are locked and stay as they are)
UPDATE public.members SET email = lower(btrim(email)) WHERE email <> lower(btrim(email));
UPDATE public.tasks SET assigned_to_email = lower(assigned_to_email) WHERE assigned_to_email IN ('Qasim@unze.co.uk','Sanwal@unze.co.uk') AND status <> 'Completed';
UPDATE public.task_assignees SET member_email = lower(member_email) WHERE member_email IN ('Qasim@unze.co.uk','Sanwal@unze.co.uk');
