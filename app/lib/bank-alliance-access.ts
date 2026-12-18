// Server-side Bank Alliances permissions — the single source of truth for every
// /api/finance/bank-alliances route. Mirrors canViewBankAlliances /
// canManageBankAlliances in app/lib/permissions.ts exactly — keep the two in
// sync. Same two-step lookup as guarantee-access.ts (no PostgREST embed).
import { createServiceClient } from "./supabase-server";
import { PA_EMAIL } from "./permissions";
import { isAdmin } from "./admin-config";

export type BankAlliancePerms = {
  /** Can open the page and read every number on it. */
  canView: boolean;
  /** Can upload files, confirm shares, change shares, generate/send claims, record payments. */
  canManage: boolean;
  /** Admin / CEO tier — the only people who may change a share once a claim exists for the month. */
  isAdmin: boolean;
};

const NONE: BankAlliancePerms = { canView: false, canManage: false, isAdmin: false };

export async function resolveBankAlliancePerms(email: string): Promise<BankAlliancePerms> {
  const db = createServiceClient();
  const lcEmail = email.toLowerCase();

  const { data: m, error: mErr } = await db
    .from("members")
    .select("id, role, department")
    .eq("email", email)
    .maybeSingle();
  if (mErr) console.error("resolveBankAlliancePerms members lookup failed:", mErr.message);
  if (!m) return NONE;

  const role = m.role ?? null;
  const dept = m.department ?? null;

  // PA (Executive role) never sees financial pages — checked first, unconditionally.
  if (lcEmail === PA_EMAIL || role === "Executive") return NONE;

  const [{ data: perms, error: pErr }, { data: wRows, error: wErr }] = await Promise.all([
    db.from("member_permissions")
      .select("can_view_bank_alliances, can_manage_bank_alliances")
      .eq("member_id", m.id)
      .maybeSingle(),
    db.from("member_widget_overrides")
      .select("widget_key, visible")
      .eq("member_id", m.id)
      .in("widget_key", ["bank_alliances.view", "bank_alliances.manage"]),
  ]);
  if (pErr) console.error("resolveBankAlliancePerms perms lookup failed:", pErr.message);
  if (wErr) console.error("resolveBankAlliancePerms widget lookup failed:", wErr.message);
  const wv = (k: string): boolean | null => {
    const r = (wRows ?? []).find((x) => x.widget_key === k);
    return typeof r?.visible === "boolean" ? r.visible : null;
  };

  const isAdminTier = isAdmin(email) || role === "Admin" || role === "CEO";
  const isFinance = (role === "Manager" || role === "Director") && dept === "Finance & Tax";

  // Widget Show/Hide (Members → widgets) wins, then the older permission flag, then role default.
  const ovView = wv("bank_alliances.view")
    ?? (typeof perms?.can_view_bank_alliances === "boolean" ? perms.can_view_bank_alliances : null);
  const ovManage = wv("bank_alliances.manage")
    ?? (typeof perms?.can_manage_bank_alliances === "boolean" ? perms.can_manage_bank_alliances : null);

  const canView = ovView ?? (isAdminTier || isFinance);
  const canManage = canView && (ovManage ?? (isAdminTier || isFinance));
  return { canView, canManage, isAdmin: canManage && isAdminTier };
}
