// ──────────────────────────────────────────────────────────────────
// Central permission model — SINGLE SOURCE OF TRUTH for access rights.
//
// Every UI gate should consult these helpers instead of inlining
// `role === "Admin" || role === "Executive"` checks. RLS in Supabase
// mirrors the data-level rules (see supabase/027_role_model.sql).
//
// Overrides: the member_permissions table stores per-member boolean
// overrides. When present (non-null), they take precedence over the
// role-based default. Pass them in UserCtx.overrides.
//
// Roles:
//   Admin      — khuram1901@gmail.com only. Everything, unconditionally.
//                The one account that is fully locked in the Access
//                Matrix (no toggle can ever change it) and whose role
//                can never be reassigned.
//   CEO        — added 16 Jul 2026 (was previously two hardcoded email
//                addresses — k.saleem@unzegroup.com, kamran@unze.co.uk —
//                baked directly into isCEO()/isSecondaryCEO() with no
//                override hook at all, so Khuram could not use the
//                Access Matrix to control what Kamran saw; every change
//                had to go through a direct database edit). CEO is now a
//                normal role: full rights by default (same ballpark as
//                Admin), but every one of those defaults is a real
//                member_permissions override like Manager/Member get, so
//                it's fully matrix-controllable per person. Both
//                k.saleem@unzegroup.com (Khuram's second account) and
//                kamran@unze.co.uk are role=CEO. A handful of things stay
//                Admin-only no matter what (see isMainAdmin() call sites):
//                assigning the Admin role to someone, editing/deleting
//                the Admin account, and system backups/restore.
//   Executive  — THE PA (Sundas). Almost-admin EXCEPT finance,
//                receivables, executive dashboard, and HR/Tax/Audit depts
//   Manager    — department-scoped
//   Member     — own tasks only
// ──────────────────────────────────────────────────────────────────

export const CEO_EMAIL = "k.saleem@unzegroup.com";   // Khuram's second account — role CEO
export const CEO2_EMAIL = "kamran@unze.co.uk";       // Kamran Saleem — role CEO, IFPL-scoped via the matrix
export const ADMIN_EMAIL = "khuram1901@gmail.com";
export const PA_EMAIL = "pa.ceo@unze.co.uk";
export const OPS_HOD_EMAIL = "nadeem.khan@unze.co.uk";

// ── Tax specialists ────────────────────────────────────────────────
// Shakeel is the external tax consultant. He is not on the Tax department
// establishment, so no role/department rule can ever grant him the Tax
// pages — the access has to be granted by identity. Until 16 Aug 2026 that
// grant was copy-pasted into four separate client files (the route guard,
// the sidebar, and both tax dashboards), which meant revoking his access
// required finding all four. It lives here now, once.
//
// IMPORTANT: this constant governs the UI only. The database enforces the
// same rule independently in RLS — supabase/069, 070, 124, 144 and 179 all
// hardcode the address. Changing it here does NOT change what the database
// permits; the matching migration has to be written and applied manually.
export const TAX_CONSULTANT_EMAIL = "shakeel@unze.co.uk";
// Awais — in-house tax manager. Same write rights over Tax Notices.
export const TAX_MANAGER_EMAIL = "taxation@unze.co.uk";

// Both of Khuram's own accounts: undeletable, role can never be reassigned
// away, email can never be changed. Kamran and the PA are deliberately
// NOT here any more — as of 16 Jul 2026 they're ordinary (if senior)
// accounts whose role and permissions Khuram can actually edit.
export const PROTECTED_EMAILS = [ADMIN_EMAIL, CEO_EMAIL];

// Fully locked in the Access Matrix UI — every toggle greyed out, nothing
// clickable. Narrowed to true Admin only (16 Jul 2026); it used to also
// cover both CEO emails and the PA, which is what made Kamran's row
// completely uneditable through the UI despite him having real, distinct
// permissions underneath.
export const MATRIX_LOCKED_EMAILS = [ADMIN_EMAIL];

export type PermOverrides = Record<string, boolean | string | null>;

// Widget-level visibility — see supabase/136_widget_visibility.sql and
// app/lib/widgetRegistry.ts. Keyed by widget key (e.g. "home.cash_flow_waterfall"),
// value true/false when Khuram has explicitly set it for this person; absent
// means "use the widget's own default".
export type WidgetOverrides = Record<string, boolean>;

export type UserCtx = {
  email: string | null | undefined;
  role: string | null | undefined;
  department?: string | null;
  company?: string | null;
  overrides?: PermOverrides | null;
  widgetOverrides?: WidgetOverrides | null;
};

function lc(s: string | null | undefined) { return (s || "").toLowerCase(); }

function ov(u: UserCtx, key: string): boolean | null {
  const v = u.overrides?.[key];
  if (v === true || v === false) return v;
  return null;
}

// ── Identity ──────────────────────────────────────────────────────
// Role-based since 16 Jul 2026 (was email-based — see the CEO role note
// in the header comment above for why that was a problem).
export function isCEO(u: UserCtx) { return u.role === "CEO"; }
// True only for Khuram's k.saleem account — for routing/identity purposes
// (which dashboard, which Gmail/Drive integration owns), not permissions.
export function isPrimaryCEO(u: UserCtx) { return lc(u.email) === CEO_EMAIL; }
// True only for Kamran — used to route him to his own dashboard.
export function isSecondaryCEO(u: UserCtx) { return lc(u.email) === CEO2_EMAIL; }
export function isMainAdmin(u: UserCtx) { return lc(u.email) === ADMIN_EMAIL; }
// External tax consultant (Shakeel) — see TAX_CONSULTANT_EMAIL above.
export function isTaxConsultant(u: UserCtx) { return lc(u.email) === TAX_CONSULTANT_EMAIL; }
// Either tax specialist — the two people who may edit Tax Notices without
// holding a Tax department role.
export function isTaxSpecialist(u: UserCtx) {
  return lc(u.email) === TAX_CONSULTANT_EMAIL || lc(u.email) === TAX_MANAGER_EMAIL;
}
export function isPA(u: UserCtx) { return lc(u.email) === PA_EMAIL || u.role === "Executive"; }

// Khuram has two real login identities (khuram1901@gmail.com = Admin,
// k.saleem@unzegroup.com = CEO) that are the same person for any "does
// this belong to me" comparison. Found 18 Jul 2026: a task got routed
// (on Submit) to whichever of his accounts is set as a report's
// manager_id — if he happened to be logged in as the OTHER account, the
// "Mine" task filter compared his session email to that literal string
// and the task silently never showed up as his, even though he could
// still find and act on it via "Everyone" (isPrivileged() covers that
// part). Anywhere the UI decides "is this task/record mine" by exact
// email equality, compare against this list instead of the raw session
// email so it doesn't matter which of his two accounts routed it or
// which one he's currently logged into.
export function myIdentityEmails(email: string | null | undefined): string[] {
  const e = lc(email);
  if (!e) return [];
  if (e === ADMIN_EMAIL || e === CEO_EMAIL) return [ADMIN_EMAIL, CEO_EMAIL];
  return [e];
}

// ── CEO assignment lock ──────────────────────────────────────────────
// Khuram (24/07/2026): "no one is assigning task to me or Kamran as we
// are the ceo, they can ask us questions comments" — questions go
// through the Waiting Reply flow (which CAN be tagged to a CEO); actual
// task assignment to a CEO account is locked. Only the CEOs themselves
// (either of Khuram's two accounts, or Kamran) and the PA — who manages
// the CEO's task list on his behalf — may still pick them as assignee.
// Enforced server-side in createTaskCore AND filtered out of every
// assignee picker client-side (filterAssignableMembers below).
export const CEO_ASSIGN_LOCKED_EMAILS = [ADMIN_EMAIL]; // CEO_EMAIL + CEO2_EMAIL unlocked 22/09/2026 — only khuram1901@gmail.com stays locked

export function canAssignToCeos(viewerEmail: string | null | undefined): boolean {
  const e = lc(viewerEmail);
  return !!e && [ADMIN_EMAIL, CEO_EMAIL, CEO2_EMAIL, PA_EMAIL].includes(e);
}

export function filterAssignableMembers<T extends { email?: string | null }>(
  members: T[],
  viewerEmail: string | null | undefined,
): T[] {
  if (canAssignToCeos(viewerEmail)) return members;
  return members.filter((m) => !CEO_ASSIGN_LOCKED_EMAILS.includes(lc(m.email) || ""));
}

export function isAdminTier(u: UserCtx) {
  return isMainAdmin(u) || u.role === "Admin" || isCEO(u);
}

export function isPrivileged(u: UserCtx) {
  return isAdminTier(u) || u.role === "Executive";
}

// ── Finance ───────────────────────────────────────────────────────
export function canViewFinance(u: UserCtx) {
  // Found during the 15 Jul 2026 audit: isPA() used to be checked AFTER
  // the per-member override, so a mis-set Access Matrix override could
  // let a PA account see finance data through this shared helper — in
  // direct conflict with the standing rule "PA never sees financial
  // data. Ever." isPA() is now checked first, unconditionally, so no
  // override can ever grant a PA account finance access via this path.
  if (isPA(u)) return false;
  const o = ov(u, "can_view_finance");
  if (o !== null) return o;
  if (isAdminTier(u)) return true;
  return isManagerTier(u.role) && u.department === "Finance & Tax";
}

export function canEditFinance(u: UserCtx) {
  const o = ov(u, "can_edit_finance");
  if (o !== null) return o;
  return canViewFinance(u);
}

export function financeCompanies(u: UserCtx): "both" | "UTPL" | "IFPL" | "none" {
  if (!canViewFinance(u)) return "none";
  const scopeOv = u.overrides?.finance_company_scope;
  if (scopeOv === "UTPL" || scopeOv === "IFPL" || scopeOv === "both") return scopeOv;
  if (isAdminTier(u) || !u.company || u.company === "Unze Group") return "both";
  if (u.company.startsWith("Unze Trading")) return "UTPL";
  if (u.company.startsWith("Imperial")) return "IFPL";
  return "both";
}

// ── Imperial Footwear P&L (named access) ──────────────────────────
// The Imperial P&L page is restricted to Khuram, Kamran, Shakeel and
// Shahida. Admin + CEO roles pass by default (Khuram's accounts, Kamran);
// Shakeel and Shahida hold per-member overrides (migration 144). PA is
// blocked unconditionally, before any override — house rule 6.
export function canViewIfplPnl(u: UserCtx) {
  if (isPA(u)) return false;
  const o = ov(u, "can_view_ifpl_pnl");
  if (o !== null) return o;
  return isAdminTier(u);
}

// ── Unze Trading P&L (named access) ───────────────────────────────
// Khuram, 18/10/2026: strictly Khuram, Kamran, Sania and Shakeel. Admin/CEO
// roles pass by default; everyone else only via the Access Matrix toggle
// (member_permissions.can_view_unze_pnl, migration 279). PA never. The
// database enforces the same rule (can_view_unze_pnl_db) on every RPC.
export function canViewUnzePnl(u: UserCtx) {
  if (isPA(u)) return false;
  const o = ov(u, "can_view_unze_pnl");
  if (o !== null) return o;
  return isAdminTier(u);
}

// ── Group HR dashboard (CEO view — payroll across all companies) ──
// Same model as canViewIfplPnl: PA blocked unconditionally (rule 6 —
// payroll is financial data), Admin/CEO roles by default, everyone else
// via the Access Matrix toggle (member_permissions.can_view_group_hr,
// migration 234).
export function canViewGroupHR(u: UserCtx) {
  if (isPA(u)) return false;
  const o = ov(u, "can_view_group_hr");
  if (o !== null) return o;
  return isAdminTier(u);
}

// ── Restaurants P&L (Baranh + Haute Dolci) ────────────────────────
// Same model as canViewIfplPnl: PA blocked unconditionally, Admin/CEO
// roles by default, everyone else via the Access Matrix toggle
// (member_permissions.can_view_restaurants_pnl, migration 151).
export function canViewRestaurantsPnl(u: UserCtx) {
  if (isPA(u)) return false;
  const o = ov(u, "can_view_restaurants_pnl");
  if (o !== null) return o;
  return isAdminTier(u);
}

// ── Per-company hospitality finance pages (migration 298) ─────────
// Three separate keys so a Baranh/HD/KKJ manager can be granted access
// to only their own company's finance page without seeing the others.
// PA is always blocked; Admin/CEO always allowed; everyone else needs
// the specific toggle in the Access Matrix.
export function canViewBaranhFinance(u: UserCtx) {
  if (isPA(u)) return false;
  const o = ov(u, "can_view_baranh_finance");
  if (o !== null) return o;
  return isAdminTier(u);
}
export function canViewHauteDolciFinance(u: UserCtx) {
  if (isPA(u)) return false;
  const o = ov(u, "can_view_haute_dolci_finance");
  if (o !== null) return o;
  return isAdminTier(u);
}
export function canViewKkJhangFinance(u: UserCtx) {
  if (isPA(u)) return false;
  const o = ov(u, "can_view_kk_jhang_finance");
  if (o !== null) return o;
  return isAdminTier(u);
}

// Helper used by the [company] finance page to check per-company restaurant
// access when the user does not hold general finance access.
// @deprecated — use canViewCompanyFinance() which also covers UTPL and Imperial.
export function canViewRestaurantCompanyFinance(u: UserCtx, slug: string): boolean {
  if (slug === "baranh")      return canViewBaranhFinance(u);
  if (slug === "haute-dolci") return canViewHauteDolciFinance(u);
  if (slug === "kk-jhang")    return canViewKkJhangFinance(u);
  return false;
}

// ── Per-company finance pages for UTPL and Imperial (migration 299) ───
// Same pattern as migration 298 (restaurant companies). The Imperial
// toggle grants Finance Overview only — the Retail Sales tab remains gated
// by the separate imperial.retail_sales widget.
export function canViewUnzeTradingFinance(u: UserCtx): boolean {
  if (isPA(u)) return false;
  const o = ov(u, "can_view_unze_trading_finance");
  if (o !== null) return o;
  if (isAdminTier(u)) return true;
  // Fall through: existing UTPL-scoped finance users keep access unchanged.
  if (canViewFinance(u)) {
    const scope = financeCompanies(u);
    return scope === "both" || scope === "UTPL";
  }
  return false;
}

export function canViewImperialFinance(u: UserCtx): boolean {
  if (isPA(u)) return false;
  const o = ov(u, "can_view_imperial_finance");
  if (o !== null) return o;
  if (isAdminTier(u)) return true;
  // Fall through: existing IFPL-scoped finance users keep access unchanged.
  if (canViewFinance(u)) {
    const scope = financeCompanies(u);
    return scope === "both" || scope === "IFPL";
  }
  return false;
}

// Covers all per-company finance page grants — restaurants, Unze Trading,
// and Imperial. Used by the [company] finance page access guard and
// canSeeFinanceOverview to let through users who hold only a single-company
// toggle rather than the full finance role.
// ── Unze London UK finance page (migration 304) ───────────────────────
// Same pattern as the UTPL/Imperial toggles above. PA always blocked;
// Admin/CEO always allowed; everyone else needs the explicit toggle.
export function canViewUnzeLondonFinance(u: UserCtx): boolean {
  if (isPA(u)) return false;
  const o = ov(u, "can_view_unze_london_finance");
  if (o !== null) return o;
  return isAdminTier(u);
}

// ── Unze London UK P&L page (migration 304) ────────────────────────────
export function canViewUzlPnl(u: UserCtx): boolean {
  if (isPA(u)) return false;
  const o = ov(u, "can_view_uzl_pnl");
  if (o !== null) return o;
  return isAdminTier(u);
}

// Covers all per-company finance page grants — restaurants, Unze Trading,
// Imperial, and Unze London UK. Used by the [company] finance page access
// guard and canSeeFinanceOverview to let through users who hold only a
// single-company toggle rather than the full finance role.
export function canViewCompanyFinance(u: UserCtx, slug: string): boolean {
  if (slug === "baranh")       return canViewBaranhFinance(u);
  if (slug === "haute-dolci")  return canViewHauteDolciFinance(u);
  if (slug === "kk-jhang")     return canViewKkJhangFinance(u);
  if (slug === "unze-trading") return canViewUnzeTradingFinance(u);
  if (slug === "imperial")     return canViewImperialFinance(u);
  if (slug === "unze-london")  return canViewUnzeLondonFinance(u);
  return false;
}

// ── Receivables ───────────────────────────────────────────────────
export function canViewReceivables(u: UserCtx) {
  // Same override-before-PA ordering bug as canViewFinance, fixed the
  // same way on 15 Jul 2026 — isPA() checked first, unconditionally.
  if (isPA(u)) return false;
  const o = ov(u, "can_view_receivables");
  if (o !== null) return o;
  if (isAdminTier(u)) return true;
  return isManagerTier(u.role) && (u.department === "Finance & Tax" || u.department === "Unze Trading Operations");
}

export function canEditReceivables(u: UserCtx) {
  const o = ov(u, "can_edit_receivables");
  if (o !== null) return o;
  return isAdminTier(u) || u.department === "Unze Trading Operations";
}

// ── Executive dashboard ───────────────────────────────────────────
export function canViewExecutiveDashboard(u: UserCtx) {
  const o = ov(u, "can_view_executive_dashboard");
  if (o !== null) return o;
  return isAdminTier(u);
}

// ── Operations dashboard ──────────────────────────────────────────
export function canViewOperations(u: UserCtx) {
  const o = ov(u, "can_view_operations_dashboard");
  if (o !== null) return o;
  return isAdminTier(u) || u.department === "Unze Trading Operations";
}

export function canViewStock(u: UserCtx) {
  const o = ov(u, "can_view_stock");
  if (o !== null) return o;
  return isAdminTier(u) || u.department === "Unze Trading Operations";
}

// Guarantees: Finance & Tax + Unze Trading Operations (they chase releases)
export function canViewGuarantees(u: UserCtx) {
  // Same override-before-PA ordering bug as canViewFinance, fixed the
  // same way on 15 Jul 2026 — isPA() checked first, unconditionally.
  if (isPA(u)) return false;
  const o = ov(u, "can_view_guarantees");
  if (o !== null) return o;
  if (isAdminTier(u)) return true;
  return isManagerTier(u.role) && (u.department === "Finance & Tax" || u.department === "Unze Trading Operations");
}

// Full guarantee details (limits, cash margin, bank charges, facility utilisation)
// Ops team gets chase-only view — no financial figures
export function canViewGuaranteeFinancials(u: UserCtx) {
  if (isPA(u)) return false;
  if (isAdminTier(u)) return true;
  return isManagerTier(u.role) && u.department === "Finance & Tax";
}

export function canManageGuarantees(u: UserCtx): boolean {
  // Same override-before-PA ordering bug as canViewFinance, fixed the
  // same way on 15 Jul 2026 — isPA() checked first, unconditionally.
  if (isPA(u)) return false;
  const o = ov(u, "can_manage_guarantees");
  if (o !== null) return o;
  if (isAdminTier(u)) return true;
  return isManagerTier(u.role) && u.department === "Finance & Tax";
}

// Bank Alliances (card-discount reimbursement from banks): Admin tier +
// Finance & Tax managers by default. PA / Executive NEVER — checked first.
export function canViewBankAlliances(u: UserCtx): boolean {
  if (isPA(u)) return false;
  // Members → widgets "Show / Hide" wins, then the older permission flag, then role default.
  const w = u.widgetOverrides?.["bank_alliances.view"];
  if (w === true || w === false) return w;
  const o = ov(u, "can_view_bank_alliances");
  if (o !== null) return o;
  if (isAdminTier(u)) return true;
  return isManagerTier(u.role) && u.department === "Finance & Tax";
}

export function canManageBankAlliances(u: UserCtx): boolean {
  if (!canViewBankAlliances(u)) return false;
  const w = u.widgetOverrides?.["bank_alliances.manage"];
  if (w === true || w === false) return w;
  const o = ov(u, "can_manage_bank_alliances");
  if (o !== null) return o;
  if (isAdminTier(u)) return true;
  return isManagerTier(u.role) && u.department === "Finance & Tax";
}

export function canManageStock(u: UserCtx) {
  const o = ov(u, "can_manage_stock");
  if (o !== null) return o;
  return isAdminTier(u) || (isManagerTier(u.role) && u.department === "Unze Trading Operations");
}

// ── Tasks & meetings ──────────────────────────────────────────────
// Returns the email of the member this user is scoped to (e.g. Kamran for
// his EAs). When set, the app shows the user their own tasks/minutes PLUS
// the scoped member's. Null means no scoping — show all or own only.
export function scopedToMemberEmail(u: UserCtx): string | null {
  const v = u.overrides?.["scoped_to_member_email"];
  return typeof v === "string" && v.length > 0 ? v : null;
}

export function canSeeAllTasks(u: UserCtx) {
  const o = ov(u, "can_see_all_tasks");
  if (o !== null) return o;
  return isPrivileged(u);
}

export function canCreateAssignments(u: UserCtx) {
  // Access Matrix is the single source of truth for task creation.
  // If the member has an explicit override (true or false), honour it.
  // Otherwise default to true — every authenticated user can create tasks
  // unless Khuram has explicitly revoked it via the Access Matrix.
  const o = ov(u, "can_create_tasks");
  if (o !== null) return o;
  return true;
}

export function canReviewTasks(u: UserCtx) {
  const o = ov(u, "can_review_tasks");
  if (o !== null) return o;
  return isPrivileged(u);
}

export function canManageRecurringTasks(u: UserCtx) {
  const o = ov(u, "can_manage_recurring_tasks");
  if (o !== null) return o;
  return isPrivileged(u);
}

export function canManageCalendarRequests(u: UserCtx) {
  const o = ov(u, "can_manage_calendar");
  if (o !== null) return o;
  return isPrivileged(u);
}

export function canManageTaxNotices(u: UserCtx): boolean {
  // Same override-before-PA ordering bug as canViewFinance, fixed the
  // same way on 15 Jul 2026 — isPA() checked first, unconditionally.
  if (isPA(u)) return false;
  const o = ov(u, "can_manage_tax_notices");
  if (o !== null) return o;
  if (isAdminTier(u)) return true;
  return false;
}

export function canSeeAllMinutes(u: UserCtx) {
  const o = ov(u, "can_see_all_minutes");
  if (o !== null) return o;
  return isPrivileged(u);
}

export function canManageMeetings(u: UserCtx): boolean {
  const o = ov(u, "can_manage_meetings");
  if (o !== null) return o;
  return isPrivileged(u);
}

// ── Members / settings ────────────────────────────────────────────
export function canManageMembers(u: UserCtx) {
  const o = ov(u, "can_view_members");
  if (o !== null) return o;
  return isPrivileged(u);
}

export function canAddMembers(u: UserCtx) {
  const o = ov(u, "can_add_members");
  if (o !== null) return o;
  return isPrivileged(u);
}

export function canViewAuditLog(u: UserCtx) {
  const o = ov(u, "can_view_audit_log");
  if (o !== null) return o;
  return isPrivileged(u);
}


export function canSeeSettings(u: UserCtx) {
  return canManageMembers(u) || canViewAuditLog(u);
}

export function canImportExport(u: UserCtx) {
  const o = ov(u, "can_import_export");
  if (o !== null) return o;
  return isPrivileged(u);
}

// ── Member administration rules ───────────────────────────────────

// Director role (added 09/09/2026, Khuram): department heads above Manager.
// Directors carry the same department-scoped powers as Managers — every
// "is this a Manager of dept X" check accepts either role.
export function isManagerTier(role: string | null | undefined): boolean {
  return role === "Manager" || role === "Director";
}

export function assignableRoles(u: UserCtx): string[] {
  // Assigning the Admin role is the one thing CEO-tier can't do, even
  // though CEO otherwise defaults to full rights — see the CEO role note
  // at the top of this file.
  if (isMainAdmin(u) || u.role === "Admin") return ["Admin", "CEO", "Executive", "Director", "Manager", "Member"];
  if (isCEO(u)) return ["CEO", "Executive", "Director", "Manager", "Member"];
  if (u.role === "Executive") return ["Manager", "Member"];
  return [];
}

export function canChangePasswordFor(actor: UserCtx, target: UserCtx): boolean {
  const o = ov(actor, "can_reset_passwords");
  if (o === false) return lc(actor.email) === lc(target.email);
  if (isAdminTier(actor)) return true;
  if (o === true) return true;
  if (actor.role === "Executive") {
    if (lc(actor.email) === lc(target.email)) return true;
    return target.role === "Member";
  }
  return lc(actor.email) === lc(target.email);
}

export function canEditMember(actor: UserCtx, target: UserCtx): boolean {
  // Khuram's own two accounts: only the true Admin account can edit them
  // (not just any CEO-tier actor) — tightened 16 Jul 2026 alongside making
  // CEO a real, assignable role.
  if (PROTECTED_EMAILS.includes(lc(target.email)) && lc(actor.email) !== lc(target.email)) {
    return isMainAdmin(actor) || actor.role === "Admin";
  }
  const o = ov(actor, "can_edit_members");
  if (o !== null) return o;
  if (isAdminTier(actor)) return true;
  if (actor.role === "Executive") return isManagerTier(target.role) || target.role === "Member";
  return false;
}

export function canDeleteMember(actor: UserCtx, target: UserCtx): boolean {
  if (PROTECTED_EMAILS.includes(lc(target.email))) return false;
  const o = ov(actor, "can_delete_members");
  if (o === false) return false;
  return canEditMember(actor, target);
}

// ── Departments ───────────────────────────────────────────────────
const DEPT_PERM_KEY: Record<string, string> = {
  "Unze Trading Operations": "can_view_dept_ops",
  HR: "can_view_dept_hr",
  "Finance & Tax": "can_view_dept_tax",
  "Internal Audit": "can_view_dept_audit",
  Admin: "can_view_dept_admin",
  IT: "can_view_dept_it",
};


export function canViewDepartment(u: UserCtx, departmentName: string): boolean {
  const permKey = DEPT_PERM_KEY[departmentName];
  if (permKey) {
    const o = ov(u, permKey);
    if (o !== null) return o;
  }
  if (isAdminTier(u)) return true;
  // The external tax consultant has no department, so the role rules below
  // can never let him in. Deliberately placed AFTER the override check so
  // the Access Matrix can still revoke it — previously this exemption lived
  // in the route guard and bypassed overrides entirely.
  if (departmentName === "Finance & Tax" && isTaxConsultant(u)) return true;
  if (u.role === "Executive") return false;
  if (isManagerTier(u.role)) {
    if (u.department === departmentName) return true;
    return false;
  }
  // Members can view their own department page.
  // The data inside (RPCs, RLS) is already scoped to what they can see,
  // so the page-level gate just needs to let them in.
  if (u.role === "Member" && u.department === departmentName) return true;
  return false;
}

// ── PA dashboard ─────────────────────────────────────────────────
export function canViewPADashboard(u: UserCtx) {
  const o = ov(u, "can_view_pa_dashboard");
  if (o !== null) return o;
  return isPA(u) || isAdminTier(u);
}

// ── Production ────────────────────────────────────────────────────
export function canAccessDailyEntry(u: UserCtx) {
  const o = ov(u, "can_access_daily_entry");
  if (o !== null) return o;
  return isAdminTier(u) || u.department === "Unze Trading Operations";
}

// ── Investments ──────────────────────────────────────────────────
export function canViewInvestments(u: UserCtx) {
  const o = ov(u, "can_view_investments");
  if (o !== null) return o;
  return isCEO(u) || isMainAdmin(u) || isPA(u);
}

export function canEditInvestments(u: UserCtx) {
  const o = ov(u, "can_edit_investments");
  if (o !== null) return o;
  return isCEO(u) || isMainAdmin(u);
}

// Narrower than canEditInvestments — view + trigger a live price pull
// only, NOT add/edit/delete holdings or manual price overrides. Khuram
// granted this to PA verbally on 12 Jul 2026, then during the full-app
// audit on 15 Jul 2026 decided to pull refresh back to admin-tier-only
// while PA keeps view access (see canViewInvestments). Still toggleable
// per-member via the Access Matrix (Finance > Inv Refresh) without a
// code change, in case it's needed again for a specific person.
export function canRefreshInvestmentPrices(u: UserCtx) {
  const o = ov(u, "can_refresh_investment_prices");
  if (o !== null) return o;
  return isCEO(u) || isMainAdmin(u);
}

// ── Operations targets editing ───────────────────────────────────
export function canEditOperationsTargets(u: UserCtx) {
  const o = ov(u, "can_edit_operations_targets");
  if (o !== null) return o;
  return isPrivileged(u) || lc(u.email) === OPS_HOD_EMAIL;
}

// ── Tax Accounts Schedule ────────────────────────────────────────
export function canViewTaxAccounts(u: UserCtx): boolean {
  if (isPA(u)) return false;
  const o = ov(u, "can_view_dept_tax_accounts");
  if (o !== null) return o;
  // Default: Admin/CEO and Finance & Tax department only.
  // Everyone else needs an explicit grant via the Access Matrix.
  return isAdminTier(u) || u.department === "Finance & Tax";
}

export function canManageTaxSchedule(u: UserCtx): boolean {
  // Same override-before-PA ordering bug as canViewFinance, fixed the
  // same way on 15 Jul 2026 — isPA() checked first, unconditionally.
  if (isPA(u)) return false;
  const o = ov(u, "can_manage_tax_schedule");
  if (o !== null) return o;
  if (isAdminTier(u)) return true;
  return false;
}

// ── Folderit (document status dashboard) ──────────────────────────
// HR documents (Policies & SOPs, etc.) are locked down by default — only
// Admin/CEO can see them until explicitly granted via the Members access
// matrix ("Folderit" box → "HR" toggle).
export function canViewFolderitHr(u: UserCtx): boolean {
  const o = ov(u, "can_view_folderit_hr");
  if (o !== null) return o;
  return isAdminTier(u);
}

// Per-company Folderit cabinet access.
// Each entry maps a permission key → display short code.
// RST is a merged display of Baranh + Haute Dolci (two DB companies shown
// as one card) — a single RST grant unlocks both underlying cabinets.
const FOLDERIT_COMPANY_PERMS: [string, string][] = [
  ["folderit_can_view_utpl", "UTPL"],
  ["folderit_can_view_ifpl", "IFPL"],
  ["folderit_can_view_rst",  "RST"],
  ["folderit_can_view_smi",  "SMI"],
  ["folderit_can_view_uzl",  "UZL"],
  ["folderit_can_view_dir",  "DIR"],
];

// Returns the set of Folderit company short codes this user can access.
// Admins always get everything; others only get what's explicitly ticked.
export function folderitGrantedShortCodes(u: UserCtx): string[] {
  if (isAdminTier(u)) return FOLDERIT_COMPANY_PERMS.map(([, sc]) => sc);
  return FOLDERIT_COMPANY_PERMS
    .filter(([key]) => ov(u, key) === true)
    .map(([, sc]) => sc);
}

// True if the user has been explicitly granted at least one company cabinet.
// Used by the Folderit page to decide whether to show the company-cards view.
export function hasAnyFolderitCompanyGrant(u: UserCtx): boolean {
  if (isAdminTier(u)) return true;
  return FOLDERIT_COMPANY_PERMS.some(([key]) => ov(u, key) === true);
}

// Whether the user can access the Folder-it page AT ALL. Khuram
// (22/07/2026): "i have removed folder it with many users but they can
// still see folder it on the side bar and access it" — access is now
// driven ENTIRELY by the Access Matrix Folderit ticks. No ticks (and not
// Admin/CEO) → no sidebar card, no page, no data.
export function canAccessFolderit(u: UserCtx): boolean {
  if (isAdminTier(u)) return true;
  return canViewFolderitHr(u) || hasAnyFolderitCompanyGrant(u);
}

// ── Task ownership ──────────────────────────────────────────────
// Kamran (CEO2_EMAIL) added 16 Jul 2026 — his tasks get the same
// protection Khuram's and the PA's already did; a pre-existing gap since
// isCEO() covered him for other checks but this list never had.
const PROTECTED_CREATOR_EMAILS = [ADMIN_EMAIL, CEO_EMAIL, CEO2_EMAIL, PA_EMAIL];

// Khuram: "no task can be completed until it's submitted to their HOD, and
// only the HOD can mark the task completed... rest of the members submit
// their tasks, only their HOD completes the tasks." Then, after finding
// he couldn't close a task assigned to someone outside his own direct
// reports: "i thought i can close any tasks, complete any task. You must
// allow me, sundus and Kamran to do this" — Khuram, Kamran, and the
// Executive (Sundas) are a blanket override on top of the HOD rule, not
// limited to tasks that happen to have routed to them specifically.
// Everyone else can only close what's actually theirs: submitting a task
// (see routeSubmittedTask in TaskStatus.tsx) reassigns it to the
// assignee's manager, so "the current owner while it's Submitted" is the
// right HOD for the general case.
export function canCompleteSubmittedTask(u: UserCtx, assignedToEmail: string | null | undefined): boolean {
  if (!assignedToEmail) return false;
  if (lc(u.email) === lc(assignedToEmail)) return true;
  return isPrivileged(u);
}

export function isTaskProtected(assignedByEmail: string | null | undefined): boolean {
  if (!assignedByEmail) return false;
  return PROTECTED_CREATOR_EMAILS.includes(assignedByEmail.toLowerCase());
}

export function canEditTask(u: UserCtx, assignedByEmail: string | null | undefined): boolean {
  if (isAdminTier(u) || isPA(u)) return true;
  return !isTaskProtected(assignedByEmail);
}

export function canDeleteTask(u: UserCtx, assignedByEmail: string | null | undefined): boolean {
  if (isAdminTier(u) || isPA(u)) return true;
  // Mirror DB RLS: only the task creator (assigned_by_email) can delete their own tasks.
  // Previously gate was isTaskProtected() which only blocked deletion of Khuram/Kamran/PA tasks —
  // any other member could (visually) delete anyone else's tasks. This aligns UI with RLS.
  if (!u.email || !assignedByEmail) return false;
  return u.email.toLowerCase() === assignedByEmail.toLowerCase();
}

// Khuram: "once the task is completed then it should be greyed out. I
// dont think the task should be allowed to be edited afterwards... unless
// the administration who has the rights to bring it back." Deliberately
// narrower than isPrivileged — the Executive is not "administration" in
// Khuram's wording here, so only Admin-tier (Khuram, Kamran, or role
// Admin) can reopen or edit a Completed task. Used by TaskStatus.tsx and
// TaskDetailPanel.tsx to lock every field on a completed task for anyone
// else, and by the DB trigger (migration 117) as the same rule enforced
// server-side.
export function canReopenCompletedTask(u: UserCtx): boolean {
  return isAdminTier(u);
}

// ── Admin Operations (registrations, compliance, documents, ops) ─
// CEO / Admin role, or any Manager in the Admin department.
export function canAccessAdminOps(u: UserCtx): boolean {
  const o = ov(u, "can_access_admin_ops");
  if (o !== null) return o;
  return isAdminTier(u) || (isManagerTier(u.role) && u.department === "Admin");
}

// ── Visitor Entry (reception check-in form — /visitor-entry) ──────
// Off by default. Granted to admin tier automatically, or to any member
// who has the admin_ops.visitor_entry widget turned on (e.g. reception staff).
export function canAccessVisitorEntry(u: UserCtx): boolean {
  return isAdminTier(u) || widgetVisible(u, "admin_ops.visitor_entry", false);
}

// ── Domestic Staff tab ────────────────────────────────────────────
// Khuram, plus whoever has the toggle. Not given by role (so not Kamran by default).
// Mirrors ds_access() in supabase/326 — the database is what enforces it; keep the two in sync.
export function canSeeDomesticStaff(u: UserCtx): boolean {
  const e = lc(u.email);
  return e === CEO_EMAIL || e === ADMIN_EMAIL || (e === "test.ceo@unze.co.uk" && u.role === "Admin")
    || widgetVisible(u, "admin_ops.domestic_staff", false) || widgetVisible(u, "admin_ops.domestic_staff_manage", false);
}

/** Admin Operations page: full admin_ops users, visitor-entry-only reception staff, or Domestic Staff only. */
export function canAccessAdminPage(u: UserCtx): boolean {
  return canAccessAdminOps(u) || canAccessVisitorEntry(u) || canSeeDomesticStaff(u);
}

// ── Admin Entry (fuel, solar, utility, maintenance — mobile form) ─
// Off by default — granted explicitly per member via the Access Matrix.
export function canAccessAdminEntry(u: UserCtx): boolean {
  const o = ov(u, "can_access_admin_entry");
  if (o !== null) return o;
  // Admin tier always has entry access
  if (isAdminTier(u)) return true;
  return false;
}

// ── Generator Entry (fuel/maintenance tab on /daily-entry) ──────────
// Off by default — granted to Admin dept members via admin_ops.generators_entry widget.
// Admin tier always has access.
export function canAccessGeneratorEntry(u: UserCtx): boolean {
  return isAdminTier(u) || widgetVisible(u, "admin_ops.generators_entry", false);
}

// ── Generator management (edit/delete fuel & maintenance entries) ────
// Admin tier always has access.
// Also granted to anyone with the admin_ops.generators widget — same
// toggle that shows the Generators tab. Matches is_generator_admin() RPC.
export function canManageGenerators(u: UserCtx): boolean {
  return isAdminTier(u) || widgetVisible(u, "admin_ops.generators", false);
}

// ── Daily-entry-only restricted mode ────────────────────────────────
// True ONLY when can_access_admin_entry is the user's sole capability.
// We check every meaningful permission so that Sunaina (who also has
// admin_ops, dept_admin, can_create_tasks etc.) is never caught here —
// she has broader access and keeps full navigation as normal.
export function isDailyEntryOnly(u: UserCtx): boolean {
  return (
    canAccessAdminEntry(u) &&
    !canViewExecutiveDashboard(u) &&
    !canViewOperations(u) &&
    !canViewPADashboard(u) &&
    !canAccessAdminOps(u) &&
    !canCreateAssignments(u) &&
    !canViewDepartment(u, "Admin") &&
    !canViewDepartment(u, "HR") &&
    !canViewDepartment(u, "Finance & Tax") &&
    !canViewDepartment(u, "Internal Audit") &&
    !canViewDepartment(u, "IT") &&
    !canViewDepartment(u, "Unze Trading Operations") &&
    !canViewFinance(u) &&
    !canViewReceivables(u)
  );
}

// ── Banking page (EOBI/Social Security payment entry) ───────────────
// CEO / Admin tier by default; also granted explicitly via Access Matrix.
export function canAccessBanking(u: UserCtx): boolean {
  const o = ov(u, "can_access_banking");
  if (o !== null) return o;
  return isAdminTier(u);
}

// ── Widget-level visibility ───────────────────────────────────────
// One level below page-level access: canViewExecutiveDashboard() etc.
// decide whether someone can reach a page at all; this decides which
// individual sections/widgets they see once there. defaultVisible is
// what applies when no override row exists for this member+widget —
// normally isAdminTier(u), but callers can pass a narrower default for
// widgets that shouldn't be on for everyone with page access (e.g.
// something Finance-scoped within a page open to more than Finance).
export function widgetVisible(u: UserCtx, key: string, defaultVisible: boolean): boolean {
  const v = u.widgetOverrides?.[key];
  if (v === true || v === false) return v;
  return defaultVisible;
}

// ── CCTV (/cctv and /cctv/check) ──────────────────────────────────
// Mirrors cctv_access() in supabase/311 — the database is what enforces it; keep the two in sync.
// Every section: CEO/Admin, CCTV managers, Head of Admin. Shift check: the whole CCTV team. Faults: IT.
// Members → Widget Visibility → CCTV can show or hide each section for one person; that always wins.
export const CCTV_SECTIONS = ["dashboard", "checks", "faults", "incidents", "handover", "reports", "setup"] as const;
export type CctvSection = (typeof CCTV_SECTIONS)[number];
function cctvFull(u: UserCtx): boolean {
  return widgetVisible(u, "cctv.view", isAdminTier(u) || isSecondaryCEO(u)
    || (isManagerTier(u.role) && (u.department === "CCTV and Surveillance" || (u.email ?? "").toLowerCase() === "akhlaq@unze.co.uk")));
}
export function canSeeCctv(u: UserCtx, section: CctvSection): boolean {
  return widgetVisible(u, `cctv.${section}`, cctvFull(u) || (section === "faults" && canFixCctv(u)));
}
/** Can open /cctv at all: at least one section. */
export function canViewCctv(u: UserCtx): boolean {
  return CCTV_SECTIONS.some((s) => canSeeCctv(u, s));
}
export function canEnterCctv(u: UserCtx): boolean {
  return widgetVisible(u, "cctv.entry", cctvFull(u) || u.department === "CCTV and Surveillance");
}
export function canFixCctv(u: UserCtx): boolean {
  return widgetVisible(u, "cctv.it", cctvFull(u) || u.department === "IT");
}

// ── HOD team performance ──────────────────────────────────────────
// True only when the member_permissions.can_view_team_performance column
// is explicitly set to true (done for all is_hod=true members by migration 243).
// The permission is purely override-driven — no role default — so that it can
// be granted to co-HODs (Auzaif, Rapheo) who don't hold the Manager role.
export function canViewTeamPerformance(u: UserCtx): boolean {
  const o = ov(u, "can_view_team_performance");
  return o === true;
}

