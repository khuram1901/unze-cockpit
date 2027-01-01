# Database function gates (Jan 2027 security pass)

Migrations 317-324. Rule: every SECURITY DEFINER function a signed-in user can call must either
check who is asking inside, or be closed to browsers (service_role only).

- 317: closed 18 functions to signed-out callers; default privileges no longer grant anon/PUBLIC on new functions.
- 318: closed 34 server-only / unused functions to browsers.
- 319-324: gated wrappers. Originals are renamed `<name>__impl` (service_role only); a wrapper with the original name
  runs an `assert_*` check first. Helper: `public._wrap_with_gate(name, gate_statement)`. Undo files: docs/backups/3xx_undo.sql.
  - 319 restaurant P&L (rest_*), 320 finance cash/PDC/budget, 321 receivables + investments (+PA dividends),
    322 get_my_conversations (own chats only), 323 audit log + HR + tax dashboards, 324 generators.
- When adding a function that returns business data: write the assert_* check inside it, or wrap it with _wrap_with_gate.
- Left open on purpose (counts only, many roles use them): get_plant_kpis, get_production_summary, get_monthly_plant_actuals,
  get_department_kpi_counts, get_task_dashboard_stats, get_task_filter_options, get_recurring_task_cycle_status, get_notification_badge_counts.
- RLS helpers (is_admin_tier, is_month_locked, can_*_rls) must stay executable by signed-in users.
- ingest_pension_price is protected by a vault secret (GitHub job), not by login.
- Note: khuram1901@gmail.com is marked inactive in members, so DB P&L checks refuse it; use k.saleem@unzegroup.com.
