import { createServiceClient } from "./supabase-server";
import { createTaskCore } from "./task-creation";

// Chase-task helpers for Bank Alliances claims. Which task is needed and when is decided by
// ba_followup_plan() in Supabase; these functions only create what that plan says.

export type Person = { id: string; name: string; email: string; company_id: string; department: string | null } | null;
export type PlanClaim = {
  claim_id: string; claim_no: string; month: string; group_label: string | null;
  bank_short: string; bank_name: string; bank_total: number; outstanding: number; days_out: number;
  sent_on: string; due_on: string; bank_emails: string[];
  do_bank_reminder: boolean; do_create_task: boolean; do_nudge: boolean; do_escalate: boolean;
  do_hod: boolean; do_hod_reminder: boolean; do_recreate_hod_task: boolean;
};
export type Plan = { today: string; owner: Person; esc1: Person; hod: Person; claims: PlanClaim[] };

export const pkr = (n: number) => "PKR " + Number(n).toLocaleString("en-GB", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
export const monthShort = (m: string) => new Date(m + "T00:00:00Z").toLocaleString("en-GB", { month: "short", year: "numeric", timeZone: "UTC" });
export const ukDate = (d: string) => d.split("-").reverse().join("/");
export const claimWho = (c: PlanClaim) => `${c.bank_short}${c.group_label ? " " + c.group_label : ""} ${monthShort(c.month)}`;

type Db = ReturnType<typeof createServiceClient>;

export async function createChaseTask(db: Db, plan: Plan, c: PlanClaim) {
  if (!plan.owner) return { ok: false as const, error: "task owner not found" };
  const r = await createTaskCore({
    description: `Collect ${claimWho(c)} from bank: ${pkr(c.outstanding)}, due ${ukDate(c.due_on)}`.slice(0, 150),
    companyId: plan.owner.company_id,
    assignedTo: plan.owner.name,
    assignedToEmail: plan.owner.email,
    assignedToMemberId: plan.owner.id,
    assignedToDepartment: plan.owner.department,
    dueDate: c.due_on,
    priority: "Urgent",
    project: "Bank Alliances",
    notes: `Claim ${c.claim_no} sent to ${c.bank_name} on ${ukDate(c.sent_on)}. Payment is due ${ukDate(c.due_on)} (30 days). The bank may pay earlier. This task closes by itself when the full payment is recorded on the Bank Alliances page (Claims & payments). It cannot be closed by hand.`,
    sourceType: "bank_claim",
    sourceRecordId: c.claim_id,
    sourceLabel: c.claim_no,
    actor: { kind: "system", label: "Bank Alliances" },
    requiresManagerSignoff: false,
  });
  if (r.ok && !r.skipped) {
    await db.rpc("ba_log_followup", { p_claim_id: c.claim_id, p_event: "task_created", p_detail: { task_id: r.taskId, due_on: c.due_on } });
  }
  return r;
}

export async function createHodTask(db: Db, plan: Plan, c: PlanClaim) {
  if (!plan.hod) return { ok: false as const, error: "HOD not found" };
  const r = await createTaskCore({
    description: `Unpaid ${claimWho(c)}: ${pkr(c.outstanding)} outstanding, ${c.days_out} days`.slice(0, 150),
    companyId: plan.hod.company_id,
    assignedTo: plan.hod.name,
    assignedToEmail: plan.hod.email,
    assignedToMemberId: plan.hod.id,
    assignedToDepartment: plan.hod.department,
    dueDate: plan.today,
    priority: "Critical",
    project: "Bank Alliances",
    notes: `Bank: ${c.bank_name}. Claim ${c.claim_no}. Outstanding ${pkr(c.outstanding)}. Escalated to the Accounts manager and still unpaid. Stays here until the payment is received; it closes by itself when recorded.`,
    sourceType: "bank_claim_hod",
    sourceRecordId: c.claim_id,
    sourceLabel: `${c.claim_no}-HOD`,
    actor: { kind: "system", label: "Bank Alliances" },
    notificationStyle: "escalation",
    requiresManagerSignoff: false,
  });
  if (r.ok && !r.skipped) {
    await db.rpc("ba_log_followup", { p_claim_id: c.claim_id, p_event: "hod_task_created", p_detail: { task_id: r.taskId } });
  }
  return r;
}

// Called right after a claim is sent to the bank: the chase task exists from day 0 so the owner can see it.
export async function ensureChaseTaskForClaim(claimId: string) {
  const db = createServiceClient();
  const { data, error } = await db.rpc("ba_followup_plan");
  if (error || !data) return { ok: false as const, error: error?.message || "no plan" };
  const plan = data as Plan;
  const c = plan.claims.find((x) => x.claim_id === claimId && x.do_create_task);
  if (!c) return { ok: true as const, skipped: true as const };
  return createChaseTask(db, plan, c);
}
