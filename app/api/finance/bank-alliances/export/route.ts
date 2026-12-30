// Downloads the bank claim workbook (one sheet per branch + SUMMARY), or with ?letter=1 the covering letter (PDF).
import { NextRequest } from "next/server";
import { requireAuth } from "../../../../lib/api-auth";
import { createServiceClient } from "../../../../lib/supabase-server";
import { resolveBankAlliancePerms } from "../../../../lib/bank-alliance-access";
import { buildLetterForClaim } from "../../../../lib/bank-claim-letter-data";
import { buildClaimWorkbook, claimFileName, type ClaimDetail } from "../../../../lib/bank-alliance-xlsx";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function GET(request: NextRequest) {
  const auth = await requireAuth(request);
  if (auth instanceof Response) return auth;
  const { canView } = await resolveBankAlliancePerms(auth.email);
  if (!canView) return Response.json({ error: "Forbidden" }, { status: 403 });

  const id = request.nextUrl.searchParams.get("claim") ?? "";
  if (!UUID_RE.test(id)) return Response.json({ error: "Bad claim id" }, { status: 400 });

  const db = createServiceClient();
  const { data, error } = await db.rpc("ba_claim_detail", { p_claim_id: id, p_with_lines: true });
  if (error) return Response.json({ error: error.message }, { status: 500 });
  const detail = data as ClaimDetail | null;
  if (!detail?.claim) return Response.json({ error: "Claim not found" }, { status: 404 });

  if (request.nextUrl.searchParams.get("letter") === "1") {
    try {
      const l = await buildLetterForClaim(db, detail);
      return new Response(new Uint8Array(l.pdf), {
        headers: { "Content-Type": "application/pdf", "Content-Disposition": `attachment; filename="${l.fileName}"`, "Cache-Control": "no-store" },
      });
    } catch (e) {
      return Response.json({ error: e instanceof Error ? e.message : "Letter failed" }, { status: 500 });
    }
  }

  const buf = await buildClaimWorkbook(detail);
  const name = claimFileName(detail.claim.bank_short, detail.claim.month, detail.claim.group_label);
  return new Response(new Uint8Array(buf), {
    headers: {
      "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      "Content-Disposition": `attachment; filename="${name}"`,
      "Cache-Control": "no-store",
    },
  });
}
