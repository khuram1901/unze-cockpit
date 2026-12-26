// Server side of the CCTV page. Every rule, permission and total lives in the
// cctv_* Postgres functions (supabase/309b); this file only calls them and sends
// the emails the database has queued in cctv_alerts.
import { createServiceClient } from "./supabase-server";
import { sendNotificationEmail } from "./send-email";

const BASE_URL = "https://pulse.unze.co.uk";

type Alert = {
  id: number; kind: string; recipient_email: string; recipient_name: string | null;
  subject: string; heading: string; body: string; link_path: string;
};

/** Call a cctv_* function. "Not authorised" → 403, a rule the user broke → 400, anything else → 500 with no detail leaked. */
export async function cctvRpc(fn: string, args: Record<string, unknown>): Promise<Response> {
  const { data, error } = await createServiceClient().rpc(fn, args);
  if (!error) return Response.json({ data });
  if (error.code === "42501") return Response.json({ error: "You don't have access to this." }, { status: 403 });
  if (error.code === "22023") return Response.json({ error: error.message }, { status: 400 });
  console.error(`[cctv] ${fn} failed:`, error.code, error.message);
  const badInput = ["22P02", "22007", "22008", "23514", "23502", "22003"].includes(error.code ?? "");
  return Response.json({ error: badInput ? "Something on the form is missing or not valid. Please check it." : "Something went wrong. Please try again." }, { status: badInput ? 400 : 500 });
}

/** Send whatever is waiting. Safe to run twice at once: each email is claimed by one run only. */
export async function sendCctvAlerts(limit = 40): Promise<{ sent: number; failed: number }> {
  const db = createServiceClient();
  const { data, error } = await db.rpc("cctv_alerts_claim", { p_limit: limit });
  if (error) { console.error("[cctv] claim failed:", error.message); return { sent: 0, failed: 0 }; }
  let sent = 0, failed = 0;
  for (const a of (data ?? []) as Alert[]) {
    const r = await sendNotificationEmail({
      to: a.recipient_email, recipientName: a.recipient_name ?? undefined,
      subject: a.subject, heading: a.heading, body: a.body,
      linkUrl: BASE_URL + a.link_path, linkLabel: a.link_path === "/welcome" ? "Open Unze Pulse" : "Open the CCTV page",
      triggerType: a.kind,
    });
    if (r.success) sent++; else failed++;
    await db.rpc("cctv_alert_done", { p_id: a.id, p_ok: r.success, p_error: r.success ? null : (r.error ?? "unknown") });
    await new Promise((ok) => setTimeout(ok, 550)); // Resend allows 2 a second
  }
  return { sent, failed };
}
