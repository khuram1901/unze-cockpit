import { NextRequest, after } from "next/server";
import { requireAuth } from "../../lib/api-auth";
import { dsCall, dsRpc, emailRequest, loginAction } from "../../lib/domestic-staff-server";

// Domestic Staff tab. Thin on purpose: each ds_* function checks the caller's own access.
export const maxDuration = 60;

export async function GET(request: NextRequest) {
  const auth = await requireAuth(request);
  if (auth instanceof Response) return auth;
  const q = request.nextUrl.searchParams;
  const me = { p_email: auth.email };
  switch (q.get("view")) {
    case "home":    return dsRpc("ds_home", { ...me, p_month: q.get("month") || null });
    case "check":   return dsRpc("ds_preview", { ...me, p_staff: q.get("staff"), p_start: q.get("start"), p_last: q.get("last") });
    case "history": return dsRpc("ds_history", { ...me, p_staff: q.get("staff") });
    case "waiting": return dsRpc("ds_waiting_count", me);
    default:        return Response.json({ error: "Unknown view" }, { status: 400 });
  }
}

export async function POST(request: NextRequest) {
  const auth = await requireAuth(request);
  if (auth instanceof Response) return auth;
  const b = (await request.json().catch(() => null)) as Record<string, unknown> | null;
  const me = { p_email: auth.email };
  switch (b?.action) {
    case "book": {
      const r = await dsCall("ds_book", { ...me, p_staff: b.staff, p_start: b.start, p_last: b.last, p_note: b.note ?? null, p_reason: b.reason ?? null });
      if (r.response) return r.response;
      const saved = r.data as Parameters<typeof emailRequest>[0];
      after(() => emailRequest(saved));
      return Response.json({ data: r.data });
    }
    case "decide":  return dsRpc("ds_decide", { ...me, p_id: b.id, p_action: b.do, p_note: b.note ?? null });
    case "opening": return dsRpc("ds_opening_save", { ...me, p_staff: b.staff, p_balance: b.balance, p_date: b.date, p_reason: b.reason ?? null });
    case "login":   return loginAction(auth.email, String(b.staff ?? ""), String(b.do ?? ""), typeof b.email === "string" ? b.email : null);
    default:        return Response.json({ error: "Unknown action" }, { status: 400 });
  }
}
