// ──────────────────────────────────────────────────────────────────
// Page Registry — the SINGLE link between member_permissions and
// the home dashboard. Each entry maps a permission column to a card.
//
// To add a new page in the future:
//   1. Add a column to member_permissions (ALTER TABLE)
//   2. Add a permission check in permissions.ts
//   3. Add one entry here
// That's it — the card appears automatically for anyone with the perm.
// ──────────────────────────────────────────────────────────────────

export type PageCard = {
  permKey: string;
  title: string;
  subtitle: string;
  href: string;
  icon: string;
  group: string;
  subgroup?: string;   // optional — used for dividers within a group
  subgroupOrder?: number; // controls section order
  badgeKey?: string;
};

export const GROUP_ORDER = [
  "Overview",
  "Operations",
  "Departments",
  "Finance",
  "My Workspace",
  "Settings",
  "Preferences",
] as const;

export const GROUP_COLOURS: Record<string, string> = {
  Overview:      "#0F1720",
  Operations:    "#3B4CCA",
  Departments:   "#B4791F",
  Finance:       "#0F7B5F",
  "My Workspace":"#64748B",
  Settings:      "#64748B",
  Preferences:   "#64748B",
};

export const PAGE_REGISTRY: PageCard[] = [
  // ── Overview (always-visible items added via alwaysItems in SidebarLayout) ──
  { permKey: "can_view_pa_dashboard", title: "PA Dashboard", subtitle: "Tasks, notes, quick actions, delegations", href: "/pa", icon: "⚡", group: "Overview", badgeKey: "pa" },

  // ── Finance ──
  { permKey: "can_view_guarantees",          title: "Bank Facilities",        subtitle: "Guarantees, pay orders & bank facility utilisation", href: "/finance/guarantees",       icon: "🔐", group: "Finance", subgroup: "Banking & Investments", subgroupOrder: 1 },
  { permKey: "can_view_investments",         title: "Investments",            subtitle: "PSX stock portfolio tracker",                        href: "/investments",              icon: "📈", group: "Finance", subgroup: "Banking & Investments", subgroupOrder: 1 },
  { permKey: "can_edit_finance",             title: "Opening Balances",       subtitle: "Set starting balances for companies",                href: "/opening-balances",         icon: "🏧", group: "Finance", subgroup: "Banking & Investments", subgroupOrder: 1 },
  { permKey: "can_view_baranh_finance",      title: "Baranh CashFlow",        subtitle: "Cash position, PDC outlook, forecasts",              href: "/finance/baranh",           icon: "🍽️", group: "Finance", subgroup: "Hospitality",           subgroupOrder: 2 },
  { permKey: "can_view_haute_dolci_finance", title: "HD CashFlow",            subtitle: "Cash position, PDC outlook, forecasts",              href: "/finance/haute-dolci",      icon: "🍰", group: "Finance", subgroup: "Hospitality",           subgroupOrder: 2 },
  { permKey: "can_view_kk_jhang_finance",    title: "K&K CashFlow",           subtitle: "Cash position, PDC outlook, forecasts",              href: "/finance/kk-jhang",         icon: "🏪", group: "Finance", subgroup: "Hospitality",           subgroupOrder: 2 },
  { permKey: "can_view_bank_alliances",      title: "Bank Alliances",         subtitle: "Card-discount claims, bank shares & reimbursement tracking", href: "/finance/bank-alliances", icon: "🤝", group: "Finance", subgroup: "Hospitality",           subgroupOrder: 2 },
  { permKey: "can_view_restaurants_pnl",     title: "Hospitality P&L",        subtitle: "Baranh & Haute Dolci — branches, food cost, trends", href: "/finance/restaurants",      icon: "🍽️", group: "Finance", subgroup: "Hospitality",           subgroupOrder: 2 },
  { permKey: "can_view_finance_ifpl",        title: "Unze-PK CashFlow",       subtitle: "Cash position, forecasts, budgets",                  href: "/finance/imperial",         icon: "👞", group: "Finance", subgroup: "Unze London PK",        subgroupOrder: 3, badgeKey: "ifplFinance" },
  { permKey: "can_view_ifpl_pnl",            title: "Unze-PK P&L",            subtitle: "Unze London retail — plan vs actual, branch league", href: "/finance/imperial-pnl",     icon: "👟", group: "Finance", subgroup: "Unze London PK",        subgroupOrder: 3 },
  { permKey: "can_view_finance_uzl",         title: "Unze-UK CashFlow",        subtitle: "Cash position and Xero Cashflow",                    href: "/finance/unze-london",      icon: "🇬🇧", group: "Finance", subgroup: "Unze London UK",        subgroupOrder: 4 },
  { permKey: "can_view_uzl_pnl",            title: "Unze-UK P&L",             subtitle: "Xero profit & loss — brands, margins, CEO view",     href: "/finance/unze-london-pnl",  icon: "📊", group: "Finance", subgroup: "Unze London UK",        subgroupOrder: 4 },
  { permKey: "can_view_finance_utpl",        title: "Unze Trading CashFlow",  subtitle: "Cash position, forecasts, budgets",                  href: "/finance/unze-trading",     icon: "🏦", group: "Finance", subgroup: "Unze Trading",          subgroupOrder: 5, badgeKey: "utplFinance" },
  { permKey: "can_view_unze_pnl",            title: "Unze Trading P&L",       subtitle: "Unze Trading — plants, margins, CEO view",           href: "/finance/profit-and-loss",  icon: "📉", group: "Finance", subgroup: "Unze Trading",          subgroupOrder: 5 },
  { permKey: "can_view_receivables",         title: "Unze Trading Receivables",subtitle: "Track bills through collection stages",              href: "/receivables",              icon: "💳", group: "Finance", subgroup: "Unze Trading",          subgroupOrder: 5, badgeKey: "receivables" },
  { permKey: "can_access_banking", title: "Cash Banking", subtitle: "EOBI, Social Security and payment tracking", href: "/banking", icon: "🏦", group: "Finance", subgroup: "Banking & Investments", subgroupOrder: 1 },

  // ── Departments ──
  { permKey: "can_view_dept_tax_accounts", title: "Accounts & Returns", subtitle: "Quarterly accounts schedule and return filings", href: "/accounts-tax",        icon: "📂", group: "Departments", subgroup: "Accounts & Taxation",  subgroupOrder: 1 },
  { permKey: "can_view_dept_tax",          title: "Tax Notices",        subtitle: "Tax notices and compliance",                         href: "/department/taxation", icon: "🧾", group: "Departments", subgroup: "Accounts & Taxation",  subgroupOrder: 1 },
  { permKey: "can_view_dept_admin",        title: "Admin",              subtitle: "Administration dashboard",                           href: "/department/admin",    icon: "🏛️", group: "Departments", subgroup: "Administration",  subgroupOrder: 2 },
  { permKey: "can_access_admin_page",      title: "Admin Operations",   subtitle: "Registrations, compliance, payments, fleet, solar",  href: "/admin",               icon: "⚙️", group: "Departments", subgroup: "Administration",  subgroupOrder: 2 },
  { permKey: "cctv.view",                  title: "CCTV",               subtitle: "Cameras, faults, incidents and reports",             href: "/cctv",                icon: "📹", group: "Departments", subgroup: "Administration",  subgroupOrder: 2 },
  { permKey: "cctv.entry",                 title: "CCTV shift check",   subtitle: "Check the cameras and report problems",              href: "/cctv/check",          icon: "✅", group: "Departments", subgroup: "Administration",  subgroupOrder: 2 },
  { permKey: "can_view_dept_hr",           title: "HR",                 subtitle: "Human resources dashboard",                          href: "/department/hr",       icon: "🧑‍💼", group: "Departments", subgroup: "Human Resources", subgroupOrder: 3 },
  { permKey: "can_view_group_hr",          title: "Group HR",           subtitle: "People, payroll and movement across all companies",  href: "/group-hr",            icon: "👥", group: "Departments", subgroup: "Human Resources", subgroupOrder: 3 },
  { permKey: "can_view_dept_audit",        title: "Audit",              subtitle: "Internal audit tracking",                            href: "/department/audit",    icon: "🔎", group: "Departments", subgroup: "Audit",           subgroupOrder: 4, badgeKey: "audit" },
  { permKey: "can_view_dept_it",           title: "IT",                 subtitle: "IT department dashboard",                            href: "/department/it",       icon: "🖥️", group: "Departments", subgroup: "IT",              subgroupOrder: 5 },

  // ── Operations (alphabetical) ──
  // Admin Entry (/daily-entry) and Daily Entry (/production) are intentionally
  // hidden from the sidebar — staff access them via a direct bookmarked link on
  // mobile. Both pages still enforce useRequireCapability (login required).
  // Visitor Entry (/visitor-entry) is similarly hidden — reception staff access
  // it via a bookmarked link; the page enforces useRequireCapability.
  // { permKey: "can_access_admin_entry", title: "Admin Entry", subtitle: "Log fuel, solar, utilities, vehicle maintenance", href: "/daily-entry", icon: "📝", group: "Operations" },
  // { permKey: "can_access_daily_entry", title: "Daily Entry", subtitle: "Log daily production and dispatch", href: "/production", icon: "📊", group: "Operations" },
  { permKey: "admin_ops.visitor_entry", title: "Visitor Entry", subtitle: "Log visitor check-ins", href: "/visitor-entry", icon: "🪪", group: "Operations" },
  { permKey: "can_manage_stock", title: "Manage POs", subtitle: "Create POs, contractors, authority letters", href: "/stock/manage", icon: "📋", group: "Operations" },
  { permKey: "can_view_operations_dashboard", title: "Operations Dashboard", subtitle: "Production, dispatch, stock, machines", href: "/dashboard", icon: "🏗️", group: "Operations", badgeKey: "operations" },
  { permKey: "can_view_stock", title: "Stock", subtitle: "Customer POs, authority letters, dispatch balances", href: "/stock", icon: "🏭", group: "Operations" },

  // ── My Workspace (alphabetical) ──
  // Calendar hidden from the sidebar for everyone (2026-07) — feature isn't
  // finished yet. Route still exists at /calendar, just not linked here.
  // Recurring Tasks removed from the sidebar (2026-07) — merged into the
  // Tasks page as a tab. The standalone /recurring-tasks page itself was
  // deleted (15/07/2026 audit fix) since it had drifted behind the merged
  // panel (no company field, no per-template edit).
  { permKey: "_tasks",               title: "Tasks",          subtitle: "View and manage tasks",                                   href: "/tasks",                      icon: "🎯", group: "My Workspace", subgroup: "Tasks",     subgroupOrder: 1, badgeKey: "tasks" },
  { permKey: "can_review_tasks",     title: "Escalations",    subtitle: "Overdue tasks escalated to you by priority level",        href: "/escalations",                icon: "🚨", group: "My Workspace", subgroup: "Tasks",     subgroupOrder: 1 },
  { permKey: "can_see_all_tasks",    title: "Task Dashboard", subtitle: "Performance KPIs, SLA breaches, department breakdown",    href: "/task-dashboard",             icon: "📊", group: "My Workspace", subgroup: "Tasks",     subgroupOrder: 1 },
  { permKey: "can_see_all_minutes",  title: "Meetings",       subtitle: "Minutes, approvals, action items",                        href: "/meetings",                   icon: "💬", group: "My Workspace", subgroup: "Meetings",  subgroupOrder: 2, badgeKey: "meetings" },
  { permKey: "_my_minutes",          title: "My Minutes",     subtitle: "Meeting minutes you attended",                            href: "/my-minutes",                 icon: "🗒️", group: "My Workspace", subgroup: "Meetings",  subgroupOrder: 2, badgeKey: "minutes" },
  { permKey: "can_view_team_performance",  title: "My Team",        subtitle: "Your team's task performance",                      href: "/my-team",                    icon: "👥", group: "My Workspace", subgroup: "People",    subgroupOrder: 3 },
  { permKey: "can_view_hr_performance",    title: "HR Performance", subtitle: "Team and full company performance overview",         href: "/department/hr?tab=performance", icon: "📊", group: "My Workspace", subgroup: "People", subgroupOrder: 3 },
  { permKey: "_folderit",            title: "Folder-it",      subtitle: "Documents pending approval & filing",                     href: "/folderit",                   icon: "📁", group: "My Workspace", subgroup: "Documents", subgroupOrder: 4 },

  // ── Settings ──
  { permKey: "can_view_members", title: "Members", subtitle: "Team members, roles, access", href: "/members", icon: "👥", group: "Settings", badgeKey: "members" },
  { permKey: "can_view_audit_log", title: "Audit Log", subtitle: "System activity trail", href: "/audit-log", icon: "📋", group: "Settings" },
  { permKey: "_backups", title: "Data & Backups", subtitle: "Database snapshots and source document archive", href: "/backups", icon: "💾", group: "Settings" },
  { permKey: "_profile", title: "Profile", subtitle: "Your account and preferences", href: "/profile", icon: "👤", group: "Settings" },
  { permKey: "_session", title: "Session Timeout", subtitle: "Auto sign-out duration", href: "/settings/session", icon: "⏱️", group: "Settings" },
];
