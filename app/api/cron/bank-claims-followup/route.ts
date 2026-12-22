import { NextRequest } from "next/server";
import { Resend } from "resend";
import { createServiceClient } from "../../../lib/supabase-server";
import { sendNotificationEmail } from "../../../lib/send-email";
import { createChaseTask, createHodTask, claimWho as who, pkr, monthShort as monthLabel, type Plan } from "../../../lib/bank-claim-tasks";
import { buildClaimWorkbook, claimFileName, type ClaimDetail } from "../../../lib/bank-alliance-xlsx";

// Daily Bank Alliances receivables follow-up (rules updated 22/12/2026: task created at send, due = sent + 30 days) — Vercel cron 09:00 PKT ("0 4 * * *").
// Rules (Khuram 22/12/2026), all decided in the database by ba_followup_plan():
//   day 30: first reminder to the bank + staff task goes live (owner Nimra)
//   then every Monday: reminder to the bank while anything is outstanding
//   every 3 days: nudge the task owner
//   day 45: escalate to the owner's manager (Hamza)
//   7 days after that: HOD (Kamran) gets a task + email with the amount and the bank
// This route only sends and creates what the plan says. No totals or dates are worked out here.

const PAGE_URL = "https://pulse.unze.co.uk/finance/bank-alliances";
const TASKS_URL = "https://pulse.unze.co.uk/tasks";
const esc = (t: string) => t.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

export async function GET(request: NextRequest) {
  const authHeader = request.headers.get("authorization");
  if (!process.env.CRON_SECRET || authHeader !== `Bearer ${process.env.CRON_SECRET}`) {
    return Response.json({ error: "Unauthorised" }, { status: 401 });
  }
  const db = createServiceClient();
  const { data, error } = await db.rpc("ba_followup_plan");
  if (error) return Response.json({ error: error.message }, { status: 500 });
  const plan = data as Plan;

  const out: Record<string, unknown>[] = [];
  const log = (claimId: string, event: string, detail: Record<string, unknown> = {}) =>
    db.rpc("ba_log_followup", { p_claim_id: claimId, p_event: event, p_detail: detail });

  for (const c of plan.claims) {
    // 1. Reminder to the bank (with the claim workbook attached)
    if (c.do_bank_reminder) {
      try {
        if (!c.bank_emails.length) {
          out.push({ claim: c.claim_no, action: "bank_reminder", skipped: "no bank contacts saved" });
        } else if (!process.env.RESEND_API_KEY) {
          out.push({ claim: c.claim_no, action: "bank_reminder", skipped: "RESEND_API_KEY missing" });
        } else {
          const { data: det, error: dErr } = await db.rpc("ba_claim_detail", { p_claim_id: c.claim_id, p_with_lines: true });
          if (dErr || !det) throw new Error(dErr?.message || "claim detail missing");
          const detail = det as ClaimDetail;
          const xlsx = await buildClaimWorkbook(detail);
          const fileName = claimFileName(detail.claim.bank_short, detail.claim.month, detail.claim.group_label);
          const mon = new Date(c.month + "T00:00:00Z").toLocaleString("en-GB", { month: "long", year: "numeric", timeZone: "UTC" });
          const html = `<div style="font-family:system-ui,sans-serif;font-size:14px;color:#0F1720;line-height:1.6">
<p>Dear Sir/Madam,</p>
<p>This is a reminder that our claim for the card-discount share due from ${esc(c.bank_name)}${c.group_label ? ` on <b>${esc(c.group_label)}</b>` : ""} for <b>${esc(mon)}</b> is still outstanding, ${c.days_out} days after it was sent.</p>
<p>Claim reference: <b>${esc(c.claim_no)}</b><br>Amount outstanding: <b>${pkr(c.outstanding)}</b></p>
<p>The workbook is attached again for your convenience. Kindly arrange payment and confirm by reply.</p>
<p>Regards,<br>Unze Group Finance</p></div>`;
          const resend = new Resend(process.env.RESEND_API_KEY);
          const { error: sErr } = await resend.emails.send({
            from: "Unze Group Finance <notifications@unzegroup.com>",
            to: c.bank_emails,
            replyTo: plan.owner?.email || undefined,
            subject: `Reminder: payment outstanding — ${mon}${c.group_label ? ` — ${c.group_label}` : ""} — ${c.bank_name} (${c.claim_no})`,
            html,
            attachments: [{ filename: fileName, content: xlsx }],
          });
          if (sErr) throw new Error(sErr.message);
          await log(c.claim_id, "bank_reminder", { to: c.bank_emails, days_out: c.days_out, outstanding: c.outstanding });
          out.push({ claim: c.claim_no, action: "bank_reminder", to: c.bank_emails.length });
        }
      } catch (e) {
        out.push({ claim: c.claim_no, action: "bank_reminder", error: (e as Error).message });
      }
    }

    // 2. Chase task for the owner (normally created when the claim is sent; this is the safety net)
    if (c.do_create_task) {
      const r = await createChaseTask(db, plan, c);
      out.push({ claim: c.claim_no, action: "create_task", ...r });
    }

    // 3. Nudge the owner every 3 days
    if (c.do_nudge && plan.owner) {
      const res = await sendNotificationEmail({
        to: plan.owner.email, recipientName: plan.owner.name,
        subject: `Follow up: ${who(c)} — ${pkr(c.outstanding)} outstanding (${c.days_out} days)`,
        heading: "Bank payment still outstanding",
        body: `<p><b>${esc(c.bank_name)}</b>${c.group_label ? ` · ${esc(c.group_label)}` : ""} · ${esc(monthLabel(c.month))}</p>
<p>Outstanding: <b>${pkr(c.outstanding)}</b> · sent ${c.days_out} days ago · claim ${esc(c.claim_no)}.</p>
<p>Please chase the bank and record the receipt as soon as it arrives. The task closes by itself once the payment is recorded.</p>`,
        linkUrl: TASKS_URL, linkLabel: "Open my tasks",
        triggerType: "bank_claim_nudge", triggerRecordId: c.claim_id,
      });
      await log(c.claim_id, "task_nudge", { ok: res.success });
      out.push({ claim: c.claim_no, action: "nudge", ok: res.success });
    }

    // 4. Day 45: escalate to the owner's manager
    if (c.do_escalate && plan.esc1) {
      const res = await sendNotificationEmail({
        to: plan.esc1.email, recipientName: plan.esc1.name,
        subject: `Escalation: ${who(c)} unpaid after ${c.days_out} days — ${pkr(c.outstanding)}`,
        heading: "Bank payment overdue — please follow up",
        body: `<p><b>${esc(c.bank_name)}</b>${c.group_label ? ` · ${esc(c.group_label)}` : ""} · ${esc(monthLabel(c.month))}</p>
<p>Outstanding: <b>${pkr(c.outstanding)}</b>. The claim was sent ${c.days_out} days ago (claim ${esc(c.claim_no)}) and has not been paid in full.</p>
<p>${plan.owner ? esc(plan.owner.name) + " has been chasing. " : ""}If it is still unpaid 7 days from today, it goes to the HOD's dashboard.</p>`,
        linkUrl: PAGE_URL, linkLabel: "Open Bank Alliances",
        triggerType: "bank_claim_escalation", triggerRecordId: c.claim_id,
      });
      await log(c.claim_id, "escalated_45", { to: plan.esc1.email, ok: res.success });
      out.push({ claim: c.claim_no, action: "escalate_45", ok: res.success });
    }

    // 5. 7 days after escalation: HOD task + email. It stays until the money is received.
    if ((c.do_hod || c.do_recreate_hod_task) && plan.hod) {
      const r = await createHodTask(db, plan, c);
      if (r.ok && c.do_hod) await log(c.claim_id, "hod_notice", { to: plan.hod.email });
      out.push({ claim: c.claim_no, action: "hod_notice", ...r });
    }

    // 6. Every Monday while it is still unpaid: re-alert the HOD
    if (c.do_hod_reminder && plan.hod) {
      const res = await sendNotificationEmail({
        to: plan.hod.email, recipientName: plan.hod.name,
        subject: `Still unpaid: ${who(c)} — ${pkr(c.outstanding)} (${c.days_out} days)`,
        heading: "Bank payment still outstanding",
        body: `<p><b>${esc(c.bank_name)}</b>${c.group_label ? ` · ${esc(c.group_label)}` : ""} · ${esc(monthLabel(c.month))}</p>
<p>Outstanding: <b>${pkr(c.outstanding)}</b> · sent ${c.days_out} days ago · claim ${esc(c.claim_no)}.</p>
<p>This stays on your tasks and alerts until the payment is received.</p>`,
        linkUrl: TASKS_URL, linkLabel: "Open my tasks",
        triggerType: "bank_claim_hod_reminder", triggerRecordId: c.claim_id,
      });
      await log(c.claim_id, "hod_reminder", { ok: res.success });
      out.push({ claim: c.claim_no, action: "hod_reminder", ok: res.success });
    }
  }

  return Response.json({ date: plan.today, claims_acted_on: plan.claims.length, results: out });
}
