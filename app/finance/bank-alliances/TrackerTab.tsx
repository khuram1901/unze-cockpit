"use client";
import React, { useCallback, useEffect, useState } from "react";
import { COLOURS, SkeletonRows, ErrorBanner, kpiGrid } from "../../lib/SharedUI";
import { formatDateUK } from "../../lib/dateUtils";
import { Btn, Chip, Kpi, Panel, Table, getJson, pkr, int, monthLabel, type ClaimRow } from "./shared";
import { PayModal } from "./ClaimsTab";

type Row = {
  claim_id: string; claim_no: string; month: string; status: string; group_code: string | null; group_label: string | null;
  bank_short: string; bank_name: string; total: number; paid: number; outstanding: number;
  sent_on: string; days_out: number; due_on: string; bucket: "not_due" | "due" | "escalated" | "hod" | "paid";
  last_bank_reminder: string | null; escalated_at: string | null; hod_notice_at: string | null; task_status: string | null;
};
type Data = {
  today: string;
  config: { bank_first_reminder_days: number; task_live_days: number; task_nudge_every_days: number; escalate_days: number; hod_after_escalation_days: number; owner_email: string; escalation1_email: string; hod_email: string };
  totals: { outstanding: number; not_due: number; due: number; escalated: number; hod: number; received: number; open_claims: number };
  claims: Row[];
};

const BUCKET: Record<string, { label: string; fg: string; bg: string }> = {
  not_due:   { label: "Within terms", fg: COLOURS.BLUE,  bg: COLOURS.INFO_SOFT },
  due:       { label: "Due — chasing", fg: COLOURS.AMBER, bg: COLOURS.WARNING_SOFT },
  escalated: { label: "Escalated",     fg: COLOURS.RED,   bg: COLOURS.DANGER_SOFT },
  hod:       { label: "With HOD",      fg: "white",       bg: COLOURS.RED },
  paid:      { label: "Paid",          fg: COLOURS.GREEN, bg: COLOURS.SUCCESS_SOFT },
};

export default function TrackerTab({ canManage, month, tick, onChanged, toast }: {
  canManage: boolean; month: string; tick: number; onChanged: () => void;
  toast: (m: string, t?: "success" | "error" | "info" | "warning") => void;
}) {
  const [data, setData] = useState<Data | null>(null);
  const [err, setErr] = useState("");
  const [payFor, setPayFor] = useState<ClaimRow | null>(null);
  const [showPaid, setShowPaid] = useState(false);

  const reload = useCallback(async () => {
    try {
      const r = await getJson<Data>("outstanding", month ? { month } : {});
      setData(r.data); setErr("");
    } catch (e) { setErr(e instanceof Error ? e.message : "Failed to load"); }
  }, [month]);
  useEffect(() => { reload(); }, [reload, tick]);

  if (err) return <ErrorBanner message={err} />;
  if (!data) return <SkeletonRows />;
  const t = data.totals, cfg = data.config;
  const rows = data.claims.filter((r) => showPaid || r.status !== "paid");

  function toClaimRow(r: Row): ClaimRow {
    return {
      id: r.claim_id, claim_no: r.claim_no, month: r.month, bank_short: r.bank_short, bank_name: r.bank_name,
      group_code: r.group_code, group_label: r.group_label, status: r.status, line_count: 0, discount_total: 0,
      bank_total: r.total, our_total: 0, paid_total: r.paid, balance: r.outstanding, generated_at: "", sent_at: r.sent_on,
      sent_to: null, last_reminder_at: r.last_bank_reminder, days_since_sent: r.days_out, overdue: r.days_out >= cfg.task_live_days,
    };
  }
  function next(r: Row): string {
    if (r.status === "paid") return "—";
    if (r.days_out < cfg.task_live_days) return `Due ${formatDateUK(r.due_on)} — bank can pay earlier`;
    if (r.hod_notice_at) return "With HOD — chase until paid";
    if (r.escalated_at) return `HOD notified ${formatDateUK(new Date(new Date(r.escalated_at).getTime() + cfg.hod_after_escalation_days * 86400000).toISOString().slice(0, 10))}`;
    if (r.days_out < cfg.escalate_days) return `Escalates to manager in ${cfg.escalate_days - r.days_out} days`;
    return "Escalating today";
  }

  return (
    <div style={{ display: "grid", gap: 16 }}>
      <div style={{ display: "grid", gridTemplateColumns: kpiGrid(160), gap: 12 }}>
        <Kpi label="Outstanding from banks" value={pkr(t.outstanding)} sub={`${int(t.open_claims)} open claims`} tone={t.outstanding > 0 ? "warn" : "good"} />
        <Kpi label={`Within terms (under ${cfg.task_live_days} days)`} value={pkr(t.not_due)} />
        <Kpi label={`Chasing (${cfg.task_live_days}–${cfg.escalate_days - 1} days)`} value={pkr(t.due)} tone={t.due > 0 ? "warn" : undefined} />
        <Kpi label={`Escalated (${cfg.escalate_days}+ days)`} value={pkr(t.escalated + t.hod)} tone={t.escalated + t.hod > 0 ? "bad" : undefined} sub={t.hod > 0 ? `${pkr(t.hod)} with HOD` : undefined} />
        <Kpi label="Received so far" value={pkr(t.received)} tone="good" />
      </div>

      <Panel
        title={month ? `Receivables — ${monthLabel(month)}` : "Receivables — all months"}
        right={<label style={{ fontSize: 12, color: COLOURS.SLATE, display: "flex", gap: 6, alignItems: "center" }}>
          <input type="checkbox" checked={showPaid} onChange={(e) => setShowPaid(e.target.checked)} /> Show paid
        </label>}
      >
        <Table
          head={["Bank · company", "Month", "Sent", "Days out", "Invoiced", "Received", "Outstanding", "Status", "Next step", ""]}
          right={[3, 4, 5, 6]}
          empty="Nothing outstanding. Claims appear here once they have been sent to the bank."
          rows={rows.map((r) => {
            const b = BUCKET[r.bucket];
            return [
              <span key="a"><strong>{r.bank_short}</strong>{r.group_label ? <span style={{ color: COLOURS.SLATE }}> · {r.group_label}</span> : null}</span>,
              monthLabel(r.month),
              formatDateUK(r.sent_on),
              r.status === "paid" ? "—" : <strong key="d" style={{ color: r.bucket === "not_due" ? COLOURS.NAVY : r.bucket === "due" ? COLOURS.AMBER : COLOURS.RED }}>{int(r.days_out)}</strong>,
              pkr(r.total),
              pkr(r.paid),
              <strong key="o">{r.status === "paid" ? "—" : pkr(r.outstanding)}</strong>,
              <Chip key="s" text={b.label} fg={b.fg} bg={b.bg} />,
              <span key="n" style={{ fontSize: 12, color: COLOURS.SLATE }}>{next(r)}</span>,
              canManage && r.status !== "paid" ? <Btn key="p" small onClick={() => setPayFor(toClaimRow(r))}>Record receipt</Btn> : "",
            ];
          })}
        />
        <p style={{ fontSize: 12, color: COLOURS.SLATE, margin: "12px 0 0", lineHeight: 1.6 }}>
          Days are counted from the day the claim was sent. A chase task is created for the owner when the claim is sent, due {cfg.task_live_days} days later (the bank may pay sooner). From the due date the bank is reminded every Monday morning and the owner is nudged every {cfg.task_nudge_every_days} days; {cfg.escalate_days - cfg.task_live_days} days after the due date the manager is told, and {cfg.hod_after_escalation_days} days after that the HOD gets the amount and bank, and is re-alerted every Monday until it is paid.
          The task cannot be closed by hand: it closes itself when the receipt is recorded.
        </p>
      </Panel>

      {payFor && <PayModal claim={payFor} onClose={() => setPayFor(null)} onDone={() => { setPayFor(null); toast("Receipt recorded.", "success"); reload(); onChanged(); }} toast={toast} />}
    </div>
  );
}
