# Admin Operations — Decisions

## Domestic Staff tab (Khuram, 02/01/2027)

Days off for household staff. Replaces Akhlaq's monthly email sheet.
Tab: `/admin?tab=domestic_staff` (last tab). Staff page: `/days-off`. Migrations: 326, 326b, 326c.

### People
Yameen (HR 5472), Khalid Hussain (5212), Walayat Hussain (442, "Wilayat" in HR), Mubashar 97Y (8357), M. Rafique (8459).
HR stores three of them only as "Muhammad", so the app keeps Khuram's names and links by HR code.

### Who can do what
| | See | Book | Approve / override / opening balance / logins |
|---|---|---|---|
| Khuram | yes | yes | yes |
| Akhlaq, Asad Maqsood | yes | yes | yes |
| Sunaina | yes | yes, needs approval | no |
| The five staff | own record only | yes, needs approval | no |
- Toggles: `admin_ops.domestic_staff` (see and book) and `admin_ops.domestic_staff_manage` (the rest). Off by default, not given by role, so Kamran does not have it.
- Asad has every Admin Operations tab **except Payments**: he has the Executive role, which never sees financial data.

### Rules
1. 4 days are added on the 1st of each month, from the opening balance date. Unused days and minus balances carry over, no limit.
2. Opening balances are 01/01/2027, before January's 4 days. They can be changed any time; every change is kept in History.
3. Every day away counts, Sundays and holidays too. The day back does not. Full days only. No limit on days in a row.
4. Balance above zero: can ask for up to 2 days more than they have (lowest -2). More needs an override with a reason.
5. Zero or below: cannot ask until above zero again, unless overridden with a reason. Future months' days never count early.
6. Two people are never off on the same day. The next person can leave 2 days after the last day off (off until the 10th: from the 12th). **Nobody can override this.**
7. Days are held, and come off the balance, while a request waits. Rejecting or cancelling gives them back.
8. Staff ask from tomorrow up to 60 days ahead. The office can also record past days, back to the opening date.
9. Blocked days show staff "Unavailable", never a name.
10. Each request emails Akhlaq, Sunaina and Asad (not the person who made it) and shows in the bell. Bookings by a manager are approved at once, with no email.

### How it is enforced
- All logic is in `ds_*` functions (service role only). `ds_check()` is the one rule check; rule 6 is also two exclusion constraints on `domestic_staff_bookings`, so it holds even for two requests at the same moment.
- Tables have RLS on with no policies: browsers cannot read them.
- Staff logins carry `app_metadata.domestic_staff = true` and are not in `members`. Four blocks: redirect (`DomesticStaffFence` in the root layout), `middleware.ts` (every API except `/api/days-off` is 403), the database gate (`api_gate()`, runs before every REST/RPC request) and a storage policy.
- **Never drop `public.api_gate()`** without first running `alter role authenticator reset pgrst.db_pre_request; notify pgrst, 'reload config';` or the whole app stops.
- Logins are made from the tab (Create login). The temporary password shows once and must be changed; Google sign-in skips it. Most HR emails for these staff look made up: always get the real one.
- Test accounts see only `is_test` people and never trigger email. `canSeeDomesticStaff()` in `permissions.ts` must match `ds_access()`.
