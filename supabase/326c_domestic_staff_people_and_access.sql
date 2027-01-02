-- 326c — The five people, January 2027 bookings and who has access (approved by Khuram 02/01/2027)
-- Opening balances are Akhlaq's January sheet "Previous Balance" (before January's 4 days are added).
insert into domestic_staff (employee_code, display_name, designation, sort_order, opening_balance, opening_date)
select v.code, v.nm, v.desg, v.ord, v.bal, date '2027-01-01'
from (values ('5472','Yameen','Driver',1,4), ('5212','Khalid Hussain','Driver',2,1), ('442','Walayat Hussain','Guard',3,-20),
             ('8357','Mubashar (97Y)','Driver',4,10), ('8459','M. Rafique','Helper',5,4)) v(code,nm,desg,ord,bal)
where exists (select 1 from flw_employees f where f.employee_code = v.code and f.is_active);

select ds_insert((select id from domestic_staff where employee_code = '5472'), '2027-01-02', '2027-01-10', 'approved', false, 'k.saleem@unzegroup.com', 'Loaded from Akhlaq''s January sheet', null);
select ds_insert((select id from domestic_staff where employee_code = '5212'), '2027-01-12', '2027-01-17', 'pending',  false, 'k.saleem@unzegroup.com', 'Loaded from Akhlaq''s January sheet', null);

-- Akhlaq and Asad: book, approve, override. Sunaina: book only. Khuram's logins have both built in.
insert into member_widget_overrides (member_id, widget_key, visible, updated_at)
select m.id, k.key, true, now() from members m
join (values ('akhlaq@unze.co.uk','admin_ops.domestic_staff'), ('akhlaq@unze.co.uk','admin_ops.domestic_staff_manage'),
             ('asad.maqsood@unze.co.uk','admin_ops.domestic_staff'), ('asad.maqsood@unze.co.uk','admin_ops.domestic_staff_manage'),
             ('sunaina@unze.co.uk','admin_ops.domestic_staff')) k(email,key) on k.email = lower(m.email)
on conflict (member_id, widget_key) do update set visible = excluded.visible, updated_at = now();

-- Asad: every Admin Operations tab except Payments (Executive role never sees financial data).
-- Before: can_access_admin_ops was null and he had no widget rows. Undo: set it back to null and delete his admin% widget rows.
update member_permissions set can_access_admin_ops = true, updated_at = now()
where member_id = (select id from members where lower(email) = 'asad.maqsood@unze.co.uk');
insert into member_widget_overrides (member_id, widget_key, visible, updated_at)
select m.id, k.key, k.vis, now() from members m
cross join (values ('admin_ops.registrations',true), ('admin_ops.payments',false), ('admin_ops.compliance',true), ('admin_ops.documents',true),
                   ('admin_ops.operations',true), ('admin_ops.generators',true), ('admin_ops.visitors',true), ('admin.visitors_dashboard',true)) k(key,vis)
where lower(m.email) = 'asad.maqsood@unze.co.uk'
on conflict (member_id, widget_key) do update set visible = excluded.visible, updated_at = now();
