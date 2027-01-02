import { NextRequest, after } from "next/server";
import { requireAuth } from "../../lib/api-auth";
import { dsCall, dsRpc, emailRequest, verifiedUserId } from "../../lib/domestic-staff-server";

// The one-page staff login. The person always comes from the login itself, never from the request,
// so nobody can see or ask for anyone else.
export const maxDuration = 60;

export async function GET(request: NextRequest) {
  const auth = await requireAuth(request);
  if (auth instanceof Response) return auth;
  const me = { p_user: verifiedUserId(request) };
  const q = request.nextUrl.searchParams;
  if (q.get("view") === "check") return dsRpc("ds_me_check", { ...me, p_start: q.get("start"), p_last: q.get("last") });
  return dsRpc("ds_me", me);
}

export async function POST(request: NextRequest) {
  const auth = await requireAuth(request);
  if (auth instanceof Response) return auth;
  const b = (await request.json().catch(() => null)) as Record<string, unknown> | null;
  const me = { p_user: verifiedUserId(request) };
  if (b?.action === "cancel") return dsRpc("ds_me_cancel", { ...me, p_id: b.id });
  if (b?.action === "request") {
    const r = await dsCall("ds_me_request", { ...me, p_start: b.start, p_last: b.last });
    if (r.response) return r.response;
    const d = r.data as Parameters<typeof emailRequest>[0] & { saved: boolean };
    if (d.saved) after(() => emailRequest(d));
    return Response.json({ data: { saved: d.saved, check: d.check } }); // never tell staff who was emailed
  }
  return Response.json({ error: "Unknown action" }, { status: 400 });
}
