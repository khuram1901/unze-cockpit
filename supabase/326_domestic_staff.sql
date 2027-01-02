-- 326 — Domestic Staff: days-off bookings, allowance and balances (Khuram, 02/01/2027)
-- Every rule, date and balance lives here. The app only displays. Rules: docs/admin-operations/DECISIONS.md
-- All functions: SECURITY DEFINER, fixed search_path, service role only.
-- Undo: drop the domestic_staff* tables and ds_* functions. (326b holds the login fence.)

create extension if not exists btree_gist with schema extensions;

create table public.domestic_staff (
  id uuid primary key default gen_random_uuid(),
  employee_code text unique,                       -- flw_employees.employee_code (HR); null only for TEST rows
  display_name text not null,
  designation text,
  sort_order int not null default 100,
  monthly_allowance int not null default 4 check (monthly_allowance between 0 and 31),
  opening_balance int not null default 0 check (opening_balance between -366 and 366),
  opening_date date not null,
  user_id uuid unique,                             -- auth.users.id of the one-page login
  login_email text,
  is_active boolean not null default true,
  is_test boolean not null default false,
  created_at timestamptz not null default now(),
  check (is_test or employee_code is not null)
);
create unique index domestic_staff_login_email_uq on public.domestic_staff (lower(login_email)) where login_email is not null;

create table public.domestic_staff_bookings (
  id uuid primary key default gen_random_uuid(),
  staff_id uuid not null references public.domestic_staff(id) on delete cascade,
  start_date date not null,                        -- first day off
  last_date date not null,                         -- last day off
  return_date date generated always as (last_date + 1) stored,
  days int generated always as (last_date - start_date + 1) stored,
  status text not null default 'pending' check (status in ('pending','approved','rejected','cancelled')),
  is_test boolean not null default false,
  by_staff boolean not null default false,
  override_reason text,
  note text,
  requested_by text not null,
  decided_by text,
  decided_at timestamptz,
  decision_note text,
  created_at timestamptz not null default now(),
  check (last_date >= start_date),
  -- Two people can never be off on the same day, whoever books it.
  constraint ds_one_person_a_day exclude using gist (is_test with =, daterange(start_date, last_date + 1) with &&)
    where (status in ('pending','approved')),
  -- Next person leaves 2 days after the previous person's last day off (off until the 10th -> from the 12th).
  constraint ds_gap_between_people exclude using gist (is_test with =, staff_id with <>, daterange(start_date, last_date + 2) with &&)
    where (status in ('pending','approved'))
);
create index domestic_staff_bookings_staff_idx on public.domestic_staff_bookings (staff_id, start_date);

create table public.domestic_staff_audit (
  id bigint generated always as identity primary key,
  staff_id uuid not null references public.domestic_staff(id) on delete cascade,
  booking_id uuid,
  action text not null,
  detail text not null,
  actor text not null,
  created_at timestamptz not null default now()
);
create index domestic_staff_audit_staff_idx on public.domestic_staff_audit (staff_id, created_at desc);

alter table public.domestic_staff enable row level security;
alter table public.domestic_staff_bookings enable row level security;
alter table public.domestic_staff_audit enable row level security;
-- No policies on purpose: browsers can never read these tables directly, only the server can.
revoke all on public.domestic_staff, public.domestic_staff_bookings, public.domestic_staff_audit from anon, authenticated;

-- ── Helpers ──────────────────────────────────────────────────────
create function public.ds_today() returns date language sql stable set search_path = public as
$$ select (now() at time zone 'Asia/Karachi')::date $$;

create function public.ds_d(p date) returns text language sql immutable set search_path = public as
$$ select to_char(p, 'DD/MM/YYYY') $$;

-- view   = open the tab and make bookings (admin_ops.domestic_staff)
-- manage = approve, override, opening balances, logins (admin_ops.domestic_staff_manage)
-- Khuram's two logins always have both. Nobody else gets it by role. Test accounts only ever see TEST rows.
create function public.ds_access(p_email text) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare m record; w jsonb; boss boolean; t boolean; v boolean; g boolean;
begin
  select id, name, email, role into m from members where lower(email) = lower(p_email) and coalesce(is_active, true) limit 1;
  if not found then return jsonb_build_object('view', false, 'manage', false, 'is_test', false); end if;
  select coalesce(jsonb_object_agg(widget_key, visible), '{}'::jsonb) into w
    from member_widget_overrides where member_id = m.id and widget_key in ('admin_ops.domestic_staff','admin_ops.domestic_staff_manage');
  t := lower(m.email) like 'test.%@unze.co.uk';
  boss := lower(m.email) in ('khuram1901@gmail.com','k.saleem@unzegroup.com') or (t and m.role = 'Admin');
  g := boss or coalesce((w->>'admin_ops.domestic_staff_manage')::boolean, false);
  v := g or coalesce((w->>'admin_ops.domestic_staff')::boolean, false);
  return jsonb_build_object('view', v, 'manage', g, 'is_test', t, 'name', m.name);
end $$;

create function public.ds_need(p_email text, p_manage boolean) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare a jsonb := ds_access(p_email);
begin
  if not (a->>(case when p_manage then 'manage' else 'view' end))::boolean then
    raise exception 'Not authorised' using errcode = '42501';
  end if;
  return a;
end $$;

-- Opening balance + 4 on each 1st from the opening date to p_on - every day held (waiting or approved) from the opening date.
create function public.ds_balance(p_staff uuid, p_on date, p_skip uuid default null) returns int
language sql stable security definer set search_path = public as $$
  select s.opening_balance
    + s.monthly_allowance * (select count(*)::int from generate_series(date_trunc('month', s.opening_date)::date, p_on, interval '1 month') g(d) where g.d >= s.opening_date)
    - coalesce((select sum(b.last_date - greatest(b.start_date, s.opening_date) + 1)::int from domestic_staff_bookings b
        where b.staff_id = s.id and b.status in ('pending','approved') and b.last_date >= s.opening_date and b.id is distinct from p_skip), 0)
  from domestic_staff s where s.id = p_staff
$$;

-- First date the person is above zero: today, or a coming 1st.
create function public.ds_next_apply(p_staff uuid) returns date
language plpgsql stable security definer set search_path = public as $$
declare bal int := ds_balance(p_staff, ds_today()); al int; op date;
begin
  if bal > 0 then return ds_today(); end if;
  select monthly_allowance, opening_date into al, op from domestic_staff where id = p_staff;
  if al = 0 then return null; end if;
  return (date_trunc('month', greatest(ds_today(), op - 1)) + make_interval(months => ((1 - bal + al - 1) / al)))::date;
end $$;

-- The one check behind every booking. problem: null = fine; 'balance' and 'too_many' can be overridden, nothing else can.
create function public.ds_check(p_staff uuid, p_start date, p_last date, p_by_staff boolean, p_skip uuid default null) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare s domestic_staff; c record; bal int; n int; t date := ds_today(); prob text; msg text;
begin
  select * into s from domestic_staff where id = p_staff and is_active;
  if not found then raise exception 'Person not found' using errcode = '22023'; end if;
  if p_start is null or p_last is null or p_last < p_start then
    return jsonb_build_object('problem','dates','message','The day back must be after the first day off.');
  end if;
  n := p_last - p_start + 1;
  bal := ds_balance(p_staff, t, p_skip);
  select b.start_date, b.last_date, x.display_name, (b.staff_id = p_staff) as own,
         daterange(b.start_date, b.last_date + 1) && daterange(p_start, p_last + 1) as same_day into c
    from domestic_staff_bookings b join domestic_staff x on x.id = b.staff_id
   where b.is_test = s.is_test and b.status in ('pending','approved') and b.id is distinct from p_skip
     and case when b.staff_id = p_staff then daterange(b.start_date, b.last_date + 1) && daterange(p_start, p_last + 1)
              else daterange(b.start_date, b.last_date + 2) && daterange(p_start, p_last + 2) end
   order by same_day desc, b.start_date limit 1;
  if p_start < s.opening_date then
    prob := 'dates'; msg := 'Days before the opening balance date (' || ds_d(s.opening_date) || ') are already in the opening balance.';
  elsif p_by_staff and p_skip is null and p_start <= t then
    prob := 'too_soon'; msg := 'The first day off must be tomorrow or later.';
  elsif p_skip is null and p_start > t + 60 then
    prob := 'too_far'; msg := 'The first day off can be at most 60 days ahead (' || ds_d(t + 60) || ').';
  elsif c.start_date is not null then
    prob := case when c.own then 'own' else 'clash' end;
    msg := case when p_by_staff then 'These days are unavailable.'
      when c.own then c.display_name || ' already has days off from ' || ds_d(c.start_date) || ' to ' || ds_d(c.last_date) || '.'
      else c.display_name || ' is off from ' || ds_d(c.start_date) || ' to ' || ds_d(c.last_date)
           || '. Others can leave from ' || ds_d(c.last_date + 2) || ', or be off up to ' || ds_d(c.start_date - 2) || '.' end;
  elsif bal <= 0 then
    prob := 'balance'; msg := s.display_name || ' has ' || bal || ' days left, so needs an override.';
  elsif n > bal + 2 then
    prob := 'too_many'; msg := s.display_name || ' has ' || bal || ' days left. With 2 extra days the most is ' || (bal + 2) || '.';
  end if;
  return jsonb_build_object('problem', prob, 'message', msg, 'can_override', coalesce(prob in ('balance','too_many'), false),
    'days', n, 'left', bal, 'after', bal - n, 'start', p_start, 'last', p_last, 'back', p_last + 1, 'max', greatest(bal + 2, 0));
end $$;

-- ── Save a booking (used by both doors below) ────────────────────
create function public.ds_insert(p_staff uuid, p_start date, p_last date, p_status text, p_by_staff boolean, p_actor text, p_note text, p_reason text) returns uuid
language plpgsql security definer set search_path = public as $$
declare v uuid; s domestic_staff;
begin
  select * into s from domestic_staff where id = p_staff;
  insert into domestic_staff_bookings (staff_id, start_date, last_date, status, is_test, by_staff, override_reason, note, requested_by, decided_by, decided_at)
  values (p_staff, p_start, p_last, p_status, s.is_test, p_by_staff, nullif(btrim(p_reason),''), nullif(btrim(left(p_note,300)),''), p_actor,
          case when p_status = 'approved' then p_actor end, case when p_status = 'approved' then now() end)
  returning id into v;
  insert into domestic_staff_audit (staff_id, booking_id, action, detail, actor)
  values (p_staff, v, case when p_status = 'approved' then 'booked' else 'requested' end,
          ds_d(p_start) || ' to ' || ds_d(p_last) || ', back ' || ds_d(p_last + 1) || ' (' || (p_last - p_start + 1) || ' days)'
          || coalesce('. Override: ' || nullif(btrim(p_reason),''), ''), p_actor);
  return v;
exception when exclusion_violation then
  raise exception 'These days are unavailable. Someone else has just booked them.' using errcode = '22023';
end $$;

-- Who is emailed about a request. TEST rows never email anyone.
create function public.ds_alert_to(p_staff uuid, p_actor text) returns jsonb
language sql stable security definer set search_path = public as $$
  select coalesce(jsonb_agg(distinct jsonb_build_object('email', m.email, 'name', m.name)), '[]'::jsonb)
  from members m join member_widget_overrides w on w.member_id = m.id and w.visible
   and w.widget_key in ('admin_ops.domestic_staff','admin_ops.domestic_staff_manage')
  where coalesce(m.is_active, true) and lower(m.email) <> lower(p_actor) and lower(m.email) not like 'test.%'
    and not (select is_test from domestic_staff where id = p_staff)
$$;

-- ── Office side ──────────────────────────────────────────────────
create function public.ds_preview(p_email text, p_staff uuid, p_start date, p_last date) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare a jsonb := ds_need(p_email, false);
begin
  if not exists (select 1 from domestic_staff where id = p_staff and is_test = (a->>'is_test')::boolean) then raise exception 'Not authorised' using errcode = '42501'; end if;
  return ds_check(p_staff, p_start, p_last, false);
end $$;

create function public.ds_book(p_email text, p_staff uuid, p_start date, p_last date, p_note text, p_reason text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare a jsonb := ds_need(p_email, false); c jsonb; mgr boolean := (a->>'manage')::boolean; v uuid; over boolean := false;
begin
  if not exists (select 1 from domestic_staff where id = p_staff and is_test = (a->>'is_test')::boolean) then raise exception 'Not authorised' using errcode = '42501'; end if;
  perform pg_advisory_xact_lock(326001);
  c := ds_check(p_staff, p_start, p_last, false);
  if c->>'problem' is not null then
    over := (c->>'can_override')::boolean and mgr and length(btrim(coalesce(p_reason,''))) >= 3;
    if not over then
      raise exception '%', (c->>'message') || case when (c->>'can_override')::boolean and mgr then ' Give a reason to override.' else '' end using errcode = '22023';
    end if;
  end if;
  v := ds_insert(p_staff, p_start, p_last, case when mgr then 'approved' else 'pending' end, false, lower(p_email), p_note, case when over then p_reason end);
  return jsonb_build_object('id', v, 'status', case when mgr then 'approved' else 'pending' end,
    'staff', (select display_name from domestic_staff where id = p_staff), 'check', c,
    'alerts', case when mgr then '[]'::jsonb else ds_alert_to(p_staff, p_email) end);
end $$;

-- approve / reject: managers. cancel: managers any, others only a request still waiting.
create function public.ds_decide(p_email text, p_id uuid, p_action text, p_note text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare a jsonb := ds_need(p_email, false); b domestic_staff_bookings; c jsonb; mgr boolean := (a->>'manage')::boolean; st text; reason text;
begin
  perform pg_advisory_xact_lock(326001);
  select * into b from domestic_staff_bookings where id = p_id and is_test = (a->>'is_test')::boolean for update;
  if not found then raise exception 'Booking not found' using errcode = '22023'; end if;
  if p_action not in ('approve','reject','cancel') then raise exception 'Unknown action' using errcode = '22023'; end if;
  if not mgr and not (p_action = 'cancel' and b.status = 'pending') then raise exception 'Not authorised' using errcode = '42501'; end if;
  if p_action = 'cancel' and b.status not in ('pending','approved') or p_action <> 'cancel' and b.status <> 'pending' then
    raise exception 'This one has already been dealt with. Refresh the page.' using errcode = '22023';
  end if;
  if p_action = 'approve' then
    c := ds_check(b.staff_id, b.start_date, b.last_date, false, b.id);
    if c->>'problem' is not null then
      if not (c->>'can_override')::boolean or length(btrim(coalesce(p_note,''))) < 3 then
        raise exception '%', (c->>'message') || case when (c->>'can_override')::boolean then ' Give a reason to override.' else '' end using errcode = '22023';
      end if;
      reason := btrim(p_note);
    end if;
  end if;
  st := case p_action when 'approve' then 'approved' when 'reject' then 'rejected' else 'cancelled' end;
  update domestic_staff_bookings set status = st, decided_by = lower(p_email), decided_at = now(),
         decision_note = nullif(btrim(left(p_note,300)),''), override_reason = coalesce(reason, override_reason) where id = p_id;
  insert into domestic_staff_audit (staff_id, booking_id, action, detail, actor)
  values (b.staff_id, b.id, st, ds_d(b.start_date) || ' to ' || ds_d(b.last_date) || ' (' || b.days || ' days)'
          || coalesce(case when reason is not null then '. Override: ' else '. Note: ' end || nullif(btrim(p_note),''), ''), lower(p_email));
  return jsonb_build_object('status', st);
end $$;

create function public.ds_opening_save(p_email text, p_staff uuid, p_balance int, p_date date, p_reason text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare a jsonb := ds_need(p_email, true); s domestic_staff;
begin
  perform pg_advisory_xact_lock(326001);
  select * into s from domestic_staff where id = p_staff and is_test = (a->>'is_test')::boolean for update;
  if not found then raise exception 'Person not found' using errcode = '22023'; end if;
  if p_balance is null or p_date is null or p_balance not between -366 and 366 then raise exception 'Enter a balance and a date.' using errcode = '22023'; end if;
  if p_date > ds_today() + 31 or p_date < date '2020-01-01' then raise exception 'Check the date.' using errcode = '22023'; end if;
  if (s.opening_balance, s.opening_date) is not distinct from (p_balance, p_date) then return jsonb_build_object('changed', false); end if;
  update domestic_staff set opening_balance = p_balance, opening_date = p_date where id = p_staff;
  insert into domestic_staff_audit (staff_id, action, detail, actor)
  values (p_staff, 'opening balance', 'From ' || s.opening_balance || ' on ' || ds_d(s.opening_date) || ' to ' || p_balance || ' on ' || ds_d(p_date)
          || coalesce('. Reason: ' || nullif(btrim(left(p_reason,300)),''), ''), lower(p_email));
  return jsonb_build_object('changed', true, 'left', ds_balance(p_staff, ds_today()));
end $$;

-- Everything the tab shows for one month.
create function public.ds_home(p_email text, p_month date) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare a jsonb := ds_need(p_email, false); m date := date_trunc('month', coalesce(p_month, ds_today()))::date; e date; t boolean := (a->>'is_test')::boolean; td date := ds_today();
begin
  e := (m + interval '1 month - 1 day')::date;
  return jsonb_build_object(
    'manage', (a->>'manage')::boolean, 'month', m, 'prev', (m - interval '1 month')::date, 'next', (m + interval '1 month')::date, 'today', td,
    'days', (select jsonb_agg(jsonb_build_object('n', extract(day from d)::int, 'w', left(to_char(d,'Dy'),2), 'today', d::date = td) order by d) from generate_series(m, e, interval '1 day') d),
    'pending', coalesce((select jsonb_agg(jsonb_build_object('id', b.id, 'name', s.display_name, 'start', b.start_date, 'last', b.last_date, 'back', b.return_date, 'days', b.days,
        'note', b.note, 'by', case when b.by_staff then s.display_name else coalesce((select x.name from members x where lower(x.email) = lower(b.requested_by) limit 1), b.requested_by) end, 'check', ds_check(b.staff_id, b.start_date, b.last_date, false, b.id)) order by b.start_date)
      from domestic_staff_bookings b join domestic_staff s on s.id = b.staff_id where b.status = 'pending' and b.is_test = t and s.is_active), '[]'::jsonb),
    'off_today', (select jsonb_build_object('name', s.display_name, 'back', b.return_date) from domestic_staff_bookings b join domestic_staff s on s.id = b.staff_id
      where b.status = 'approved' and b.is_test = t and td between b.start_date and b.last_date limit 1),
    'next_off', (select jsonb_build_object('name', s.display_name, 'start', b.start_date, 'back', b.return_date, 'status', b.status) from domestic_staff_bookings b join domestic_staff s on s.id = b.staff_id
      where b.status in ('pending','approved') and b.is_test = t and b.start_date > td order by b.start_date limit 1),
    'staff', coalesce((select jsonb_agg(jsonb_build_object(
        'id', s.id, 'name', s.display_name, 'designation', s.designation, 'code', s.employee_code, 'login_email', s.login_email, 'has_login', s.user_id is not null,
        'hr_active', s.is_test or coalesce((select f.is_active from flw_employees f where f.employee_code = s.employee_code), false),
        'opening_balance', s.opening_balance, 'opening_date', s.opening_date,
        'left', ds_balance(s.id, td), 'next_apply', ds_next_apply(s.id), 'can_apply', ds_balance(s.id, td) > 0,
        'm_prev', r.prev, 'm_added', r.added, 'm_days', r.used, 'm_close', r.prev + r.added - r.used, 'counted', e >= s.opening_date,
        'cells', (select string_agg(coalesce((select case b.status when 'approved' then 'L' else 'P' end from domestic_staff_bookings b
                   where b.staff_id = s.id and b.status in ('pending','approved') and d::date between b.start_date and b.last_date limit 1), '.'), '' order by d) from generate_series(m, e, interval '1 day') d)
      ) order by s.sort_order, s.display_name)
      from domestic_staff s cross join lateral (select
          s.opening_balance
            + s.monthly_allowance * (select count(*)::int from generate_series(date_trunc('month', s.opening_date)::date, m - 1, interval '1 month') g(d) where g.d >= s.opening_date)
            - coalesce((select sum(least(b.last_date, m - 1) - greatest(b.start_date, s.opening_date) + 1)::int from domestic_staff_bookings b
                where b.staff_id = s.id and b.status in ('pending','approved') and b.start_date < m and least(b.last_date, m - 1) >= s.opening_date), 0) as prev,
          case when m >= s.opening_date then s.monthly_allowance else 0 end as added,
          coalesce((select sum(least(b.last_date, e) - greatest(b.start_date, m, s.opening_date) + 1)::int from domestic_staff_bookings b
                where b.staff_id = s.id and b.status in ('pending','approved') and b.start_date <= e and b.last_date >= greatest(m, s.opening_date)), 0) as used) r
      where s.is_active and s.is_test = t), '[]'::jsonb),
    'bookings', coalesce((select jsonb_agg(jsonb_build_object('id', b.id, 'name', s.display_name, 'start', b.start_date, 'last', b.last_date, 'back', b.return_date, 'days', b.days, 'status', b.status,
        'override', b.override_reason, 'note', coalesce(b.decision_note, b.note)) order by b.start_date, b.created_at)
      from domestic_staff_bookings b join domestic_staff s on s.id = b.staff_id where b.is_test = t and s.is_active and b.start_date <= e and b.last_date >= m), '[]'::jsonb));
end $$;

create function public.ds_history(p_email text, p_staff uuid) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare a jsonb := ds_need(p_email, false);
begin
  return coalesce((select jsonb_agg(x) from (select h.action, h.detail, h.created_at as at, coalesce((select m.name from members m where lower(m.email) = lower(h.actor) limit 1), s.display_name) as by
    from domestic_staff_audit h join domestic_staff s on s.id = h.staff_id where h.staff_id = p_staff and s.is_test = (a->>'is_test')::boolean order by h.created_at desc, h.id desc limit 100) x), '[]'::jsonb);
end $$;

create function public.ds_waiting_count(p_email text) returns int
language plpgsql stable security definer set search_path = public as $$
declare a jsonb := ds_need(p_email, false);
begin return (select count(*) from domestic_staff_bookings where status = 'pending' and is_test = (a->>'is_test')::boolean); end $$;

-- Logins are made by the server (supabase.auth.admin); these only check and record the link.
create function public.ds_login_check(p_email text, p_staff uuid, p_login text) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare a jsonb := ds_need(p_email, true); s domestic_staff;
begin
  select * into s from domestic_staff where id = p_staff and is_active and is_test = (a->>'is_test')::boolean;
  if not found then raise exception 'Person not found' using errcode = '22023'; end if;
  if p_login is not null then
    if s.user_id is not null then raise exception '% already has a login.', s.display_name using errcode = '22023'; end if;
    if p_login !~* '^[^\s@]+@[^\s@]+\.[^\s@]+$' then raise exception 'Enter a valid email address.' using errcode = '22023'; end if;
    if s.is_test and lower(p_login) not like 'test.%@unze.co.uk' then raise exception 'TEST people need a test.…@unze.co.uk email.' using errcode = '22023'; end if;
    if exists (select 1 from members where lower(email) = lower(p_login)) or exists (select 1 from domestic_staff where lower(login_email) = lower(p_login)) then
      raise exception 'That email is already used by someone in the app.' using errcode = '22023'; end if;
  elsif s.user_id is null then raise exception '% has no login yet.', s.display_name using errcode = '22023'; end if;
  return jsonb_build_object('user_id', s.user_id, 'login_email', s.login_email, 'is_test', s.is_test, 'name', s.display_name);
end $$;

create function public.ds_login_set(p_email text, p_staff uuid, p_user uuid, p_login text, p_what text) returns void
language plpgsql security definer set search_path = public as $$
declare a jsonb := ds_need(p_email, true);
begin
  update domestic_staff set user_id = p_user, login_email = lower(p_login) where id = p_staff and is_test = (a->>'is_test')::boolean;
  if not found then raise exception 'Person not found' using errcode = '22023'; end if;
  insert into domestic_staff_audit (staff_id, action, detail, actor) values (p_staff, 'login', p_what, lower(p_email));
end $$;

-- ── Staff side: the signed-in person, and only that person ───────
create function public.ds_me_id(p_user uuid) returns uuid
language plpgsql stable security definer set search_path = public as $$
declare v uuid;
begin
  select id into v from domestic_staff where user_id = p_user and is_active;
  if v is null then raise exception 'Not authorised' using errcode = '42501'; end if;
  return v;
end $$;

create function public.ds_me(p_user uuid) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare v uuid := ds_me_id(p_user); s domestic_staff; td date := ds_today(); bal int;
begin
  select * into s from domestic_staff where id = v;
  bal := ds_balance(v, td);
  return jsonb_build_object('name', s.display_name, 'left', bal, 'can_apply', bal > 0, 'next_apply', ds_next_apply(v), 'max', greatest(bal + 2, 0), 'today', td,
    'months', (select jsonb_agg(jsonb_build_object('month', mo::date, 'lead', extract(dow from mo)::int, 'days', (
        select jsonb_agg(jsonb_build_object('d', d::date, 'n', extract(day from d)::int, 's',
          case when d::date <= td or d::date > td + 60 then 'x'
               when exists (select 1 from domestic_staff_bookings b where b.staff_id = v and b.status in ('pending','approved') and d::date between b.start_date and b.last_date) then 'm'
               when exists (select 1 from domestic_staff_bookings b where b.staff_id <> v and b.is_test = s.is_test and b.status in ('pending','approved') and d::date between b.start_date - 1 and b.last_date + 1) then 'b'
               else 'f' end) order by d) from generate_series(mo, mo + interval '1 month - 1 day', interval '1 day') d)) order by mo)
      from generate_series(date_trunc('month', td::timestamp), date_trunc('month', (td + 60)::timestamp), interval '1 month') mo),
    'bookings', coalesce((select jsonb_agg(jsonb_build_object('id', x.id, 'start', x.start_date, 'last', x.last_date, 'back', x.return_date, 'days', x.days, 'status', x.status) order by x.start_date desc)
      from (select * from domestic_staff_bookings where staff_id = v and last_date >= td - 60 order by start_date desc limit 12) x), '[]'::jsonb));
end $$;

create function public.ds_me_check(p_user uuid, p_start date, p_last date) returns jsonb
language sql stable security definer set search_path = public as $$ select ds_check(ds_me_id(p_user), p_start, p_last, true) $$;

create function public.ds_me_request(p_user uuid, p_start date, p_last date) returns jsonb
language plpgsql security definer set search_path = public as $$
declare v uuid := ds_me_id(p_user); c jsonb; actor text;
begin
  perform pg_advisory_xact_lock(326001);
  c := ds_check(v, p_start, p_last, true);
  if c->>'problem' is not null then return jsonb_build_object('saved', false, 'check', c); end if;
  select coalesce(login_email, display_name) into actor from domestic_staff where id = v;
  perform ds_insert(v, p_start, p_last, 'pending', true, actor, null, null);
  return jsonb_build_object('saved', true, 'check', c, 'staff', (select display_name from domestic_staff where id = v), 'alerts', ds_alert_to(v, actor));
end $$;

create function public.ds_me_cancel(p_user uuid, p_id uuid) returns jsonb
language plpgsql security definer set search_path = public as $$
declare v uuid := ds_me_id(p_user); b domestic_staff_bookings;
begin
  update domestic_staff_bookings set status = 'cancelled', decided_at = now() where id = p_id and staff_id = v and status = 'pending' returning * into b;
  if not found then raise exception 'Only a request still waiting can be cancelled.' using errcode = '22023'; end if;
  insert into domestic_staff_audit (staff_id, booking_id, action, detail, actor)
  select v, p_id, 'cancelled', ds_d(b.start_date) || ' to ' || ds_d(b.last_date) || ' (' || b.days || ' days)', coalesce(login_email, display_name) from domestic_staff where id = v;
  return jsonb_build_object('saved', true);
end $$;

-- Server only: no browser can call any of these.
do $$ declare f record; begin
  for f in select p.oid::regprocedure as sig from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and p.proname like 'ds\_%' loop
    execute format('revoke all on function %s from public, anon, authenticated', f.sig);
    execute format('grant execute on function %s to service_role', f.sig);
  end loop;
end $$;
