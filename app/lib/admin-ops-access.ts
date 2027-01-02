// Server-side Admin Operations access — used by /api/admin/summary and
// /api/admin/operations (fuel, solar, utility totals; EOBI paid status).
//
// 02/01/2027: both routes only checked "is signed in", so any office login
// could read the Admin summary figures. This uses the SAME rule as the page
// (canAccessAdminOps in permissions.ts) so the API and the screen agree.
import { createServiceClient } from "./supabase-server";
import { canAccessAdminOps } from "./permissions";

export async function hasAdminOpsAccess(email: string): Promise<boolean> {
  const db = createServiceClient();
  const { data: m, error: mErr } = await db
    .from("members").select("id, role, department, company").eq("email", email).maybeSingle();
  if (mErr) { console.error("admin-ops-access members lookup failed:", mErr.message); return false; }
  if (!m) return false;
  const { data: p, error: pErr } = await db
    .from("member_permissions").select("can_access_admin_ops").eq("member_id", m.id).maybeSingle();
  if (pErr) console.error("admin-ops-access perms lookup failed:", pErr.message);
  return canAccessAdminOps({
    email,
    role: m.role,
    department: m.department,
    company: m.company,
    overrides: p ? { can_access_admin_ops: p.can_access_admin_ops } : null,
    widgetOverrides: null,
  });
}
