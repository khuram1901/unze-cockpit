// Bank Alliances API. Thin wrapper: auth -> server-side permission -> one RPC.
// All calculation lives in Postgres (supabase/306b_bank_alliances_functions.sql).
import { NextRequest } from "next/server";
import { requireAuth } from "../../../lib/api-auth";
import { createServiceClient } from "../../../lib/supabase-server";
import { resolveBankAlliancePerms } from "../../../lib/bank-alliance-access";
import { buildClaimWorkbook, claimFileName, type ClaimDetail } from "../../../lib/bank-alliance-xlsx";
import { prepareSendLetter } from "../../../lib/bank-claim-letter-data";
import { Resend } from "resend";
import { ensureChaseTaskForClaim } from "../../../lib/bank-claim-tasks";

const MONTH_RE = /^\d{4}-\d{2}-01$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const EMAIL_RE = /^[^\s@,;]+@[^\s@,;]+\.[^\s@,;]+$/;

const ERRORS: Record<string, string> = {
  SHARES_NOT_CONFIRMED: "Confirm this month's shares before generating claims.",
  CLAIM_NOT_FOUND: "Claim not found.",
  CLAIM_NOT_SENT: "Send the claim to the bank before recording a payment.",
  CLAIM_CANCELLED: "This claim is cancelled.",
  HAS_PAYMENTS: "Void the payments on this claim before cancelling it.",
  BAD_AMOUNT: "Enter an amount greater than zero.",
  BAD_PERCENT: "Share must be between 0 and 100.",
  BAD_BIN: "A card prefix must be 4 to 8 digits.",
  BAD_MONTH: "Month must be the first day of a month.",
  PAYMENT_NOT_FOUND: "Payment not found.",
  RULE_NOT_FOUND_OR_BAD_DATE: "Share rule not found, or the end date is before it started.",
  RULE_NOT_FOUND: "Share rule not found.",
  SHARE_LOCKED: "A claim has already been generated for a month this change touches. Only the CEO or an admin can change a share after that.",
  OVERLAP: "That period overlaps another share for the same bank and brand. Change that share instead.",
  DUPLICATE_START: "A share for this bank and brand already starts on that date. Edit it instead.",
  BAD_RANGE: "The end date can't be before the start date.",
};
function fail(message: string, status = 400) { return Response.json({ error: message }, { status }); }
function rpcError(msg: string) {
  const code = Object.keys(ERRORS).find((k) => msg.includes(k));
  return code ? fail(ERRORS[code], 409) : fail(msg, 500);
}

export async function GET(request: NextRequest) {
  const auth = await requireAuth(request);
  if (auth instanceof Response) return auth;
  const { canView, canManage, isAdmin } = await resolveBankAlliancePerms(auth.email);
  if (!canView) return fail("Forbidden", 403);

  const sp = request.nextUrl.searchParams;
  const view = sp.get("view") ?? "";
  const month = sp.get("month") ?? "";
  const db = createServiceClient();

  const needMonth = ["overview", "branches", "exceptions", "analysis", "shares"];
  if (needMonth.includes(view) && !MONTH_RE.test(month)) return fail("month must be YYYY-MM-01");

  let res;
  switch (view) {
    case "months":     res = await db.rpc("ba_months"); break;
    case "overview":   res = await db.rpc("ba_month_overview", { p_month: month }); break;
    case "branches":   res = await db.rpc("ba_month_by_branch", { p_month: month }); break;
    case "exceptions": res = await db.rpc("ba_month_exceptions", { p_month: month }); break;
    case "analysis":   res = await db.rpc("ba_month_analysis", { p_month: month }); break;
    case "shares":     res = await db.rpc("ba_month_shares_in_use", { p_month: month }); break;
    case "uploads":    res = await db.rpc("ba_uploads_list", { p_month: MONTH_RE.test(month) ? month : null }); break;
    case "config":     res = await db.rpc("ba_config"); break;
    case "share_log":  res = await db.rpc("ba_share_log", { p_limit: 60 }); break;
    case "claims_summary": res = await db.rpc("ba_claims_summary", { p_month: MONTH_RE.test(month) ? month : null }); break;
    case "claims":     res = await db.rpc("ba_claim_list", { p_month: MONTH_RE.test(month) ? month : null }); break;
    case "outstanding": res = await db.rpc("ba_outstanding_list", { p_month: MONTH_RE.test(month) ? month : null }); break;
    case "claim": {
      const id = sp.get("id") ?? "";
      if (!UUID_RE.test(id)) return fail("Bad claim id");
      res = await db.rpc("ba_claim_detail", { p_claim_id: id, p_with_lines: false });
      break;
    }
    default: return fail("Unknown view");
  }
  if (res.error) return rpcError(res.error.message);
  return Response.json({ data: res.data, canManage, isAdmin });
}

type Body = Record<string, unknown>;
const s = (v: unknown) => (typeof v === "string" ? v.trim() : "");
const n = (v: unknown) => (typeof v === "number" ? v : Number(v));

export async function POST(request: NextRequest) {
  const auth = await requireAuth(request);
  if (auth instanceof Response) return auth;
  const { canManage, isAdmin } = await resolveBankAlliancePerms(auth.email);
  if (!canManage) return fail("Forbidden", 403);

  let body: Body;
  try { body = (await request.json()) as Body; } catch { return fail("Bad request"); }
  const action = s(body.action);
  const db = createServiceClient();
  const by = auth.email;

  const run = async (p: PromiseLike<{ data: unknown; error: { message: string } | null }>) => {
    const { data, error } = await p;
    return error ? rpcError(error.message) : Response.json({ data });
  };

  switch (action) {
    case "confirm_shares": {
      if (!MONTH_RE.test(s(body.month))) return fail("month must be YYYY-MM-01");
      return run(db.rpc("ba_confirm_month_shares", { p_month: s(body.month), p_by: by }));
    }
    case "generate_claims": {
      if (!MONTH_RE.test(s(body.month))) return fail("month must be YYYY-MM-01");
      return run(db.rpc("ba_generate_claims", { p_month: s(body.month), p_by: by }));
    }
    case "set_share": {
      const bin = s(body.bin_prefix) || null;
      const mid = s(body.mid) || null;
      const grp = s(body.group_code) || null;
      const to = s(body.effective_to) || null;
      if (!UUID_RE.test(s(body.bank_id))) return fail("Pick a bank.");
      if (!DATE_RE.test(s(body.effective_from))) return fail("Pick the date this share starts.");
      if (to && !DATE_RE.test(to)) return fail("Bad end date.");
      const pct = n(body.pct);
      if (!Number.isFinite(pct)) return fail("Enter the share %.");
      return run(db.rpc("ba_set_share", {
        p_bank_id: s(body.bank_id), p_group: grp, p_mid: mid, p_bin: bin, p_pct: pct,
        p_from: s(body.effective_from), p_to: to, p_note: s(body.note) || null, p_by: by, p_is_admin: isAdmin,
      }));
    }
    case "update_share": {
      const to = s(body.effective_to) || null;
      if (!UUID_RE.test(s(body.rule_id)) || !DATE_RE.test(s(body.effective_from)) || (to && !DATE_RE.test(to))) return fail("Bad request");
      const pct = n(body.pct);
      if (!Number.isFinite(pct)) return fail("Enter the share %.");
      return run(db.rpc("ba_update_share", {
        p_rule_id: s(body.rule_id), p_pct: pct, p_from: s(body.effective_from), p_to: to,
        p_note: s(body.note) || null, p_by: by, p_is_admin: isAdmin,
      }));
    }
    case "end_share": {
      if (!UUID_RE.test(s(body.rule_id)) || !DATE_RE.test(s(body.to))) return fail("Bad request");
      return run(db.rpc("ba_end_share", { p_rule_id: s(body.rule_id), p_to: s(body.to), p_by: by, p_is_admin: isAdmin }));
    }
    case "preview_share": {
      const to = s(body.effective_to) || null;
      if (!UUID_RE.test(s(body.bank_id)) || !DATE_RE.test(s(body.effective_from)) || (to && !DATE_RE.test(to))) return fail("Bad request");
      const pct = n(body.pct);
      return run(db.rpc("ba_share_preview", {
        p_bank_id: s(body.bank_id), p_group: s(body.group_code) || null, p_mid: null, p_bin: s(body.bin_prefix) || null,
        p_pct: Number.isFinite(pct) ? pct : null, p_from: s(body.effective_from), p_to: to,
      }));
    }
    case "add_bank": {
      const name = s(body.name), short = s(body.short_name).toUpperCase(), code = s(body.offer_code).toUpperCase();
      if (!name || !short || !code) return fail("Bank name, short name and offer code are all required.");
      const { data: last } = await db.from("ba_banks").select("sort_order").order("sort_order", { ascending: false }).limit(1).maybeSingle();
      const { data, error } = await db.from("ba_banks")
        .insert({ name, short_name: short, offer_code: code, sort_order: (last?.sort_order ?? 0) + 1, active: true })
        .select("id").single();
      if (error) return fail(error.message.includes("duplicate") ? "A bank with that offer code already exists." : error.message, 409);
      return Response.json({ data });
    }
    case "add_alias": {
      const alias = s(body.alias).toUpperCase();
      if (!UUID_RE.test(s(body.bank_id)) || !alias) return fail("Bad request");
      const { error } = await db.from("ba_bank_aliases").upsert({ alias, bank_id: s(body.bank_id) });
      return error ? fail(error.message, 500) : Response.json({ data: { ok: true } });
    }
    case "add_contact": {
      // One or more emails in one go (comma, semicolon, space or new line). One contact row per email.
      const emails = Array.from(new Set(s(body.email).split(/[\s,;]+/).map((e) => e.trim().toLowerCase()).filter(Boolean)));
      if (!UUID_RE.test(s(body.bank_id)) || !s(body.name) || !emails.length) return fail("Enter a name and at least one valid email.");
      const bad = emails.filter((e) => !EMAIL_RE.test(e));
      if (bad.length) return fail(`Not a valid email: ${bad.join(", ")}`);
      if (emails.length > 25) return fail("Add at most 25 emails at a time.");
      const { data: existing, error: eErr } = await db.from("ba_bank_contacts").select("email").eq("bank_id", s(body.bank_id)).eq("active", true);
      if (eErr) return fail(eErr.message, 500);
      const have = new Set((existing ?? []).map((r: { email: string }) => r.email.toLowerCase()));
      const fresh = emails.filter((e) => !have.has(e));
      if (!fresh.length) return fail("Those emails are already saved for this bank.", 409);
      const { error } = await db.from("ba_bank_contacts").insert(fresh.map((email, i) => ({
        bank_id: s(body.bank_id), name: s(body.name), email, role: s(body.role) || null,
        is_primary: body.is_primary === true && i === 0, active: true,
      })));
      return error ? fail(error.message, 500) : Response.json({ data: { ok: true, added: fresh.length, skipped: emails.length - fresh.length } });
    }
    case "remove_contact": {
      if (!UUID_RE.test(s(body.contact_id))) return fail("Bad request");
      const { error } = await db.from("ba_bank_contacts").update({ active: false }).eq("id", s(body.contact_id));
      return error ? fail(error.message, 500) : Response.json({ data: { ok: true } });
    }
    case "record_payment": {
      if (!UUID_RE.test(s(body.claim_id)) || !DATE_RE.test(s(body.received_on))) return fail("Bad request");
      return run(db.rpc("ba_record_payment", {
        p_claim_id: s(body.claim_id), p_amount: n(body.amount), p_received_on: s(body.received_on),
        p_reference: s(body.reference) || null, p_note: s(body.note) || null, p_by: by,
      }));
    }
    case "void_payment": {
      if (!UUID_RE.test(s(body.payment_id))) return fail("Bad request");
      return run(db.rpc("ba_void_payment", { p_payment_id: s(body.payment_id), p_by: by }));
    }
    case "cancel_claim": {
      if (!UUID_RE.test(s(body.claim_id))) return fail("Bad request");
      return run(db.rpc("ba_cancel_claim", { p_claim_id: s(body.claim_id), p_reason: s(body.reason) || null, p_by: by }));
    }
    case "send_claim": {
      const claimId = s(body.claim_id);
      if (!UUID_RE.test(claimId)) return fail("Bad request");
      const to = Array.isArray(body.to) ? (body.to as unknown[]).map(s).filter(Boolean) : [];
      if (!to.length || to.length > 25 || !to.every((e) => EMAIL_RE.test(e))) return fail("Enter one or more valid recipient emails.");
      const apiKey = process.env.RESEND_API_KEY;
      if (!apiKey) return fail("Email is not configured (RESEND_API_KEY).", 500);

      const { data: det, error: dErr } = await db.rpc("ba_claim_detail", { p_claim_id: claimId, p_with_lines: true });
      if (dErr) return rpcError(dErr.message);
      const detail = det as ClaimDetail & { claim: ClaimDetail["claim"] & { status: string; line_count: number } };
      if (!detail?.claim) return fail(ERRORS.CLAIM_NOT_FOUND, 404);
      if (detail.claim.status === "cancelled") return fail(ERRORS.CLAIM_CANCELLED, 409);
      if (detail.claim.status === "paid") return fail("This claim is already fully paid.", 409);

      const xlsx = await buildClaimWorkbook(detail);
      let letter: Awaited<ReturnType<typeof prepareSendLetter>>;
      try { letter = await prepareSendLetter(db, detail, claimId); }
      catch (e) { return fail(`The covering letter could not be made: ${e instanceof Error ? e.message : "unknown error"}`, 500); }
      const fileName = claimFileName(detail.claim.bank_short, detail.claim.month, detail.claim.group_label);
      const reminder = detail.claim.status !== "draft";
      const mon = new Date(detail.claim.month + "T00:00:00Z").toLocaleString("en-GB", { month: "long", year: "numeric", timeZone: "UTC" });
      const total = Number(detail.claim.bank_total).toLocaleString("en-GB", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
      const note = s(body.message);
      const esc = (t: string) => t.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/\n/g, "<br>");
      const co = detail.claim.group_label ?? "";
      const subject = `${reminder ? "Reminder: " : ""}Card discount reimbursement ${mon}${co ? ` — ${co}` : ""} — ${detail.claim.bank_name} (${detail.claim.claim_no})`;
      const html = `<div style="font-family:system-ui,sans-serif;font-size:14px;color:#0F1720;line-height:1.6">
<p>Dear Sir/Madam,</p>
<p>${reminder ? "This is a reminder regarding" : "Please find attached"} our claim for the card-discount share due from ${esc(detail.claim.bank_name)}${co ? ` on <b>${esc(co)}</b>` : ""} for <b>${esc(mon)}</b>.</p>
<p>Claim reference: <b>${esc(detail.claim.claim_no)}</b><br>Amount due: <b>PKR ${total}</b></p>
<p>Our covering letter and a workbook listing every transaction by branch (with a summary sheet) are attached. Kindly arrange payment and confirm by reply.</p>
${note ? `<p>${esc(note)}</p>` : ""}
<p>Regards,<br>Unze Group Finance</p></div>`;

      const resend = new Resend(apiKey);
      const { error: sErr } = await resend.emails.send({
        from: "Unze Group Finance <notifications@unzegroup.com>",
        to, replyTo: by, subject, html,
        attachments: [{ filename: letter.fileName, content: letter.pdf }, { filename: fileName, content: xlsx }],
      });
      if (sErr) return fail(`Email failed: ${sErr.message}`, 502);
      const firstSend = detail.claim.status === "draft";
      const sentRes = await db.rpc("ba_mark_sent", { p_claim_id: claimId, p_to: to, p_by: by });
      if (sentRes.error) return rpcError(sentRes.error.message);
      if (letter.isNew) {
        const lr = await db.from("ba_claims").update({ letter_date: letter.letterDate, letter_path: letter.letterPath }).eq("id", claimId);
        if (lr.error) console.error("letter date could not be recorded", claimId, lr.error);
      }
      // The chase task exists from the day the claim is sent (due 30 days later). A failure here must not undo the send;
      // the daily follow-up job creates any missing task.
      if (firstSend) { try { await ensureChaseTaskForClaim(claimId); } catch (e) { console.error("chase task creation failed", claimId, e); } }
      return Response.json({ data: sentRes.data });
    }
    default:
      return fail("Unknown action");
  }
}
