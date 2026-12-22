import { NextRequest } from "next/server";
import { Resend } from "resend";
import { createServiceClient } from "../../../lib/supabase-server";
import { sendNotificationEmail } from "../../../lib/send-email";
import { createTaskCore } from "../../../lib/task-creation";
import { buildClaimWorkbook, claimFileName, type ClaimDetail } from "../../../lib/bank-alliance-xlsx";

// Daily Bank Alliances receivables follow-up — Vercel cron 09:00 PKT ("0 4 * * *").
// Rules (Khuram 22/12/2026), all decided in the database by ba_followup_plan():
//   day 30: first reminder to the bank + staff task goes live (owner Nimra)
//   then every Monday: reminder to the bank while anything is outstanding
//   every 3 days: nudge the task owner
//   day 45: escalate to the owner's manager (Hamza)
//   7 days after that: HOD (Kamran) gets a task + email with the amount and the bank
// This route only sends and creates what the plan says. No totals or dates are worked out here.

type Person = { id: string; name: string; email: string; company_id: string; department: string | null } | null;
type PlanClaim = {
  claim_id: string; claim_no: string; month: string; group_label: string | null;
  bank_short: string; bank_name: string; bank_total: number; outstanding: number; days_out: number;
  bank_emails: string[];
  do_bank_reminder: boolean; do_create_task: boolean; do_nudge: boolean; do_escalate: boolean; do_hod: boolean;
};
type Plan = { today: string; owner: Person; esc1: Person; hod: Person; claims: PlanClaim[] };

const PAGE_URL = "https://pulse.unze.co.uk/finance/bank-alliances";
const TASKS_URL = "https://pulse.unze.co.uk/tasks";
const pkr = (n: number) => "PKR " + Number(n).toLocaleString("en-GB", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const esc = (t: string) => t.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const monthLabel = (m: string) => new Date(m + "T00:00:00Z").toLocaleString("en-GB", { month: "short", year: "numeric", timeZone: "UTC" });
const who = (c: PlanClaim) => `${c.bank_short}${c.group_label ? " " + c.group_label : ""} ${monthLabel(c.month)}`;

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

    // 2. Staff task goes live (owner)
    if (c.do_create_task) {
      if (!plan.owner) {
        out.push({ claim: c.claim_no, action: "create_task", error: "task owner not found" });
      } else {
        const r = await createTaskCore({
          description: `Chase ${who(c)}: ${pkr(c.outstanding)} still due from the bank`.slice(0, 150),
          companyId: plan.owner.company_id,
          assignedTo: plan.owner.name,
          assignedToEmail: plan.owner.email,
          assignedToMemberId: plan.owner.id,
          assignedToDepartment: plan.owner.department,
          dueDate: plan.today,
          priority: "Urgent",
          project: "Bank Alliances",
          notes: `Claim ${c.claim_no}. Sent ${c.days_out} days ago. This task closes by itself when the bank payment is recorded on the Bank Alliances page (Claims & payments). It cannot be closed by hand.`,
          sourceType: "bank_claim",
          sourceRecordId: c.claim_id,
          sourceLabel: c.claim_no,
          actor: { kind: "system", label: "Bank Alliances" },
          requiresManagerSignoff: false,
        });
        if (r.ok && !r.skipped) await log(c.claim_id, "task_created", { task_id: r.taskId });
        out.push({ claim: c.claim_no, action: "create_task", ...r });
      }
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

    // 5. 7 days after escalation: HOD task + email
    if (c.do_hod && plan.hod) {
      const r = await createTaskCore({
        description: `Unpaid ${c.bank_short}${c.group_label ? " " + c.group_label : ""} ${monthLabel(c.month)}: ${pkr(c.outstanding)} outstanding, ${c.days_out} days`.slice(0, 150),
        companyId: plan.hod.company_id,
        assignedTo: plan.hod.name,
        assignedToEmail: plan.hod.email,
        assignedToMemberId: plan.hod.id,
        assignedToDepartment: plan.hod.department,
        dueDate: plan.today,
        priority: "Critical",
        project: "Bank Alliances",
        notes: `Bank: ${c.bank_name}. Claim ${c.claim_no}. Outstanding ${pkr(c.outstanding)}. Escalated to the Accounts manager 7+ days ago and still unpaid. This closes by itself when the payment is recorded.`,
        sourceType: "bank_claim_hod",
        sourceRecordId: c.claim_id,
        sourceLabel: `${c.claim_no}-HOD`,
        actor: { kind: "system", label: "Bank Alliances" },
        notificationStyle: "escalation",
        requiresManagerSignoff: false,
      });
      if (r.ok && !r.skipped) await log(c.claim_id, "hod_task_created", { task_id: r.taskId });
      if (r.ok) await log(c.claim_id, "hod_notice", { to: plan.hod.email });
      out.push({ claim: c.claim_no, action: "hod_notice", ...r });
    }
  }

  return Response.json({ date: plan.today, claims_acted_on: plan.claims.length, results: out });
}
