import { NextRequest } from "next/server";
import { createServiceClient } from "../../../lib/supabase-server";
import { sendCctvAlerts } from "../../../lib/cctv-server";

// Every 15 minutes. cctv_run_rules() decides what is due (6/12/24/48h escalation,
// missed shift checks, 9am summary) and queues it once; this only sends the queue.
export const maxDuration = 60;

export async function GET(request: NextRequest) {
  if (!process.env.CRON_SECRET || request.headers.get("authorization") !== `Bearer ${process.env.CRON_SECRET}`) {
    return Response.json({ error: "Unauthorised" }, { status: 401 });
  }
  const { data, error } = await createServiceClient().rpc("cctv_run_rules");
  if (error) console.error("[cctv] run_rules failed:", error.message);
  const emails = await sendCctvAlerts();
  return Response.json({ rules: data ?? null, error: error?.message ?? null, emails }, { status: error ? 500 : 200 });
}
