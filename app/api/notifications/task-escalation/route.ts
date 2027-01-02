import { NextRequest } from "next/server";
import { createServiceClient } from "../../../lib/supabase-server";
import { sendNotificationEmail } from "../../../lib/send-email";
import { formatDateUK } from "../../../lib/dateUtils";
import { TRIGGER_ESCALATION_SUMMARY } from "../../../lib/notification-types";

const APP_URL = process.env.NEXT_PUBLIC_APP_URL || "https://pulse.unze.co.uk";

type EscalatedTask = {
  task_id: string;
  description: string | null;
  assigned_to: string | null;
  assigned_to_email: string | null;
  priority: string | null;
  status: string | null;
  due_date: string | null;
  due_time: string | null;
  hours_overdue: number;
  escalation_level: number;
  company_id: string | null;
  department: string | null;
};

/**
 * Daily cron: sends an escalation summary email to every manager / HOD /
 * CEO / Director who has notif_escalations = true and has at least one
 * task escalated to their level.
 *
 * Schedule: 0 4 30 * * (daily 09:30 PKT, after the task-overdue cron)
 * — see vercel.json.
 */
export async function GET(request: NextRequest) {
  const authHeader = request.headers.get("authorization");
  if (!process.env.CRON_SECRET || authHeader !== `Bearer ${process.env.CRON_SECRET}`) {
    return Response.json({ error: "Unauthorised" }, { status: 401 });
  }

  try {
    const supabase = createServiceClient();
    const today = new Date().toISOString().slice(0, 10);

    // Get all active members who could receive escalation notifications:
    // managers (have direct reports), HODs, CEO, Directors
    const { data: candidates, error: memberErr } = await supabase
      .from("members")
      .select("id, email, first_name, last_name, name, role, is_hod, notify_email, notif_escalations")
      .eq("is_active", true)
      .eq("notify_email", true);

    if (memberErr) throw memberErr;
    if (!candidates || candidates.length === 0) {
      return Response.json({ ok: true, message: "No eligible members", sent: 0 });
    }

    // Filter to members who have notif_escalations enabled (default true if null)
    // and who are managers, HODs, CEO, or Directors
    const eligible = candidates.filter((m) => {
      if (m.notif_escalations === false) return false;
      // CEO/Director/HOD always qualify; managers qualify if they have direct reports
      // (we'll check that via the RPC — if it returns nothing, we skip them)
      return m.role === "CEO" || m.role === "Director" || m.is_hod || m.role === "Manager" || m.role === "Admin";
    });

    let sent = 0;
    let skipped = 0;

    for (const member of eligible) {
      // Dedup: skip if we already sent this trigger to this member today
      const { data: existing } = await supabase
        .from("notification_log")
        .select("id")
        .eq("trigger_type", TRIGGER_ESCALATION_SUMMARY)
        .eq("recipient_email", member.email)
        .gte("created_at", `${today}T00:00:00+05:00`)
        .maybeSingle();

      if (existing) { skipped++; continue; }

      // Call the parameterised RPC
      const { data: tasks, error: rpcErr } = await supabase.rpc(
        "get_escalated_tasks_for_user",
        { p_email: member.email }
      );

      if (rpcErr) {
        console.error(`[task-escalation] RPC error for ${member.email}:`, rpcErr.message);
        continue;
      }

      const escalated = (tasks ?? []) as EscalatedTask[];
      if (escalated.length === 0) { skipped++; continue; }

      const memberName =
        `${member.first_name || ""} ${member.last_name || ""}`.trim() ||
        member.name ||
        member.email;

      // Group by escalation level
      const l1 = escalated.filter((t) => t.escalation_level === 1);
      const l2 = escalated.filter((t) => t.escalation_level === 2);
      const l3 = escalated.filter((t) => t.escalation_level === 3);

      // Group by priority
      const critical = escalated.filter((t) => t.priority === "Critical");
      const urgent = escalated.filter((t) => t.priority === "Urgent" || t.priority === "High");

      // Build summary counts
      const summaryParts: string[] = [];
      if (l3.length > 0) summaryParts.push(`<strong style="color:#991b1b">${l3.length} at L3</strong> (CEO-level)`);
      if (l2.length > 0) summaryParts.push(`<strong style="color:#dc2626">${l2.length} at L2</strong> (HOD-level)`);
      if (l1.length > 0) summaryParts.push(`<strong style="color:#d97706">${l1.length} at L1</strong> (Manager-level)`);

      // Build task table (top 15)
      const topTasks = escalated.slice(0, 15);
      const taskRows = topTasks
        .map((t) => {
          const levelColour = t.escalation_level === 3 ? "#991b1b" : t.escalation_level === 2 ? "#dc2626" : "#d97706";
          const levelLabel = `L${t.escalation_level}`;
          const daysOverdue = Math.round(t.hours_overdue / 24);
          return `<tr>
            <td style="padding:6px 10px;border-bottom:1px solid #f1f5f9;font-size:12px;font-weight:700;color:${levelColour}">${levelLabel}</td>
            <td style="padding:6px 10px;border-bottom:1px solid #f1f5f9;font-size:12px;max-width:280px;word-break:break-word">${(t.description ?? "Untitled").slice(0, 80)}</td>
            <td style="padding:6px 10px;border-bottom:1px solid #f1f5f9;font-size:12px;white-space:nowrap">${t.assigned_to ?? "—"}</td>
            <td style="padding:6px 10px;border-bottom:1px solid #f1f5f9;font-size:12px;white-space:nowrap">${t.priority ?? "Normal"}</td>
            <td style="padding:6px 10px;border-bottom:1px solid #f1f5f9;font-size:12px;white-space:nowrap">${formatDateUK(t.due_date)}</td>
            <td style="padding:6px 10px;border-bottom:1px solid #f1f5f9;font-size:12px;white-space:nowrap;color:#dc2626;font-weight:600">${daysOverdue}d</td>
          </tr>`;
        })
        .join("");

      const body = `
        <p><strong>${memberName}</strong>, you have <strong style="color:#dc2626">${escalated.length} escalated task${escalated.length > 1 ? "s" : ""}</strong> requiring your attention: ${summaryParts.join(", ")}.</p>
        ${critical.length > 0 ? `<p style="color:#991b1b;font-weight:700;font-size:13px;margin:8px 0 4px">⚠ ${critical.length} Critical priority task${critical.length > 1 ? "s" : ""} escalated</p>` : ""}
        ${urgent.length > 0 ? `<p style="color:#dc2626;font-weight:600;font-size:13px;margin:4px 0">🔴 ${urgent.length} Urgent/High priority task${urgent.length > 1 ? "s" : ""} escalated</p>` : ""}
        <table style="width:100%;border-collapse:collapse;margin:16px 0;background:#fff;border:1px solid #e2e8f0;border-radius:8px;overflow:hidden">
          <thead>
            <tr style="background:#f8fafc">
              <th style="padding:6px 10px;text-align:left;font-size:11px;text-transform:uppercase;letter-spacing:.05em;color:#64748b">Level</th>
              <th style="padding:6px 10px;text-align:left;font-size:11px;text-transform:uppercase;letter-spacing:.05em;color:#64748b">Task</th>
              <th style="padding:6px 10px;text-align:left;font-size:11px;text-transform:uppercase;letter-spacing:.05em;color:#64748b">Assigned To</th>
              <th style="padding:6px 10px;text-align:left;font-size:11px;text-transform:uppercase;letter-spacing:.05em;color:#64748b">Priority</th>
              <th style="padding:6px 10px;text-align:left;font-size:11px;text-transform:uppercase;letter-spacing:.05em;color:#64748b">Due</th>
              <th style="padding:6px 10px;text-align:left;font-size:11px;text-transform:uppercase;letter-spacing:.05em;color:#64748b">Overdue</th>
            </tr>
          </thead>
          <tbody>${taskRows}</tbody>
        </table>
        ${escalated.length > 15 ? `<p style="font-size:12px;color:#64748b">+ ${escalated.length - 15} more — see the Escalations page</p>` : ""}
        <p style="color:#64748b;font-size:13px">Review these tasks on the Escalations page and take action — reassign, chase the assignee, or extend the deadline.</p>
      `;

      const urgentLabel = critical.length > 0 ? "[!] " : "";

      await sendNotificationEmail({
        to: member.email,
        subject: `${urgentLabel}${escalated.length} Escalated Task${escalated.length > 1 ? "s" : ""} — Action Required`,
        heading: "Task Escalation Summary",
        body,
        linkUrl: `${APP_URL}/escalations`,
        linkLabel: "View Escalations",
        triggerType: TRIGGER_ESCALATION_SUMMARY,
        triggerRecordId: escalated[0].task_id,
        recipientName: memberName,
      });

      sent++;
    }

    return Response.json({
      ok: true,
      eligible: eligible.length,
      sent,
      skipped,
    });
  } catch (err) {
    console.error("[task-escalation cron]", err);
    return Response.json({ error: String(err) }, { status: 500 });
  }
}
