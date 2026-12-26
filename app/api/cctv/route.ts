import { NextRequest, after } from "next/server";
import { requireAuth } from "../../lib/api-auth";
import { cctvRpc, sendCctvAlerts } from "../../lib/cctv-server";

// CCTV page API. Thin on purpose: check who is calling, pass it to Postgres, return the answer.
// Each cctv_* function checks the caller's own access, so a hidden button is never the only protection.
export const maxDuration = 60;

export async function GET(request: NextRequest) {
  const auth = await requireAuth(request);
  if (auth instanceof Response) return auth;
  const q = request.nextUrl.searchParams;
  const me = { p_email: auth.email };
  const site = q.get("site") || null;
  const range = { p_from: q.get("from"), p_to: q.get("to"), p_site: site };
  switch (q.get("view")) {
    case "home":      return cctvRpc("cctv_check_home", me);
    case "form":      return cctvRpc("cctv_check_form", { ...me, p_site: site });
    case "faults":    return cctvRpc("cctv_faults_list", { ...me, p_status: q.get("status") ?? "active", p_site: site });
    case "incidents": return cctvRpc("cctv_incidents_list", { ...me, p_status: q.get("status") ?? "active", p_site: site });
    case "handover":  return cctvRpc("cctv_handover_state", me);
    case "dashboard": return cctvRpc("cctv_dashboard", { ...me, ...range });
    case "checks":    return cctvRpc("cctv_checks_list", { ...me, ...range });
    case "quality":   return cctvRpc("cctv_check_quality", { ...me, p_from: range.p_from, p_to: range.p_to });
    case "setup":     return cctvRpc("cctv_setup", me);
    default:          return Response.json({ error: "Unknown view" }, { status: 400 });
  }
}

export async function POST(request: NextRequest) {
  const auth = await requireAuth(request);
  if (auth instanceof Response) return auth;
  const b = (await request.json().catch(() => null)) as { action?: string; id?: string; payload?: Record<string, unknown> } | null;
  if (!b?.action) return Response.json({ error: "Nothing to do" }, { status: 400 });
  const me = { p_email: auth.email };
  const p = b.payload ?? {};
  let res: Response;
  switch (b.action) {
    case "submit_check":    res = await cctvRpc("cctv_submit_check", { ...me, p }); break;
    case "spot":            res = await cctvRpc("cctv_spot_save", { ...me, p }); break;
    case "recording":       res = await cctvRpc("cctv_recording_save", { ...me, p }); break;
    case "fault":           res = await cctvRpc("cctv_fault_action", { ...me, p_id: b.id, p_action: p.do, p }); break;
    case "report_incident": res = await cctvRpc("cctv_report_incident", { ...me, p }); break;
    case "incident":        res = await cctvRpc("cctv_incident_action", { ...me, p_id: b.id, p }); break;
    case "handover":        res = await cctvRpc("cctv_handover_save", { ...me, p }); break;
    case "setup":           res = await cctvRpc("cctv_setup_save", { ...me, p }); break;
    default: return Response.json({ error: "Unknown action" }, { status: 400 });
  }
  // Send any email this created straight away, after the user has their answer.
  if (res.ok && ["submit_check", "spot", "fault", "report_incident"].includes(b.action)) after(async () => { await sendCctvAlerts(); });
  return res;
}
