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
};

const NONE: BankAlliancePerms = { canView: false, canManage: false };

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

  const { data: perms, error: pErr } = await db
    .from("member_permissions")
    .select("can_view_bank_alliances, can_manage_bank_alliances")
    .eq("member_id", m.id)
    .maybeSingle();
  if (pErr) console.error("resolveBankAlliancePerms perms lookup failed:", pErr.message);

  const isAdminTier = isAdmin(email) || role === "Admin" || role === "CEO";
  const isFinance = (role === "Manager" || role === "Director") && dept === "Finance & Tax";

  const ovView = typeof perms?.can_view_bank_alliances === "boolean" ? perms.can_view_bank_alliances : null;
  const ovManage = typeof perms?.can_manage_bank_alliances === "boolean" ? perms.can_manage_bank_alliances : null;

  const canView = ovView ?? (isAdminTier || isFinance);
  const canManage = canView && (ovManage ?? (isAdminTier || isFinance));
  return { canView, canManage };
}
