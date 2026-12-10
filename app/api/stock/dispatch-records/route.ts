import { NextRequest } from "next/server";
import { createServiceClient } from "../../../lib/supabase-server";
import { requireAuth } from "../../../lib/api-auth";
import { sendNotificationEmail } from "../../../lib/send-email";
import { dispatchNotificationMessage, whatsappLink } from "../../../lib/whatsapp";
import { todayPakistanISO } from "../../../lib/dateUtils";

// ---- Helpers (added 10/12/2026 — stock reconciliation) ----
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
function isRealDate(s: string): boolean {
  if (!ISO_DATE.test(s)) return false;
  const d = new Date(`${s}T00:00:00Z`);
  return !isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
}
// Rejects typo dates (e.g. year 0202 or 2006), future dates, and dates before the letter was issued.
function checkDispatchDate(date: string, issueDate: string | null): string | null {
  if (!isRealDate(date)) return "Dispatch date is not a valid date";
  if (date > todayPakistanISO()) return "Dispatch date cannot be in the future";
  if (date < "2020-01-01") return "Dispatch date looks wrong (year too early)";
  if (issueDate && date < issueDate) {
    return `Dispatch date cannot be before the letter issue date (${issueDate.split("-").reverse().join("/")})`;
  }
  return null;
}
// Keeps the legacy dashboard table (dispatch_entries) in step with dispatch_records.
async function mirrorToDashboard(
  supabase: ReturnType<typeof createServiceClient>,
  letterId: string,
  date: string,
  q: { qty_31: number; qty_36: number; qty_40: number; qty_45: number; qty_meter: number },
  by: string,
): Promise<string | null> {
  const { data: l } = await supabase
    .from("authority_letters").select("purchase_orders(plant_id)").eq("id", letterId).single();
  const po = (Array.isArray(l?.purchase_orders) ? l?.purchase_orders[0] : l?.purchase_orders) as { plant_id: string } | null | undefined;
  if (!po?.plant_id) return "Could not find the plant for this letter";
  const { error } = await supabase.rpc("apply_dispatch_entry_delta", {
    p_plant_id: po.plant_id, p_date: date,
    p_d31: q.qty_31 || 0, p_d36: q.qty_36 || 0, p_d40: q.qty_40 || 0, p_d45: q.qty_45 || 0, p_dmeter: q.qty_meter || 0,
    p_by: by,
  });
  return error ? error.message : null;
}

export async function GET(request: NextRequest) {
  const auth = await requireAuth(request);
  if (auth instanceof Response) return auth;

  const supabase = createServiceClient();
  const { searchParams } = new URL(request.url);
  const letterId = searchParams.get("letterId");

  if (!letterId) return Response.json({ error: "letterId is required" }, { status: 400 });

  const { data, error } = await supabase
    .from("dispatch_records")
    .select("id, authority_letter_id, dispatch_date, qty_31, qty_36, qty_40, qty_45, qty_meter, released_by, vehicle_number, notes")
    .eq("authority_letter_id", letterId)
    .order("dispatch_date", { ascending: false });

  if (error) return Response.json({ error: error.message }, { status: 500 });
  return Response.json({ dispatches: data || [] });
}

export async function POST(request: NextRequest) {
  const auth = await requireAuth(request);
  if (auth instanceof Response) return auth;

  const supabase = createServiceClient();
  const body = await request.json().catch(() => ({}));
  const {
    authority_letter_id,
    dispatch_date,
    qty_31 = 0, qty_36 = 0, qty_40 = 0, qty_45 = 0, qty_meter = 0,
    released_by,
    vehicle_number,
    notes,
    skip_legacy_mirror,
  } = body;

  if (!authority_letter_id || !released_by) {
    return Response.json({ error: "authority_letter_id and released_by are required" }, { status: 400 });
  }

  // Fetch letter to validate dispatch cap
  const { data: letter } = await supabase
    .from("authority_letters")
    .select("qty_31, qty_36, qty_40, qty_45, qty_meter, opening_dispatched_31, opening_dispatched_36, opening_dispatched_40, opening_dispatched_45, opening_dispatched_meter, expiry_date, issue_date")
    .eq("id", authority_letter_id)
    .single();

  if (!letter) return Response.json({ error: "Authority letter not found" }, { status: 404 });

  const effectiveDate: string = dispatch_date || todayPakistanISO();
  const dateError = checkDispatchDate(effectiveDate, (letter as { issue_date?: string | null }).issue_date ?? null);
  if (dateError) return Response.json({ error: dateError }, { status: 400 });

  // Hard block: expired letter
  // Found during the 15 Jul 2026 audit: this used to compare against
  // UTC "today" (server clock, always UTC on Vercel) — for ~5 hours
  // after Pakistan local midnight, an already-expired letter would
  // still pass this check. Now anchored to Pakistan local time.
  if (letter.expiry_date) {
    const today = todayPakistanISO();
    if (letter.expiry_date < today) {
      return Response.json({ error: `Authority letter expired on ${letter.expiry_date.split("-").reverse().join("/")} — dispatch not allowed` }, { status: 422 });
    }
  }

  // Total already dispatched on this letter (opening + records) — one RPC round-trip
  const { data: dispatchedTotals } = await supabase.rpc("get_letter_dispatched_totals", {
    p_letter_id: authority_letter_id,
  });
  const alreadyDispatched = (dispatchedTotals || { qty_31: 0, qty_36: 0, qty_40: 0, qty_45: 0, qty_meter: 0 }) as { qty_31: number; qty_36: number; qty_40: number; qty_45: number; qty_meter: number };

  // Hard block: dispatch cannot exceed letter qty per size
  const overflows = [
    { size: "31ft", total: alreadyDispatched.qty_31 + qty_31, limit: letter.qty_31 },
    { size: "36ft", total: alreadyDispatched.qty_36 + qty_36, limit: letter.qty_36 },
    { size: "40ft", total: alreadyDispatched.qty_40 + qty_40, limit: letter.qty_40 || 0 },
    { size: "45ft", total: alreadyDispatched.qty_45 + qty_45, limit: letter.qty_45 },
    { size: "meter", total: alreadyDispatched.qty_meter + qty_meter, limit: letter.qty_meter },
  ].filter((s) => s.limit > 0 && s.total > s.limit);

  if (overflows.length > 0) {
    const detail = overflows.map((s) => {
      const thisQty = s.size === "31ft" ? qty_31 : s.size === "36ft" ? qty_36 : s.size === "40ft" ? qty_40 : s.size === "45ft" ? qty_45 : qty_meter;
      const remaining = s.limit - (s.total - thisQty);
      return `${s.size}: only ${remaining} remaining on this letter`;
    }).join(", ");
    return Response.json({ error: `Dispatch blocked — ${detail}` }, { status: 400 });
  }

  const { data, error } = await supabase
    .from("dispatch_records")
    .insert({
      authority_letter_id,
      dispatch_date: effectiveDate,
      qty_31, qty_36, qty_40, qty_45, qty_meter,
      released_by, vehicle_number: vehicle_number || null,
      notes: notes || null, created_by: auth.email,
    })
    .select().single();

  if (error) return Response.json({ error: error.message }, { status: 500 });

  // Dual-write: also record on the dashboard table (dispatch_entries).
  // ProductionForm already writes that itself and sends skip_legacy_mirror.
  if (!skip_legacy_mirror) {
    const mirrorErr = await mirrorToDashboard(supabase, authority_letter_id, effectiveDate,
      { qty_31, qty_36, qty_40, qty_45, qty_meter }, auth.email);
    if (mirrorErr) {
      await supabase.from("dispatch_records").delete().eq("id", data.id);
      return Response.json({ error: `Dispatch not saved — dashboard sync failed: ${mirrorErr}` }, { status: 500 });
    }
  }

  // Check if the parent PO should now auto-close
  // (total dispatched across all letters >= PO ordered qty for all sizes)
  try {
    const { data: letterInfo } = await supabase
      .from("authority_letters")
      .select("po_id")
      .eq("id", authority_letter_id)
      .single();

    // Check + close in one RPC round-trip: Active, non-system POs only;
    // closes when every ordered size is fully dispatched across all letters
    // (openings included). Now also respects ordered_40, which the old JS
    // never checked.
    if (letterInfo?.po_id) {
      await supabase.rpc("close_po_if_fully_dispatched", { p_po_id: letterInfo.po_id });
    }
  } catch {
    // Auto-close failure is non-fatal — log only
    console.error("dispatch-records: auto-close PO check failed");
  }

  // Fire dispatch notification (non-fatal — never blocks the dispatch)
  try {
    // Fetch full context: letter → PO → contractor → plant
    const { data: letterFull } = await supabase
      .from("authority_letters")
      .select("letter_number, contractor_id, po_id, contractors(name, contact_phone), purchase_orders(customer_name, po_number, plant_id, plant_name)")
      .eq("id", authority_letter_id)
      .single();

    if (letterFull) {
      const contractor = (Array.isArray(letterFull.contractors) ? letterFull.contractors[0] : letterFull.contractors) as { name: string; contact_phone: string | null } | null;
      const po = (Array.isArray(letterFull.purchase_orders) ? letterFull.purchase_orders[0] : letterFull.purchase_orders) as { customer_name: string; po_number: string; plant_id: string; plant_name: string } | null;

      if (contractor && po) {
        const msgText = dispatchNotificationMessage({
          contractorName: contractor.name,
          letterNumber: letterFull.letter_number,
          customerName: po.customer_name,
          poNumber: po.po_number,
          plantName: po.plant_name,
          qty31: qty_31, qty36: qty_36, qty40: qty_40, qty45: qty_45, qtyMeter: qty_meter,
          vehicleNumber: vehicle_number || null,
          releasedBy: released_by,
          dispatchDate: dispatch_date || new Date().toISOString().slice(0, 10),
        });

        const waLink = whatsappLink(contractor.contact_phone, msgText);

        // Find Ops Managers for this plant who have email notifications enabled
        const { data: opsManagers } = await supabase
          .from("members")
          .select("email, first_name, last_name, name, notify_email, notify_whatsapp, phone_e164")
          .eq("department", "Unze Trading Operations")
          .eq("role", "Manager")
          .eq("notify_email", true);

        const totalQty = qty_31 + qty_36 + qty_40 + qty_45 + qty_meter;
        const sizes = [
          qty_31 > 0 ? `${qty_31} × 31ft` : null,
          qty_36 > 0 ? `${qty_36} × 36ft` : null,
          qty_40 > 0 ? `${qty_40} × 40ft` : null,
          qty_45 > 0 ? `${qty_45} × 45ft` : null,
          qty_meter > 0 ? `${qty_meter} × Mtr` : null,
        ].filter(Boolean).join(", ");

        const waButtonHtml = waLink
          ? `<p style="margin-top:16px"><a href="${waLink}" style="background:#25D366;color:white;padding:10px 18px;border-radius:6px;text-decoration:none;font-weight:bold;font-size:14px">Send WhatsApp to ${contractor.name}</a></p>`
          : contractor.contact_phone
          ? `<p style="font-size:13px;color:#64748b">Contractor phone: ${contractor.contact_phone} (no WhatsApp link — number not in international format)</p>`
          : `<p style="font-size:13px;color:#64748b">No phone number on file for this contractor.</p>`;

        for (const mgr of opsManagers || []) {
          const mgrName = `${mgr.first_name || ""} ${mgr.last_name || ""}`.trim() || mgr.name || mgr.email;
          await sendNotificationEmail({
            to: mgr.email,
            subject: `[Dispatch] ${contractor.name} — ${po.customer_name} PO#${po.po_number}`,
            heading: "Dispatch Recorded",
            body: `
              <p>Hi <strong>${mgrName}</strong>,</p>
              <p>A dispatch has been recorded against authority letter <strong>${letterFull.letter_number}</strong>.</p>
              <table style="width:100%;border-collapse:collapse;font-size:14px;margin:12px 0">
                <tr><td style="padding:5px 8px;color:#64748b;width:40%">Contractor</td><td style="padding:5px 8px;font-weight:600">${contractor.name}</td></tr>
                <tr style="background:#f8fafc"><td style="padding:5px 8px;color:#64748b">PO</td><td style="padding:5px 8px;font-weight:600">${po.customer_name} — ${po.po_number}</td></tr>
                <tr><td style="padding:5px 8px;color:#64748b">Plant</td><td style="padding:5px 8px">${po.plant_name}</td></tr>
                <tr style="background:#f8fafc"><td style="padding:5px 8px;color:#64748b">Quantity</td><td style="padding:5px 8px;font-weight:600">${sizes} (${totalQty} poles)</td></tr>
                ${vehicle_number ? `<tr><td style="padding:5px 8px;color:#64748b">Vehicle</td><td style="padding:5px 8px">${vehicle_number}</td></tr>` : ""}
                <tr style="background:#f8fafc"><td style="padding:5px 8px;color:#64748b">Released by</td><td style="padding:5px 8px">${released_by}</td></tr>
              </table>
              <p style="margin:12px 0 4px;font-weight:600;color:#1e293b">Notify the contractor via WhatsApp:</p>
              <p style="font-size:13px;color:#64748b;margin:0 0 8px">Tap the button below to open WhatsApp with a pre-filled message ready to send to ${contractor.name}.</p>
              ${waButtonHtml}
            `,
            linkUrl: `${process.env.NEXT_PUBLIC_APP_URL || "https://unze-cockpit.vercel.app"}/stock`,
            linkLabel: "View Stock",
            triggerType: "dispatch_notification",
            triggerRecordId: data?.id,
            recipientName: mgrName,
          });
        }
      }
    }
  } catch (err) {
    console.error("dispatch-records: notification failed:", err instanceof Error ? err.message : err);
  }

  return Response.json({ dispatch: data }, { status: 201 });
}

export async function PATCH(request: NextRequest) {
  const auth = await requireAuth(request);
  if (auth instanceof Response) return auth;

  const supabase = createServiceClient();
  const body = await request.json().catch(() => ({}));
  const { id, dispatch_date, qty_31, qty_36, qty_40, qty_45, qty_meter, released_by, vehicle_number, notes } = body;

  if (!id) return Response.json({ error: "id is required" }, { status: 400 });

  // Fetch the dispatch record to get its letter
  const { data: record } = await supabase
    .from("dispatch_records")
    .select("authority_letter_id, dispatch_date, qty_31, qty_36, qty_40, qty_45, qty_meter")
    .eq("id", id).single();

  if (!record) return Response.json({ error: "Dispatch record not found" }, { status: 404 });

  // Re-validate cap: other dispatches on this letter + new quantities must not exceed letter qty
  const { data: letter } = await supabase
    .from("authority_letters")
    .select("qty_31, qty_36, qty_40, qty_45, qty_meter, opening_dispatched_31, opening_dispatched_36, opening_dispatched_40, opening_dispatched_45, opening_dispatched_meter")
    .eq("id", record.authority_letter_id).single();

  if (letter) {
    const { data: otherTotalData } = await supabase.rpc("get_letter_dispatched_totals", {
      p_letter_id: record.authority_letter_id,
      p_exclude_record_id: id,
    });
    const otherTotal = (otherTotalData || { qty_31: 0, qty_36: 0, qty_40: 0, qty_45: 0, qty_meter: 0 }) as { qty_31: number; qty_36: number; qty_40: number; qty_45: number; qty_meter: number };

    const newQty = {
      qty_31: qty_31 !== undefined ? qty_31 : record.qty_31,
      qty_36: qty_36 !== undefined ? qty_36 : record.qty_36,
      qty_40: qty_40 !== undefined ? qty_40 : record.qty_40,
      qty_45: qty_45 !== undefined ? qty_45 : record.qty_45,
      qty_meter: qty_meter !== undefined ? qty_meter : record.qty_meter,
    };

    const overflows = [
      { size: "31ft", total: otherTotal.qty_31 + newQty.qty_31, limit: letter.qty_31 },
      { size: "36ft", total: otherTotal.qty_36 + newQty.qty_36, limit: letter.qty_36 },
      { size: "40ft", total: otherTotal.qty_40 + newQty.qty_40, limit: letter.qty_40 || 0 },
      { size: "45ft", total: otherTotal.qty_45 + newQty.qty_45, limit: letter.qty_45 },
      { size: "meter", total: otherTotal.qty_meter + newQty.qty_meter, limit: letter.qty_meter },
    ].filter((s) => s.limit > 0 && s.total > s.limit);

    if (overflows.length > 0) {
      const detail = overflows.map((s) => {
        const key = s.size === "31ft" ? "qty_31" : s.size === "36ft" ? "qty_36" : s.size === "40ft" ? "qty_40" : s.size === "45ft" ? "qty_45" : "qty_meter";
        const remaining = s.limit - otherTotal[key as keyof typeof otherTotal];
        return `${s.size}: only ${remaining} remaining on this letter`;
      }).join(", ");
      return Response.json({ error: `Dispatch blocked — ${detail}` }, { status: 400 });
    }
  }

  if (dispatch_date !== undefined) {
    const { data: lt } = await supabase.from("authority_letters").select("issue_date").eq("id", record.authority_letter_id).single();
    const dErr = checkDispatchDate(dispatch_date, (lt as { issue_date?: string | null } | null)?.issue_date ?? null);
    if (dErr) return Response.json({ error: dErr }, { status: 400 });
  }

  const updates: Record<string, unknown> = {};
  if (dispatch_date !== undefined) updates.dispatch_date = dispatch_date;
  if (qty_31 !== undefined) updates.qty_31 = qty_31;
  if (qty_36 !== undefined) updates.qty_36 = qty_36;
  if (qty_40 !== undefined) updates.qty_40 = qty_40;
  if (qty_45 !== undefined) updates.qty_45 = qty_45;
  if (qty_meter !== undefined) updates.qty_meter = qty_meter;
  if (released_by !== undefined) updates.released_by = released_by;
  if (vehicle_number !== undefined) updates.vehicle_number = vehicle_number || null;
  if (notes !== undefined) updates.notes = notes || null;

  const { data, error } = await supabase
    .from("dispatch_records").update(updates).eq("id", id).select().single();

  if (error) return Response.json({ error: error.message }, { status: 500 });

  // Keep the dashboard table in step: take the old quantities off the old date, put the new on the new date.
  const neg = (r: { qty_31: number; qty_36: number; qty_40: number; qty_45: number; qty_meter: number }) =>
    ({ qty_31: -r.qty_31, qty_36: -r.qty_36, qty_40: -r.qty_40, qty_45: -r.qty_45, qty_meter: -r.qty_meter });
  const m1 = await mirrorToDashboard(supabase, record.authority_letter_id, record.dispatch_date, neg(record), auth.email);
  const m2 = await mirrorToDashboard(supabase, record.authority_letter_id, data.dispatch_date, data, auth.email);
  if (m1 || m2) console.error("dispatch-records PATCH: dashboard sync failed:", m1 || m2);

  return Response.json({ dispatch: data });
}
