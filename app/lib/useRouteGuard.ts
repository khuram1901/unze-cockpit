"use client";

import { useContext, useEffect, useRef, useState } from "react";
import { useRouter, usePathname } from "next/navigation";
import { supabase, loadMyPermissions, loadMyWidgetOverrides, ensureFreshSession } from "./supabase";

// Store users have email addresses of the form store{3-digit-code}@unze.co.uk.
// They are restricted to /daily-sales only. This regex is the single source of
// truth for detecting store users — used both here and in app/page.tsx.
export const STORE_USER_RE = /^store\d{3}@unze\.co\.uk$/;
import {
  canViewFinance, canViewReceivables, canViewExecutiveDashboard, canViewDepartment,
  canViewOperations, canSeeAllMinutes, canSeeAllTasks, canManageRecurringTasks,
  canManageMembers, canViewAuditLog, canImportExport,
  canAccessDailyEntry, canAccessAdminOps, canAccessAdminEntry, canAccessVisitorEntry, canAccessBanking, canAccessAdminPage,
  canViewPADashboard, canViewInvestments,
  canViewStock, canViewGuarantees, canViewBankAlliances, canViewIfplPnl,
  canViewUnzePnl, canViewRestaurantsPnl, canViewGroupHR, canAccessFolderit,
  canViewTaxAccounts, canViewTeamPerformance, canViewCctv, canEnterCctv, canFixCctv,
  isPrivileged, isAdminTier, isMainAdmin,
  type UserCtx, type PermOverrides, type WidgetOverrides,
} from "./permissions";
import { UserCtxContext } from "./AuthWrapper";

type Capability = "finance" | "receivables" | "executive" | "operations"
  | "minutes" | "meetings_admin" | "recurring_tasks" | "members"
  | "audit_log" | "import_export" | "daily_entry"
  | "pa_dashboard" | "investments" | "system_backups" | "stock" | "guarantees" | "bank_alliances"
  | "ifpl_pnl" | "unze_pnl" | "restaurants_pnl" | "admin_ops" | "admin_entry" | "visitor_entry" | "admin_page" | "folderit" | "banking" | "group_hr"
  | "dept_tax_accounts"
  | "team_performance" | "cctv" | "cctv_check";

const CHECKS: Record<Capability, (u: UserCtx) => boolean> = {
  finance: canViewFinance,
  guarantees: canViewGuarantees,
  bank_alliances: canViewBankAlliances,
  receivables: canViewReceivables,
  executive: canViewExecutiveDashboard,
  operations: canViewOperations,
  minutes: (u) => isPrivileged(u) || canSeeAllMinutes(u),
  meetings_admin: isPrivileged,
  recurring_tasks: canManageRecurringTasks,
  members: canManageMembers,
  audit_log: canViewAuditLog,
  import_export: canImportExport,
  daily_entry: canAccessDailyEntry,
  pa_dashboard: canViewPADashboard,
  investments: canViewInvestments,
  system_backups: isMainAdmin,
  admin_ops: canAccessAdminOps,
  admin_page: canAccessAdminPage,
  admin_entry: canAccessAdminEntry,
  visitor_entry: canAccessVisitorEntry,
  stock: canViewStock,
  ifpl_pnl: canViewIfplPnl,
  unze_pnl: canViewUnzePnl,
  restaurants_pnl: canViewRestaurantsPnl,
  group_hr: canViewGroupHR,
  folderit: canAccessFolderit,
  banking: canAccessBanking,
  dept_tax_accounts: canViewTaxAccounts,
  team_performance: canViewTeamPerformance,
  cctv: (u) => canViewCctv(u) || canFixCctv(u),
  cctv_check: canEnterCctv,
};

// ── In-memory cache ────────────────────────────────────────────────────────
// UserCtx (role + permissions) is fetched once and reused for the whole
// browser session. Navigating between pages costs zero extra round trips.
// Cache is keyed by email and expires after 5 minutes so a permission change
// made by an admin takes effect within one natural refresh cycle.
let _ctxCache: { email: string; ctx: UserCtx; ts: number } | null = null;
const CTX_TTL_MS = 5 * 60 * 1000; // 5 minutes

export function invalidateUserCtxCache() { _ctxCache = null; }

async function loadUserCtx(email: string): Promise<UserCtx> {
  if (_ctxCache && _ctxCache.email === email && Date.now() - _ctxCache.ts < CTX_TTL_MS) {
    return _ctxCache.ctx;
  }
  // Parallelise the three independent DB calls
  const [{ data: m }, permData, widgetData] = await Promise.all([
    supabase.from("members").select("id, role, department, company").eq("email", email).maybeSingle(),
    loadMyPermissions(),
    loadMyWidgetOverrides(),
  ]);
  const ctx: UserCtx = {
    email,
    role: m?.role ?? null,
    department: m?.department ?? null,
    company: m?.company ?? null,
    overrides: (permData as PermOverrides | null) ?? null,
    widgetOverrides: (widgetData as WidgetOverrides | null) ?? null,
  };
  // Only cache if overrides loaded successfully. A null-overrides ctx means
  // a transient API failure; caching it would block override-dependent
  // features (e.g. banking, admin_ops) for the full 5-minute TTL. With no
  // cache entry, the next navigation retries the permissions load.
  // loadMyPermissions() already skips its own cache on null results, so
  // retrying is cheap and safe.
  if (ctx.overrides !== null) {
    _ctxCache = { email, ctx, ts: Date.now() };
  }
  return ctx;
}

// ── Shared guard ───────────────────────────────────────────────────────────
// Every page guard does the same four things: read the session, redirect to
// /login if there isn't one, load the user context, then redirect to /welcome
// if the context fails the page's test. Only that last test differs, so it is
// the only thing the public hooks below pass in.
//
// Store users (email matches STORE_USER_RE) are additionally bounced to
// /daily-sales if they navigate to any other route — this is the
// client-side equivalent of a middleware redirect, since the project uses
// localStorage-based auth and @supabase/ssr is not installed.
//
// `allow` is read through a ref rather than listed as an effect dependency:
// callers pass an inline arrow that is a new function on every render, which
// would re-run the guard (and re-redirect) on every render if it were a dep.
// `guardKey` is the real dependency — it changes exactly when the test does.
function useAuthGuard(
  allow: (ctx: UserCtx) => boolean,
  guardKey: string,
): { checking: boolean; ctx: UserCtx | null } {
  const router = useRouter();
  const pathname = usePathname();
  // Fast path: AuthWrapper has already loaded the session; read it from context
  // so this hook costs zero extra network round-trips on every page navigation.
  const ctxValue = useContext(UserCtxContext);

  const [checking, setChecking] = useState(true);
  const [ctx, setCtx] = useState<UserCtx | null>(null);

  const allowRef = useRef(allow);
  useEffect(() => { allowRef.current = allow; });

  // Fast path — fires when context is available (inside AuthWrapper)
  useEffect(() => {
    if (ctxValue === null) return; // not inside AuthWrapper — slow path handles it
    if (!ctxValue.userCtx) { router.replace("/login"); return; }
    // Store users must stay on /daily-sales
    if (ctxValue.userEmail && STORE_USER_RE.test(ctxValue.userEmail) &&
        !pathname.startsWith("/daily-sales")) {
      router.replace("/daily-sales");
      return;
    }
    if (!allowRef.current(ctxValue.userCtx)) { router.replace("/welcome"); return; }
    setCtx(ctxValue.userCtx);
    setChecking(false);
  }, [ctxValue, router, pathname]);

  // Slow path — independent load when rendered outside AuthWrapper
  useEffect(() => {
    if (ctxValue !== null) return; // fast path handles it
    let active = true;
    async function check() {
      // getSession() reads from localStorage — no network call.
      // getUser() hits the Supabase Auth server on every navigation — slow.
      const { data: { session } } = await supabase.auth.getSession();
      if (!active) return;
      if (!session?.user?.email) { router.replace("/login"); return; }
      // Store users must stay on /daily-sales
      if (STORE_USER_RE.test(session.user.email) && !pathname.startsWith("/daily-sales")) {
        router.replace("/daily-sales");
        return;
      }
      let loaded = await loadUserCtx(session.user.email);
      if (!active) return;
      // If overrides didn't load on the first try (Vercel cold start, brief
      // network hiccup), retry once after 1.5 s — mirrors the retry that
      // AuthWrapper performs for fast-path pages.  Without this, any transient
      // failure in /api/me/permissions permanently denies access for the
      // entire 5-minute TTL window on pages that use the slow path (e.g.
      // the Banking page, which renders useRequireCapability before its own
      // <AuthWrapper> is mounted).
      if (loaded.overrides === null) {
        await new Promise(r => setTimeout(r, 1500));
        if (!active) return;
        // ensureFreshSession forces a token refresh if the access token has
        // expired — a common cause of the initial failure.
        await ensureFreshSession();
        if (!active) return;
        loaded = await loadUserCtx(session.user.email);
        if (!active) return;
      }
      if (!allowRef.current(loaded)) {
        router.replace("/welcome");
        return;
      }
      setCtx(loaded);
      setChecking(false);
    }
    check().catch(() => {
      // If the auth check itself throws (network failure, unexpected error),
      // send to login rather than leaving the page stuck on a blank screen.
      if (active) router.replace("/login");
    });
    return () => { active = false; };
  }, [guardKey, router, ctxValue, pathname]);

  return { checking, ctx };
}

export function useRequireCapability(cap: Capability): { checking: boolean; ctx: UserCtx | null } {
  return useAuthGuard((u) => CHECKS[cap](u), `cap:${cap}`);
}

export function useBlockPA(): { checking: boolean } {
  return useRequireCapability("finance");
}

export function useRequireDepartment(departmentName: string): { checking: boolean } {
  // The Tax consultant exemption that used to sit here now lives in
  // canViewDepartment() — see TAX_CONSULTANT_EMAIL in permissions.ts.
  const { checking } = useAuthGuard(
    (u) => canViewDepartment(u, departmentName),
    `dept:${departmentName}`,
  );
  return { checking };
}

export { loadUserCtx };
