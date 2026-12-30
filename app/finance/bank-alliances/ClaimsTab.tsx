"use client";
import React, { useCallback, useEffect, useState } from "react";
import { COLOURS, inputStyle, labelStyle, useConfirm, SkeletonRows, ErrorBanner, kpiGrid } from "../../lib/SharedUI";
import DateInput from "../../lib/DateInput";
import { formatDateUK, formatDateTimeUK, todayPakistanISO } from "../../lib/dateUtils";
import { Btn, Kpi, Modal, Panel, Scroll, StatusChip, Table, downloadClaim, getJson, postAction, pkr, int, monthLabel, type ClaimRow, type Contact } from "./shared";

type ClaimsSummary = { awaiting_count: number; awaiting_balance: number; overdue_count: number; overdue_balance: number; draft_count: number };

type Detail = {
  claim: ClaimRow & { id: string; bank_id: string };
  branches: { branch_name: string; swipes: number; discount: number; bank_amount: number; our_amount: number }[];
  payments: { id: string; amount: number; received_on: string; reference: string | null; note: string | null; voided: boolean; recorded_by: string | null }[];
  events: { id: string; event: string; at: string; by_email: string | null; detail: Record<string, unknown> | null }[];
  contacts: Contact[];
};

const EVENT_TEXT: Record<string, string> = { generated: "Claim generated", sent: "Sent to bank", resent: "Reminder sent", payment: "Payment recorded", payment_voided: "Payment voided", cancelled: "Claim cancelled", bank_reminder: "Reminder emailed to bank", task_created: "Chase task created", task_nudge: "Task owner nudged", escalated_45: "Escalated to manager", hod_notice: "HOD notified", hod_task_created: "HOD task created", hod_reminder: "HOD re-alerted" };

export default function ClaimsTab({ canManage, month, tick, onChanged, toast }: {
  canManage: boolean; month: string; tick: number; onChanged: () => void; toast: (m: string, t?: "success" | "error" | "info" | "warning") => void;
}) {
  const [rows, setRows] = useState<ClaimRow[] | null>(null);
  const [sum, setSum] = useState<ClaimsSummary | null>(null);
  const [err, setErr] = useState("");
  const [open, setOpen] = useState<string | null>(null);
  const [detail, setDetail] = useState<Detail | null>(null);
  const [sendFor, setSendFor] = useState<ClaimRow | null>(null);
  const [payFor, setPayFor] = useState<ClaimRow | null>(null);
  const { confirm, element: confirmEl } = useConfirm();

  const load = useCallback(async () => {
    setErr("");
    try {
      const [a, b] = await Promise.all([getJson<ClaimRow[]>("claims", month ? { month } : {}), getJson<ClaimsSummary>("claims_summary", month ? { month } : {})]);
      setRows(a.data); setSum(b.data);
    }
    catch (e) { setErr(e instanceof Error ? e.message : "Failed to load"); }
  }, [month]);
  useEffect(() => { void load(); }, [load, tick]);

  const loadDetail = useCallback(async (id: string) => {
    try { setDetail((await getJson<Detail>("claim", { id })).data); } catch { setDetail(null); }
  }, []);
  useEffect(() => { if (open) void loadDetail(open); else setDetail(null); }, [open, loadDetail, tick]);

  const reload = () => { onChanged(); void load(); if (open) void loadDetail(open); };

  async function downloadLetter(c: ClaimRow) {
    try { await downloadClaim(c.id, `Letter ${c.bank_short} ${c.group_label ?? ""} ${c.month}.pdf`, true); }
    catch (e) { toast(e instanceof Error ? e.message : "Download failed", "error"); }
  }
  async function download(c: ClaimRow) {
    try { await downloadClaim(c.id, `${c.bank_short} ${c.group_label ?? ""} ${c.month}.xlsx`); }
    catch (e) { toast(e instanceof Error ? e.message : "Download failed", "error"); }
  }
  async function cancel(c: ClaimRow) {
    if (!(await confirm(`Cancel claim ${c.claim_no}? It will be removed from tracking. You can generate it again from the Overview.`, true))) return;
    try { await postAction("cancel_claim", { claim_id: c.id, reason: "Cancelled from Claims tab" }); toast("Claim cancelled.", "success"); reload(); }
    catch (e) { toast(e instanceof Error ? e.message : "Failed", "error"); }
  }
  async function voidPayment(id: string) {
    if (!(await confirm("Void this payment? The claim balance will go back up.", true))) return;
    try { await postAction("void_payment", { payment_id: id }); toast("Payment voided.", "success"); reload(); }
    catch (e) { toast(e instanceof Error ? e.message : "Failed", "error"); }
  }

  if (err) return <ErrorBanner message={err} onRetry={load} />;
  if (!rows || !sum) return <SkeletonRows count={4} />;

  return (
    <>
      {confirmEl}
      <div style={{ display: "grid", gridTemplateColumns: kpiGrid(160), gap: 12, marginBottom: 16 }}>
        <Kpi label="Awaiting payment" value={int(sum.awaiting_count)} sub={pkr(sum.awaiting_balance)} />
        <Kpi label="Overdue (30+ days)" value={int(sum.overdue_count)} sub={pkr(sum.overdue_balance)} tone={sum.overdue_count ? "bad" : "good"} />
        <Kpi label="Drafts not yet sent" value={int(sum.draft_count)} tone={sum.draft_count ? "warn" : undefined} />
      </div>
      <Panel title={month ? `Claims to banks — ${monthLabel(month)}` : "Claims to banks — all months"}>
        {rows.length === 0 ? <p style={{ margin: 0, fontSize: 13, color: COLOURS.SLATE }}>{month ? "No claims for this month." : "No claims yet."} Upload files, confirm shares, then generate claims from the Overview.</p> : (
          <Scroll>
            <table style={{ width: "100%", borderCollapse: "collapse", minWidth: 760 }}>
              <thead>
                <tr>{["Claim", "Month", "Status", "Claimed", "Received", "Balance", "Sent", ""].map((h, i) => (
                  <th key={i} style={{ textAlign: i >= 3 && i <= 5 ? "right" : "left", fontSize: 10.5, fontWeight: 500, textTransform: "uppercase", letterSpacing: "0.06em", color: COLOURS.SLATE, padding: "8px 10px", borderBottom: `1px solid ${COLOURS.HAIRLINE}`, background: COLOURS.CARD_ALT, whiteSpace: "nowrap" }}>{h}</th>
                ))}</tr>
              </thead>
              <tbody>
                {rows.map((c) => (
                  <React.Fragment key={c.id}>
                    <tr style={{ cursor: "pointer" }} onClick={() => setOpen(open === c.id ? null : c.id)}>
                      <td style={cell}><strong>{c.bank_short}</strong>{c.group_label ? <span style={{ fontWeight: 600, color: COLOURS.NAVY }}> · {c.group_label}</span> : null}<div style={{ fontSize: 11.5, color: COLOURS.SLATE }}>{c.claim_no}</div></td>
                      <td style={cell}>{monthLabel(c.month)}</td>
                      <td style={cell}><StatusChip status={c.status} overdue={c.overdue} /></td>
                      <td style={{ ...cell, textAlign: "right" }}>{pkr(c.bank_total)}</td>
                      <td style={{ ...cell, textAlign: "right" }}>{pkr(c.paid_total)}</td>
                      <td style={{ ...cell, textAlign: "right", fontWeight: 600, color: c.balance > 0 && c.status !== "draft" ? COLOURS.NAVY : COLOURS.SLATE }}>{pkr(c.balance)}</td>
                      <td style={cell}>{c.sent_at ? <>{formatDateUK(c.sent_at.slice(0, 10))}<div style={{ fontSize: 11.5, color: c.overdue ? COLOURS.RED : COLOURS.SLATE }}>{c.days_since_sent}d ago</div></> : <span style={{ color: COLOURS.SLATE }}>—</span>}</td>
                      <td style={{ ...cell, whiteSpace: "nowrap" }} onClick={(e) => e.stopPropagation()}>
                        <span style={{ display: "inline-flex", gap: 6 }}>
                          <Btn small kind="ghost" onClick={() => download(c)}>Excel</Btn>
                          <Btn small kind="ghost" onClick={() => downloadLetter(c)}>Letter</Btn>
                          {canManage && c.status !== "paid" && <Btn small onClick={() => setSendFor(c)}>{c.status === "draft" ? "Send" : "Remind"}</Btn>}
                          {canManage && (c.status === "sent" || c.status === "part_paid") && <Btn small kind="ghost" onClick={() => setPayFor(c)}>Payment</Btn>}
                        </span>
                      </td>
                    </tr>
                    {open === c.id && (
                      <tr><td colSpan={8} style={{ padding: 14, background: COLOURS.CARD_ALT, borderBottom: `1px solid ${COLOURS.HAIRLINE}` }}>
                        {!detail ? <SkeletonRows count={2} /> : (
                          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 300px), 1fr))", gap: 16 }}>
                            <div>
                              <div style={sub}>Branches in this claim</div>
                              <Table head={["Branch", "Swipes", "Bank owes"]} right={[1, 2]} rows={detail.branches.map((b) => [b.branch_name, int(b.swipes), pkr(b.bank_amount)])} />
                              {canManage && c.status !== "paid" && <div style={{ marginTop: 10 }}><Btn small kind="danger" onClick={() => cancel(c)}>Cancel this claim</Btn></div>}
                            </div>
                            <div>
                              <div style={sub}>Payments</div>
                              <Table head={["Received", "Amount", "Ref", ""]} right={[1]} empty="No payments yet."
                                rows={detail.payments.map((p) => [
                                  <span key="d" style={{ textDecoration: p.voided ? "line-through" : "none" }}>{formatDateUK(p.received_on)}</span>,
                                  <span key="a" style={{ textDecoration: p.voided ? "line-through" : "none" }}>{pkr(p.amount)}</span>,
                                  p.reference ?? "—",
                                  canManage && !p.voided ? <Btn key="v" small kind="ghost" onClick={() => voidPayment(p.id)}>Void</Btn> : p.voided ? "voided" : "",
                                ])} />
                            </div>
                            <div>
                              <div style={sub}>History</div>
                              <div style={{ fontSize: 12.5, color: COLOURS.NAVY, display: "grid", gap: 4 }}>
                                {detail.events.map((e) => (
                                  <div key={e.id}><strong>{EVENT_TEXT[e.event] ?? e.event}</strong> <span style={{ color: COLOURS.SLATE }}>· {formatDateTimeUK(e.at)} · {(e.by_email ?? "").split("@")[0]}</span></div>
                                ))}
                              </div>
                              {c.sent_to && c.sent_to.length > 0 && <div style={{ fontSize: 12, color: COLOURS.SLATE, marginTop: 8 }}>Sent to: {c.sent_to.join(", ")}</div>}
                            </div>
                          </div>
                        )}
                      </td></tr>
                    )}
                  </React.Fragment>
                ))}
              </tbody>
            </table>
          </Scroll>
        )}
      </Panel>

      {sendFor && <SendModal claim={sendFor} onClose={() => setSendFor(null)} onDone={() => { setSendFor(null); toast("Email sent to the bank.", "success"); reload(); }} toast={toast} />}
      {payFor && <PayModal claim={payFor} onClose={() => setPayFor(null)} onDone={() => { setPayFor(null); toast("Payment recorded.", "success"); reload(); }} toast={toast} />}
    </>
  );
}

const cell: React.CSSProperties = { padding: "10px", fontSize: 13, color: COLOURS.NAVY, borderBottom: `1px solid ${COLOURS.HAIRLINE}`, fontVariantNumeric: "tabular-nums", verticalAlign: "top" };
const sub: React.CSSProperties = { fontSize: 10.5, fontWeight: 600, textTransform: "uppercase", letterSpacing: "0.06em", color: COLOURS.SLATE, marginBottom: 6 };

function SendModal({ claim, onClose, onDone, toast }: { claim: ClaimRow; onClose: () => void; onDone: () => void; toast: (m: string, t?: "success" | "error" | "info" | "warning") => void }) {
  const [contacts, setContacts] = useState<Contact[] | null>(null);
  const [picked, setPicked] = useState<Record<string, boolean>>({});
  const [extra, setExtra] = useState("");
  const [msg, setMsg] = useState("");
  const [busy, setBusy] = useState(false);
  const { confirm, element } = useConfirm();

  useEffect(() => {
    (async () => {
      try {
        const d = (await getJson<Detail>("claim", { id: claim.id })).data;
        setContacts(d.contacts);
        const init: Record<string, boolean> = {};
        d.contacts.forEach((c) => { init[c.email] = true; });
        setPicked(init);
      } catch { setContacts([]); }
    })();
  }, [claim.id]);

  const to = [...Object.entries(picked).filter(([, v]) => v).map(([k]) => k), ...extra.split(/[,;\s]+/).map((s) => s.trim()).filter(Boolean)];
  const reminder = claim.status !== "draft";

  async function send() {
    if (!to.length) { toast("Pick or type at least one recipient.", "error"); return; }
    if (!(await confirm(`This sends a REAL email to ${to.join(", ")} with the ${claim.bank_short}${claim.group_label ? ` ${claim.group_label}` : ""} claim attached (${pkr(claim.bank_total)}). Send it?`))) return;
    setBusy(true);
    try { await postAction("send_claim", { claim_id: claim.id, to, message: msg }); onDone(); }
    catch (e) { toast(e instanceof Error ? e.message : "Failed", "error"); setBusy(false); }
  }

  return (
    <Modal title={`${reminder ? "Send reminder" : "Send claim"} — ${claim.bank_short}${claim.group_label ? ` · ${claim.group_label}` : ""} ${monthLabel(claim.month)}`} onClose={onClose}>
      {element}
      <p style={{ fontSize: 13, color: COLOURS.SLATE, marginTop: 0 }}>The Excel file ({pkr(claim.bank_total)}) is attached automatically. Replies go to you.</p>
      <label style={labelStyle}>Bank contacts <span style={{ textTransform: "none", letterSpacing: 0, fontWeight: 400 }}>
        <button type="button" onClick={() => { const a: Record<string, boolean> = {}; (contacts ?? []).forEach((c) => { a[c.email] = true; }); setPicked(a); }} style={{ background: "none", border: "none", color: COLOURS.SLATE, cursor: "pointer", fontSize: 12, textDecoration: "underline" }}>all</button>
        {" · "}
        <button type="button" onClick={() => setPicked({})} style={{ background: "none", border: "none", color: COLOURS.SLATE, cursor: "pointer", fontSize: 12, textDecoration: "underline" }}>none</button></span></label>
      {contacts === null ? <p style={{ fontSize: 13 }}>Loading…</p> : contacts.length === 0 ? <p style={{ fontSize: 13, color: COLOURS.AMBER, margin: "0 0 8px" }}>No contacts saved for {claim.bank_short} yet — type an email below (add contacts in the Shares tab).</p> : (
        <div style={{ display: "grid", gap: 6, marginBottom: 8 }}>
          {contacts.map((c) => (
            <label key={c.id} style={{ display: "flex", gap: 8, alignItems: "center", fontSize: 13 }}>
              <input type="checkbox" checked={!!picked[c.email]} onChange={(e) => setPicked({ ...picked, [c.email]: e.target.checked })} />
              <span>{c.name} <span style={{ color: COLOURS.SLATE }}>— {c.email}</span></span>
            </label>
          ))}
        </div>
      )}
      <label style={labelStyle}>Other emails (comma separated)</label>
      <input style={inputStyle} value={extra} onChange={(e) => setExtra(e.target.value)} placeholder="name@bank.com" />
      <div style={{ height: 10 }} />
      <label style={labelStyle}>Extra note (optional)</label>
      <textarea style={{ ...inputStyle, minHeight: 70, fontFamily: "inherit" }} value={msg} onChange={(e) => setMsg(e.target.value)} />
      <div style={{ display: "flex", justifyContent: "flex-end", gap: 8, marginTop: 14 }}>
        <Btn kind="ghost" onClick={onClose}>Cancel</Btn>
        <Btn onClick={send} disabled={busy}>{busy ? "Sending…" : reminder ? "Send reminder" : "Send to bank"}</Btn>
      </div>
    </Modal>
  );
}

export function PayModal({ claim, onClose, onDone, toast }: { claim: ClaimRow; onClose: () => void; onDone: () => void; toast: (m: string, t?: "success" | "error" | "info" | "warning") => void }) {
  const [amount, setAmount] = useState(String(claim.balance));
  const [date, setDate] = useState(todayPakistanISO());
  const [ref, setRef] = useState("");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);

  async function save() {
    setBusy(true);
    try { await postAction("record_payment", { claim_id: claim.id, amount: Number(amount), received_on: date, reference: ref, note }); onDone(); }
    catch (e) { toast(e instanceof Error ? e.message : "Failed", "error"); setBusy(false); }
  }
  return (
    <Modal title={`Record payment — ${claim.bank_short}${claim.group_label ? ` · ${claim.group_label}` : ""} ${monthLabel(claim.month)}`} onClose={onClose}>
      <p style={{ fontSize: 13, color: COLOURS.SLATE, marginTop: 0 }}>Outstanding: <strong style={{ color: COLOURS.NAVY }}>{pkr(claim.balance)}</strong></p>
      <label style={labelStyle}>Amount received (PKR)</label>
      <input style={inputStyle} inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} />
      <div style={{ height: 10 }} />
      <label style={labelStyle}>Date received</label>
      <DateInput value={date} onChange={(e) => setDate(e.target.value)} style={{ ...inputStyle }} />
      <div style={{ height: 10 }} />
      <label style={labelStyle}>Bank reference / cheque no.</label>
      <input style={inputStyle} value={ref} onChange={(e) => setRef(e.target.value)} />
      <div style={{ height: 10 }} />
      <label style={labelStyle}>Note</label>
      <input style={inputStyle} value={note} onChange={(e) => setNote(e.target.value)} />
      <div style={{ display: "flex", justifyContent: "flex-end", gap: 8, marginTop: 14 }}>
        <Btn kind="ghost" onClick={onClose}>Cancel</Btn>
        <Btn onClick={save} disabled={busy || !date || !(Number(amount) > 0)}>{busy ? "Saving…" : "Save payment"}</Btn>
      </div>
    </Modal>
  );
}
