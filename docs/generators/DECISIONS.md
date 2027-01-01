# Generators — Architecture & Decisions

_Last updated: 2026-10-18_

## Scope

Diesel refuelling and maintenance logging for the Unze Group's generator fleet,
accessible from `/daily-entry` (entry users) and Admin Operations → Generators tab
(admin/CEO users).

---

## Database

### Tables

| Table | Purpose |
|---|---|
| `generators` | Master list of generators linked to `admin_locations` |
| `generator_fuel_log` | Per-refuel records; generated columns for hours_run, litres_per_hour, cost_per_hour |
| `generator_maintenance_log` | Per-service records; generated column for total_cost |
| `generator_thresholds` | Admin-editable alert thresholds (unusual_pct, service_hours, days_amber, days_red) |

### Generated columns (all calculations in Supabase, never JS)

- `generator_fuel_log.hours_run` = `present_hours - previous_hours`
- `generator_fuel_log.litres_per_hour` = `qty_litres / hours_run`
- `generator_fuel_log.cost_per_hour` = `total_cost / hours_run`
- `generator_fuel_log.total_cost` = `rate_per_litre * qty_litres`
- `generator_maintenance_log.total_cost` = sum of all 8 cost columns

### Migrations (numbered)

| # | File | Description |
|---|---|---|
| 276 | `276_generators_schema.sql` | Tables, generated columns, RLS policies |
| 277 | `277_generators_rpcs.sql` | All RPCs: insert, fetch, update, soft-delete, summary, thresholds |
| 278 | `278_generators_import.sql` | Historical diesel data import (23 generators, Diesel Format rows) |
| 279 | _(skipped)_ | — |
| 280 | `280_generator_analytics.sql` | Analytics RPC for per-location infographics |
| 281 | `281_generator_entry_widget_grants.sql` | Widget grants for 5 named users |
| 282 | `282_fix_generator_entry_user_rpc.sql` | Fix `is_generator_entry_user()` to check widget overrides |

---

## Access Control

### Decision: two-tier access

**Rationale:** Entry users (drivers, admin officers) should be able to log fuel
without seeing admin dashboards. Widget overrides provide fine-grained grant
without touching `auth.users`.

| Who | Access |
|---|---|
| `khuram1901@gmail.com` (main admin) | Always allowed (`isMainAdmin` in `permissions.ts`) |
| Role = CEO or Admin in `members` | Always allowed (`isAdminTier`) |
| Role = Manager/Member AND dept = Admin | Allowed by role check in `is_generator_entry_user()` |
| Anyone with `admin_ops.generators_entry = true` in `member_widget_overrides` | Allowed (widget override path added in migration 282) |
| Everyone else | Blocked at RPC level with `RAISE EXCEPTION 'Access denied'` |

### Widget keys

- `admin_ops.generators` — Admin Operations → Generators tab
- `admin_ops.generators_entry` — `/daily-entry` generator forms (off by default)

Both appear in `WIDGET_REGISTRY` and render as toggles in the Member Access Matrix.

---

## Generator Data

### Seeded generators (23 rows from Excel)

Linked to `admin_locations` by name match (case-insensitive, trimmed).

**Unmatched locations** (no `admin_locations` row; imported with `location_id = NULL`):
- Family Residence Lahore
- Family Residence Islamabad
- Baranh Y-Block
- Baranh DHA Raya
- Warehouse Gajumatta

→ **Decision:** Imported with `location_id = NULL` pending approval to add these
locations to `admin_locations`. Do not create `admin_locations` rows without owner approval.

### Name corrections applied during import

| Excel spelling | Corrected to |
|---|---|
| Jhondeer | John Deere |
| Kharrian | Kharian |

---

## UI Decisions

### /daily-entry — form shape

**Decision:** Generator fuel and maintenance forms are added as separate form buttons
(`"gen_fuel"` and `"gen_maintenance"`) rather than as a Vehicles/Generators switch
inside the existing buttons. This was pragmatic given the existing FORMS array pattern;
a switch-inside-button redesign would require restructuring the form list significantly.

→ **Outstanding:** Spec originally called for `Vehicles | Generators` toggle inside
the Fuel and Maintenance buttons. Revisit if UX feedback calls for it.

### Previous hours auto-lock

Once a generator has refuel history, `previous_hours` is auto-filled from the last
refuel's `present_hours` and locked (read-only). Only the very first entry allows
manual entry of `previous_hours`. This prevents meter drift.

### Seed rows

Historical import rows are tagged `is_seed = true` and excluded from the "last refuel"
context hint displayed on the form. Only real entries update the hint.

---

## Admin Operations tab

- Positioned **before** Visitors in the tab list.
- Sub-tabs: Diesel | Maintenance | Master | Analytics
- All table data fetched via RPCs (never raw table reads from the client).
- Soft delete: rows marked `deleted_at` / `deleted_by` / `delete_reason`; not shown by default.
- Edit with audit trail: `updated_at` and `updated_by` columns.

---

## Report Tab (migration 295 — applied 2026-11-05)

### Overview

A 4th sub-tab "📋 Report" added to Admin Operations → Generators. Provides date-range-scoped
analytics with three views: Fleet Overview, Single Generator, and Compare.

### Database (migration 295)

| RPC | Signature | Purpose |
|---|---|---|
| `get_generator_report_fleet` | `(p_date_from date, p_date_to date)` | Per-generator aggregates + 4-month fuel pivot. Returns one row per active generator with any fuel/maint data in range. Sorted by `avg_cost_per_hour ASC` (most efficient first). |
| `get_generator_history` | `(p_generator_id uuid, p_date_from date, p_date_to date)` | UNION ALL of fuel + maintenance events for one generator, sorted newest-first. |

Both RPCs: `STABLE SECURITY DEFINER SET search_path = public`. `REVOKE ALL FROM anon; GRANT EXECUTE TO authenticated`.

Monthly pivot in `get_generator_report_fleet` uses `generate_series` CTE to compute up to 4
months within the range, then pivots with `CASE WHEN ml.rn = N`. Month labels (e.g. "Aug",
"Sep") embedded as `m1_label`–`m4_label` columns — frontend never computes dates.

### API routes added (`app/api/admin/generators/route.ts`)

- `GET ?type=report_fleet&from=YYYY-MM-DD&to=YYYY-MM-DD` → calls `get_generator_report_fleet`
- `GET ?type=report_history&generator_id=UUID&from=…&to=…` → calls `get_generator_history`

### UI decisions

**Default date range:** last 3 months (`xMonthsAgo(3)` to today) — same utility already used
elsewhere in the page.

**Three sub-views:**
- **Fleet Overview** — 5 KPI cards (total cost, litres, hours, refuels, services) + efficiency
  ranking table (rank badge, green ✓ first row, red ↑ last row) + monthly fuel cost trend table.
- **Single Generator** — dropdown (from existing `genMeta` state; no extra fetch) + 8 KPI tiles
  + event log timeline (⛽ Fuel vs 🔧 Service badges).
- **Compare** — pill-button multi-selector (up to 5 generators) + side-by-side metric table
  (best=green ✓, worst=red ↑) + monthly fuel trend table per selected generator.

**PDF download:** `window.print()` + `@media print` CSS in `app/globals.css`. Hides all app
chrome; shows only `#gen-report-print` div. Zero cost, no library.

**Permission guard:** existing `canManageGenerators(u: UserCtx)` — no new permission needed.

### Commits

- `0db7153` — Generator Report tab (Fleet Overview, Single, Compare, PDF download)

### Live test results (2026-11-05)

All three views confirmed working on `pulse.unze.co.uk` commit `0db7153`:
- **Fleet Overview:** 22 generators ranked, Aug/Sep/Oct/Nov monthly columns, all KPI cards populated
- **Single Generator:** KPI tiles + event history; dates in DD/MM/YYYY (e.g. 06/10/2026 ✅)
- **Compare:** 3 generators selected; green ✓ best / red ↑ highest highlights correct

---

## Open Items

- [ ] Create `admin_locations` rows for 5 unmatched locations (needs owner approval)
- [ ] Run full test-user workflow (CEO, manager toggle on/off, member blocked)
- [ ] Clean up test data after smoke test

---

## Update 01/01/2027 (migrations 313–315)

- **Add Generator dropdown** lists every active location (`type=locations`), not only locations that already have a generator. Sunaina can now add Manga Warehouse, Daska, Sheikhupura, Madison Mall. LDS Mall is a branch only — no generator.
- **Standard consumption (migration 314):** `generators.standard_l_per_hr` (litres per hour), filled from Generator_Average.xlsx for 20 generators (Head Office Gen-61 = 12, Gen-62 = 15). Diesel Log shows Standard L/hr, Variance % and a red flag; Master List cards show the standard; Add/Edit Generator has the field.
- **Held until Khuram decides:** DHA Y Block (file row "137-Y Block"), W210 - Khuram (file row "765-Z Block"), and 6 file rows with no generator in the app (HO 61-XX 80 kVA, Bahria Town Honda, 97Y Y Block, Khuda Baksh Colony, Factory Manga Mandi, 2nd Jhang Cummins).
- **Flag level:** `generator_thresholds.unusual_consumption_pct` changed 30 → **10** (Khuram, 01/01/2027). Previous value 30. Applies to the Diesel Log flag, the summary unusual flag and the report.
- **Maintenance log (313):** "Work carried out" column shows remarks, vendor and service hours.
- **One-page generator report (315):** `get_generator_report(generator_id, from, to)` returns everything as JSON (generator admins only). Layout in `app/admin/generatorReportHtml.ts`; buttons: "Download report" in the History drawer (range: all time / 12 / 6 / 3 months) and "Report" on each Master List card. Sections: key numbers, L/hr chart against standard, maintenance by area, the "Other" work with remarks, service history, analysis flags (over standard, low readings, duplicate refills, service overdue per `service_overdue_hours`, missing vendor, Other ≥ 30% of spend).
