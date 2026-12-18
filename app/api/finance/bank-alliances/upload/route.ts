// Upload of a raw bank "Discount Transactions" .xls.
//   mode=check  -> parse + report what is in the file and whether it clashes (nothing saved)
//   mode=import -> save it (ba_import_upload). replace=1 supersedes an identical-period upload.
// Parsing only here; the import and every calculation is in Postgres.
import { NextRequest } from "next/server";
import { requireAuth } from "../../../../lib/api-auth";
import { createServiceClient } from "../../../../lib/supabase-server";
import { resolveBankAlliancePerms } from "../../../../lib/bank-alliance-access";
import { parseBankDiscountFile } from "../../../../lib/bank-alliance-parse";

export const maxDuration = 60;
const MAX_BYTES = 4 * 1024 * 1024; // Vercel's request body limit is ~4.5 MB

const ERRORS: Record<string, string> = {
  NO_ROWS: "The file has no transaction rows.",
  PERIOD_OVERLAP: "A different upload for this same portal user already covers part of these dates. Remove or replace that one first.",
  REPLACE_REQUIRED: "This file's period was already uploaded. Tick “replace” to overwrite it.",
  CLAIM_ALREADY_SENT: "A claim for this month has already been sent to a bank, so the data can't be replaced.",
};

export async function POST(request: NextRequest) {
  const auth = await requireAuth(request);
  if (auth instanceof Response) return auth;
  const { canManage } = await resolveBankAlliancePerms(auth.email);
  if (!canManage) return Response.json({ error: "Forbidden" }, { status: 403 });

  let form: FormData;
  try { form = await request.formData(); } catch { return Response.json({ error: "Bad upload" }, { status: 400 }); }
  const file = form.get("file");
  const mode = String(form.get("mode") ?? "check");
  if (!(file instanceof File)) return Response.json({ error: "Choose a file." }, { status: 400 });
  if (!/\.xls[xm]?$/i.test(file.name)) return Response.json({ error: "Upload the .xls file exactly as downloaded from the bank portal." }, { status: 400 });
  if (file.size > MAX_BYTES) return Response.json({ error: "File is larger than 4 MB. Split it by date range and upload the parts." }, { status: 413 });

  let parsed;
  try { parsed = parseBankDiscountFile(Buffer.from(await file.arrayBuffer())); }
  catch (e) { return Response.json({ error: e instanceof Error ? e.message : "Could not read the file." }, { status: 422 }); }

  const db = createServiceClient();
  const info = {
    source: parsed.source, period_from: parsed.periodFrom, period_to: parsed.periodTo,
    rows: parsed.rows.length, skipped: parsed.skipped, file_name: file.name,
  };

  if (mode === "check") {
    const { data, error } = await db.rpc("ba_upload_check", { p_source: parsed.source, p_from: parsed.periodFrom, p_to: parsed.periodTo });
    if (error) return Response.json({ error: error.message }, { status: 500 });
    return Response.json({ data: { ...info, check: data } });
  }
  if (mode !== "import") return Response.json({ error: "Unknown mode" }, { status: 400 });

  const { data, error } = await db.rpc("ba_import_upload", {
    p_source: parsed.source, p_from: parsed.periodFrom, p_to: parsed.periodTo, p_file: file.name,
    p_by: auth.email, p_rows: parsed.rows, p_replace: String(form.get("replace") ?? "") === "1",
  });
  if (error) {
    const code = Object.keys(ERRORS).find((k) => error.message.includes(k));
    return Response.json({ error: code ? ERRORS[code] : error.message }, { status: code ? 409 : 500 });
  }
  return Response.json({ data: { ...info, result: data } });
}
