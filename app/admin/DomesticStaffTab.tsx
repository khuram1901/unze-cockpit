"use client";

// Domestic Staff tab. Display only: every date, balance and rule comes from the ds_* database
// functions (supabase/326). Rules: docs/admin-operations/DECISIONS.md
import { useCallback, useEffect, useState } from "react";
import { authFetch } from "../lib/supabase";
import { formatDateUK, formatDateTimeUK, formatMonthUK } from "../lib/dateUtils";
import DateInput from "../lib/DateInput";
import {
  COLOURS, RADII, SHADOWS, cardStyle, kpiGrid, labelStyle, inputStyle, primaryButtonStyle, tableHeaderStyle, tableCellStyle,
  SectionTitle, SkeletonRows, ErrorBanner, useToast, useConfirm,
} from "../lib/SharedUI";

type Check = { problem: string | null; message: string | null; can_override: boolean; days: number; left: number; after: number; back: string };
type Person = {
  id: string; name: string; designation: string | null; code: string | null; login_email: string | null; has_login: boolean; hr_active: boolean;
  opening_balance: number; opening_date: string; left: number; next_apply: string | null; can_apply: boolean;
  m_prev: number; m_added: number; m_days: number; m_close: number; counted: boolean; cells: string;
};
type Home = {
  manage: boolean; month: string; prev: string; next: string; today: string;
  days: { n: number; w: string; today: boolean }[];
  pending: { id: string; name: string; start: string; last: string; back: string; days: number; note: string | null; by: string; check: Check }[];
  off_today: { name: string; back: string } | null;
  next_off: { name: string; start: string; back: string; status: string } | null;
  staff: Person[];
  bookings: { id: string; name: string; start: string; last: string; back: string; days: number; status: string; override: string | null; note: string | null }[];
};
type Hist = { action: string; detail: string; at: string; by: string };

const API = "/api/domestic-staff";
const ghost: React.CSSProperties = { ...primaryButtonStyle, backgroundColor: COLOURS.CARD, color: COLOURS.NAVY, border: `1px solid ${COLOURS.INK_300}`, padding: "7px 14px", fontSize: "12px" };
const small: React.CSSProperties = { ...primaryButtonStyle, padding: "7px 14px", fontSize: "12px" };
const num: React.CSSProperties = { ...tableCellStyle, textAlign: "right", fontVariantNumeric: "tabular-nums" };
const STATUS: Record<string, { t: string; c: string; b: string }> = {
  approved: { t: "Approved", c: COLOURS.GREEN, b: COLOURS.SUCCESS_SOFT }, pending: { t: "Waiting", c: COLOURS.AMBER, b: COLOURS.WARNING_SOFT },
  rejected: { t: "Rejected", c: COLOURS.RED, b: COLOURS.DANGER_SOFT }, cancelled: { t: "Cancelled", c: COLOURS.SLATE, b: COLOURS.TRACK },
};
const dayWord = (n: number) => `${n} day${Math.abs(n) === 1 ? "" : "s"}`;

function Modal({ title, onClose, children }: { title: string; onClose: () => void; children: React.ReactNode }) {
  return (
    <div style={{ position: "fixed", inset: 0, background: "rgba(15,23,32,0.45)", zIndex: 900, display: "flex", alignItems: "flex-start", justifyContent: "center", padding: "6vh 14px", overflowY: "auto" }} onClick={onClose}>
      <div role="dialog" aria-label={title} onClick={(e) => e.stopPropagation()} style={{ background: COLOURS.CARD, borderRadius: RADII.CARD, boxShadow: SHADOWS.MODAL, padding: "20px", width: "100%", maxWidth: "440px", boxSizing: "border-box" }}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: "14px" }}>
          <h3 style={{ margin: 0, fontSize: "16px", color: COLOURS.NAVY }}>{title}</h3>
          <button onClick={onClose} aria-label="Close" style={{ background: "none", border: "none", fontSize: "22px", lineHeight: 1, cursor: "pointer", color: COLOURS.SLATE }}>&times;</button>
        </div>
        {children}
      </div>
    </div>
  );
}

export default function DomesticStaffTab() {
  const [home, setHome] = useState<Home | null>(null);
  const [month, setMonth] = useState("");
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  const { show, element: toast } = useToast();
  const { confirm, element: confirmBox } = useConfirm();

  const [book, setBook] = useState<{ staff: string; start: string; last: string; note: string; reason: string } | null>(null);
  const [check, setCheck] = useState<Check | null>(null);
  const [reasons, setReasons] = useState<Record<string, string>>({});
  const [opening, setOpening] = useState<{ p: Person; balance: string; date: string; reason: string } | null>(null);
  const [login, setLogin] = useState<{ p: Person; email: string; made: { email: string; password: string } | null } | null>(null);
  const [hist, setHist] = useState<{ p: Person; rows: Hist[] | null } | null>(null);

  const load = useCallback(async () => {
    setErr("");
    const r = await authFetch(`${API}?view=home${month ? `&month=${month}` : ""}`).catch(() => null);
    const b = await r?.json().catch(() => null);
    if (!r?.ok || !b?.data) { setErr(b?.error ?? "Could not load. Check your connection."); return; }
    setHome(b.data as Home);
  }, [month]);
  useEffect(() => { void load(); }, [load]);

  async function post(body: Record<string, unknown>, done: string): Promise<unknown> {
    setBusy(true);
    try {
      const r = await authFetch(API, { method: "POST", body: JSON.stringify(body) });
      const b = await r.json().catch(() => null);
      if (!r.ok) { show(b?.error ?? "That didn't save. Please try again.", "error"); return null; }
      if (done) show(done, "success");
      await load();
      return b.data;
    } catch { show("No connection. Please try again.", "error"); return null; }
    finally { setBusy(false); }
  }

  // Ask the database about the chosen dates as soon as they are complete.
  const bs = book?.staff, b1 = book?.start, b2 = book?.last;
  useEffect(() => {
    setCheck(null);
    if (!bs || !b1 || !b2) return;
    let on = true;
    (async () => {
      const r = await authFetch(`${API}?view=check&staff=${bs}&start=${b1}&last=${b2}`).catch(() => null);
      const b = await r?.json().catch(() => null);
      if (on && r?.ok) setCheck(b.data as Check);
    })();
    return () => { on = false; };
  }, [bs, b1, b2]);

  function printMonth(h: Home) {
    const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
    const w = window.open("", "_blank");
    if (!w) { show("Allow pop-ups for this site to print.", "warning"); return; }
    w.document.write(`<!doctype html><html lang="en-GB"><head><meta charset="utf-8"><title>Domestic Staff ${formatMonthUK(h.month)}</title><style>
      @page{size:A4 landscape;margin:10mm}body{font:11px Arial,sans-serif;color:#0F1720}h1{font-size:16px}table{border-collapse:collapse;width:100%}
      th,td{border:1px solid #CBD5E1;padding:4px 2px;text-align:center}td:first-child,th:first-child{text-align:left;padding-left:5px;white-space:nowrap}.L{background:#0F7B5F;color:#fff}.P{background:#FBF1DE}</style></head><body>
      <h1>Domestic Staff: days off, ${formatMonthUK(h.month)}</h1><table><tr><th>Name</th>${h.days.map((d) => `<th>${d.n}<br>${d.w}</th>`).join("")}<th>Previous</th><th>Allowed</th><th>Booked</th><th>Balance</th></tr>
      ${h.staff.map((s) => `<tr><td>${esc(s.name)}<br><small>${esc(s.designation ?? "")}</small></td>${[...s.cells].map((c) => `<td class="${c === "." ? "" : c}">${c === "." ? "" : c === "L" ? "L" : "W"}</td>`).join("")}${s.counted ? `<td>${s.m_prev}</td><td>${s.m_added}</td><td>${s.m_days}</td><td><b>${s.m_close}</b></td>` : `<td colspan="4">Before opening balance</td>`}</tr>`).join("")}
      </table><p>L = approved leave. W = waiting for approval. Printed ${formatDateUK(h.today)}.</p></body></html>`);
    w.document.close(); w.focus(); w.print();
  }

  if (err && !home) return <ErrorBanner message={err} onRetry={load} />;
  if (!home) return <SkeletonRows count={6} height="48px" />;
  const mgr = home.manage;

  return (
    <div style={{ display: "grid", gap: "16px", minWidth: 0 }}>
      {toast}{confirmBox}
      {err && <ErrorBanner message={err} onRetry={load} />}

      {/* ── At a glance ── */}
      <div style={{ display: "grid", gridTemplateColumns: kpiGrid(200), gap: "12px" }}>
        {[
          { l: "Off today", v: home.off_today?.name ?? "Nobody", s: home.off_today ? `Back ${formatDateUK(home.off_today.back)}` : "Everyone is in" },
          { l: "Next off", v: home.next_off?.name ?? "Nobody", s: home.next_off ? `From ${formatDateUK(home.next_off.start)}${home.next_off.status === "pending" ? ", waiting for approval" : ""}` : "Nothing booked" },
          { l: "Waiting for approval", v: String(home.pending.length), s: home.pending.length ? "See below" : "All dealt with" },
        ].map((k) => (
          <div key={k.l} style={{ ...cardStyle, padding: "14px 16px" }}>
            <div style={{ fontSize: "12px", color: COLOURS.SLATE }}>{k.l}</div>
            <div style={{ fontSize: "19px", fontWeight: 600, color: COLOURS.NAVY, margin: "2px 0" }}>{k.v}</div>
            <div style={{ fontSize: "12px", color: COLOURS.SLATE }}>{k.s}</div>
          </div>
        ))}
      </div>

      {/* ── Waiting for approval ── */}
      {home.pending.length > 0 && (
        <div style={{ ...cardStyle, padding: "16px", borderColor: COLOURS.AMBER }}>
          <SectionTitle title="Waiting for approval" style={{ marginTop: 0 }} />
          {home.pending.map((p) => (
            <div key={p.id} style={{ borderTop: `1px solid ${COLOURS.HAIRLINE}`, padding: "12px 0", display: "flex", flexWrap: "wrap", gap: "10px", alignItems: "center" }}>
              <div style={{ flex: "1 1 240px", minWidth: 0 }}>
                <div style={{ fontSize: "14px", fontWeight: 600, color: COLOURS.NAVY }}>{p.name}: {dayWord(p.days)}</div>
                <div style={{ fontSize: "13px", color: COLOURS.INK_700 }}>{formatDateUK(p.start)} to {formatDateUK(p.last)}, back {formatDateUK(p.back)}</div>
                <div style={{ fontSize: "12px", color: COLOURS.SLATE }}>Has {p.check.left}, would be {p.check.after}. Asked by {p.by}.{p.note ? ` ${p.note}` : ""}</div>
                {p.check.problem && <div style={{ fontSize: "12px", color: COLOURS.RED, marginTop: "3px" }}>{p.check.message}</div>}
              </div>
              {mgr && (
                <input aria-label={`Reason or note for ${p.name}`} placeholder={p.check.can_override ? "Reason to override (needed)" : "Note (optional)"} value={reasons[p.id] ?? ""}
                  onChange={(e) => setReasons({ ...reasons, [p.id]: e.target.value })} style={{ ...inputStyle, flex: "1 1 180px", width: "auto", marginTop: 0 }} />
              )}
              <div style={{ display: "flex", gap: "6px" }}>
                {mgr && <button disabled={busy} style={{ ...small, backgroundColor: COLOURS.GREEN }} onClick={() => post({ action: "decide", id: p.id, do: "approve", note: reasons[p.id] ?? "" }, `${p.name}'s days off are approved.`)}>{p.check.can_override ? "Override" : "Approve"}</button>}
                {mgr && <button disabled={busy} style={{ ...ghost, color: COLOURS.RED }} onClick={() => post({ action: "decide", id: p.id, do: "reject", note: reasons[p.id] ?? "" }, "Rejected. The days are free again.")}>Reject</button>}
                {!mgr && <button disabled={busy} style={ghost} onClick={async () => { if (await confirm(`Cancel ${p.name}'s request?`)) void post({ action: "decide", id: p.id, do: "cancel", note: "" }, "Request cancelled."); }}>Cancel request</button>}
              </div>
            </div>
          ))}
        </div>
      )}

      {/* ── Month ── */}
      <div style={{ ...cardStyle, padding: "16px", minWidth: 0 }}>
        <div style={{ display: "flex", flexWrap: "wrap", gap: "8px", alignItems: "center", marginBottom: "12px" }}>
          <button aria-label="Previous month" style={ghost} onClick={() => setMonth(home.prev)}>←</button>
          <span style={{ fontSize: "16px", fontWeight: 600, color: COLOURS.NAVY, minWidth: "76px", textAlign: "center" }}>{formatMonthUK(home.month)}</span>
          <button aria-label="Next month" style={ghost} onClick={() => setMonth(home.next)}>→</button>
          <span style={{ flex: 1 }} />
          <button style={ghost} onClick={() => printMonth(home)}>Print month</button>
          <button style={small} onClick={() => setBook({ staff: "", start: "", last: "", note: "", reason: "" })}>Add booking</button>
        </div>
        <div style={{ overflowX: "auto" }}>
          <table style={{ borderCollapse: "separate", borderSpacing: "2px", width: "100%", minWidth: "760px", tableLayout: "fixed" }}>
            <thead><tr>
              <th style={{ width: "112px" }} />
              {home.days.map((d) => <th key={d.n} style={{ fontSize: "10.5px", fontWeight: d.today ? 700 : 400, color: d.today ? COLOURS.BLUE : COLOURS.SLATE, padding: "2px 0", lineHeight: 1.25 }}>{d.w}<br />{d.n}</th>)}
            </tr></thead>
            <tbody>{home.staff.map((s) => (
              <tr key={s.id}>
                <td style={{ fontSize: "12px", color: COLOURS.NAVY, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{s.name}</td>
                {[...s.cells].map((c, i) => <td key={i} title={c === "L" ? "Approved" : c === "P" ? "Waiting for approval" : undefined}
                  style={{ height: "24px", borderRadius: "4px", fontSize: "10px", textAlign: "center", color: c === "P" ? COLOURS.AMBER : "#fff", fontWeight: 600,
                    background: c === "L" ? COLOURS.GREEN : c === "P" ? COLOURS.WARNING_SOFT : COLOURS.TRACK, border: c === "P" ? `1px dashed ${COLOURS.AMBER}` : "none", boxSizing: "border-box", padding: 0 }}>{c === "L" ? "L" : c === "P" ? "W" : ""}</td>)}
              </tr>))}</tbody>
          </table>
        </div>
        <div style={{ fontSize: "12px", color: COLOURS.SLATE, margin: "8px 0 14px" }}>L = approved leave. W = waiting for approval. The day after each person&apos;s last day off is kept free before the next person leaves.</div>

        <div style={{ overflowX: "auto" }}>
          <table style={{ borderCollapse: "collapse", width: "100%", minWidth: "760px" }}>
            <thead><tr>
              {["Name", "Previous", "Allowed", "Booked", "Balance", "Days left now", "Next can apply", ""].map((h, i) => <th key={i} style={{ ...tableHeaderStyle, textAlign: i > 0 && i < 6 ? "right" : "left" }}>{h}</th>)}
            </tr></thead>
            <tbody>{home.staff.map((s) => (
              <tr key={s.id}>
                <td style={tableCellStyle}><strong style={{ fontWeight: 600 }}>{s.name}</strong><div style={{ fontSize: "11.5px", color: COLOURS.SLATE }}>{s.designation}{s.code ? ` · HR ${s.code}` : ""}</div>
                  {!s.hr_active && <div style={{ fontSize: "11.5px", color: COLOURS.RED }}>No longer active in HR</div>}</td>
                {s.counted ? <><td style={num}>{s.m_prev}</td><td style={num}>{s.m_added}</td><td style={num}>{s.m_days}</td><td style={{ ...num, fontWeight: 600, color: s.m_close < 0 ? COLOURS.RED : COLOURS.NAVY }}>{s.m_close}</td></>
                  : <td colSpan={4} style={{ ...tableCellStyle, color: COLOURS.SLATE, textAlign: "center" }}>Before the opening balance ({formatDateUK(s.opening_date)})</td>}
                <td style={{ ...num, fontWeight: 600, color: s.left <= 0 ? COLOURS.RED : COLOURS.GREEN }}>{s.left}</td>
                <td style={tableCellStyle}>{s.can_apply ? "Now" : formatDateUK(s.next_apply)}</td>
                <td style={{ ...tableCellStyle, whiteSpace: "nowrap" }}>
                  <div style={{ display: "flex", gap: "5px", justifyContent: "flex-end" }}>
                    {mgr && <button style={ghost} onClick={() => setOpening({ p: s, balance: String(s.opening_balance), date: s.opening_date, reason: "" })}>Opening balance</button>}
                    {mgr && <button style={ghost} onClick={() => setLogin({ p: s, email: "", made: null })}>{s.has_login ? "Login" : "Create login"}</button>}
                    <button style={ghost} onClick={async () => {
                      setHist({ p: s, rows: null });
                      const r = await authFetch(`${API}?view=history&staff=${s.id}`).catch(() => null);
                      const b = await r?.json().catch(() => null);
                      setHist({ p: s, rows: (b?.data as Hist[]) ?? [] });
                    }}>History</button>
                  </div>
                </td>
              </tr>))}</tbody>
          </table>
        </div>
      </div>

      {/* ── Bookings this month ── */}
      <div style={{ ...cardStyle, padding: "16px" }}>
        <SectionTitle title={`Bookings in ${formatMonthUK(home.month)}`} style={{ marginTop: 0 }} />
        {home.bookings.length === 0 && <p style={{ fontSize: "13px", color: COLOURS.SLATE, margin: 0 }}>Nothing booked this month.</p>}
        {home.bookings.map((b) => {
          const st = STATUS[b.status];
          return (
            <div key={b.id} style={{ borderTop: `1px solid ${COLOURS.HAIRLINE}`, padding: "10px 0", display: "flex", flexWrap: "wrap", gap: "8px", alignItems: "center", fontSize: "13px" }}>
              <div style={{ flex: "1 1 260px", minWidth: 0 }}>
                <strong style={{ fontWeight: 600 }}>{b.name}</strong>: {formatDateUK(b.start)} to {formatDateUK(b.last)}, back {formatDateUK(b.back)} ({dayWord(b.days)})
                {(b.override || b.note) && <div style={{ fontSize: "12px", color: COLOURS.SLATE }}>{b.override ? `Override: ${b.override}` : b.note}</div>}
              </div>
              <span style={{ fontSize: "11.5px", fontWeight: 600, color: st.c, background: st.b, borderRadius: RADII.PILL, padding: "3px 10px" }}>{st.t}</span>
              {mgr && b.status === "approved" && <button disabled={busy} style={ghost} onClick={async () => {
                if (await confirm(`Cancel ${b.name}'s days off from ${formatDateUK(b.start)}? The ${dayWord(b.days)} go back to the balance.`)) void post({ action: "decide", id: b.id, do: "cancel", note: "" }, "Cancelled. The days are back in the balance.");
              }}>Cancel</button>}
            </div>);
        })}
      </div>

      {/* ── Add booking ── */}
      {book && (
        <Modal title="Add booking" onClose={() => setBook(null)}>
          <div style={{ display: "grid", gap: "12px" }}>
            <label style={labelStyle}>Who
              <select value={book.staff} onChange={(e) => setBook({ ...book, staff: e.target.value })} style={inputStyle}>
                <option value="">Choose…</option>
                {home.staff.map((s) => <option key={s.id} value={s.id}>{s.name} ({s.left} left)</option>)}
              </select></label>
            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "10px" }}>
              <div><span style={labelStyle}>First day off</span><DateInput value={book.start} onChange={(e) => setBook({ ...book, start: e.target.value })} style={inputStyle} /></div>
              <div><span style={labelStyle}>Last day off</span><DateInput value={book.last} onChange={(e) => setBook({ ...book, last: e.target.value })} style={inputStyle} /></div>
            </div>
            <div aria-live="polite">{check && (
              <div style={{ borderRadius: RADII.SM, padding: "10px 12px", fontSize: "13px", background: check.problem ? COLOURS.DANGER_SOFT : COLOURS.SUCCESS_SOFT, color: check.problem ? COLOURS.RED : COLOURS.GREEN }}>
                {check.problem ? check.message : `${dayWord(check.days)} off, back at work ${formatDateUK(check.back)}. Balance goes from ${check.left} to ${check.after}.`}
                {check.can_override && !mgr && " Akhlaq, Asad or Khuram can override this."}
              </div>)}</div>
            {check?.can_override && mgr && <label style={labelStyle}>Reason to override<input value={book.reason} onChange={(e) => setBook({ ...book, reason: e.target.value })} style={inputStyle} /></label>}
            <label style={labelStyle}>Note (optional)<input value={book.note} onChange={(e) => setBook({ ...book, note: e.target.value })} style={inputStyle} /></label>
            <button disabled={busy} style={{ ...primaryButtonStyle, padding: "11px" }} onClick={async () => {
              if (!book.staff || !book.start || !book.last) { show("Choose who, the first day off and the last day off.", "warning"); return; }
              const ok = await post({ action: "book", ...book }, mgr ? "Booked and approved." : "Sent for approval. The days are held.");
              if (ok) setBook(null);
            }}>{check?.can_override && mgr ? "Override and book" : mgr ? "Book and approve" : "Send for approval"}</button>
          </div>
        </Modal>)}

      {/* ── Opening balance ── */}
      {opening && (
        <Modal title={`Opening balance: ${opening.p.name}`} onClose={() => setOpening(null)}>
          <div style={{ display: "grid", gap: "12px" }}>
            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "10px" }}>
              <label style={labelStyle}>Days (minus if owed)<input inputMode="text" value={opening.balance} onChange={(e) => setOpening({ ...opening, balance: e.target.value })} style={inputStyle} /></label>
              <div><span style={labelStyle}>Effective from</span><DateInput value={opening.date} onChange={(e) => setOpening({ ...opening, date: e.target.value })} style={inputStyle} /></div>
            </div>
            <label style={labelStyle}>Reason<input value={opening.reason} onChange={(e) => setOpening({ ...opening, reason: e.target.value })} style={inputStyle} /></label>
            <p style={{ fontSize: "12px", color: COLOURS.SLATE, margin: 0 }}>Enter the balance before that month&apos;s 4 days are added. Everything from that date is recalculated, and the change is kept in History.</p>
            <button disabled={busy} style={{ ...primaryButtonStyle, padding: "11px" }} onClick={async () => {
              if (!/^-?\d{1,3}$/.test(opening.balance.trim())) { show("Enter whole days, for example 4 or -20.", "warning"); return; }
              if (!opening.date) { show("Enter the date.", "warning"); return; }
              const ok = await post({ action: "opening", staff: opening.p.id, balance: Number(opening.balance.trim()), date: opening.date, reason: opening.reason }, "Opening balance saved.");
              if (ok) setOpening(null);
            }}>Save</button>
          </div>
        </Modal>)}

      {/* ── Login ── */}
      {login && (
        <Modal title={`Login: ${login.p.name}`} onClose={() => setLogin(null)}>
          {login.made ? (
            <div style={{ display: "grid", gap: "10px", fontSize: "13px", color: COLOURS.INK_700 }}>
              <p style={{ margin: 0 }}>Give these to {login.p.name} now. The password is shown only once.</p>
              <div style={{ background: COLOURS.TRACK, borderRadius: RADII.SM, padding: "12px", lineHeight: 1.8 }}>Page: pulse.unze.co.uk<br />Email: <strong>{login.made.email}</strong><br />Password: <strong>{login.made.password}</strong></div>
              <p style={{ margin: 0 }}>They choose their own password the first time. With a Gmail address they can press the Google button instead and need no password.</p>
              <button style={{ ...primaryButtonStyle, padding: "11px" }} onClick={() => setLogin(null)}>Done</button>
            </div>
          ) : login.p.has_login ? (
            <div style={{ display: "grid", gap: "10px", fontSize: "13px", color: COLOURS.INK_700 }}>
              <p style={{ margin: 0 }}>Signs in as <strong>{login.p.login_email}</strong>. Opens the days-off page only.</p>
              <button disabled={busy} style={{ ...primaryButtonStyle, padding: "11px" }} onClick={async () => {
                const d = await post({ action: "login", do: "reset", staff: login.p.id }, "") as { email: string; password: string } | null;
                if (d) setLogin({ ...login, made: d });
              }}>Make a new temporary password</button>
              <button disabled={busy} style={{ ...ghost, color: COLOURS.RED, padding: "11px" }} onClick={async () => {
                if (!(await confirm(`Remove ${login.p.name}'s login? Their bookings and balance stay.`))) return;
                if (await post({ action: "login", do: "remove", staff: login.p.id }, "Login removed.")) setLogin(null);
              }}>Remove login</button>
            </div>
          ) : (
            <div style={{ display: "grid", gap: "12px" }}>
              <label style={labelStyle}>{login.p.name}&apos;s real email address<input type="email" autoComplete="off" value={login.email} onChange={(e) => setLogin({ ...login, email: e.target.value })} style={inputStyle} /></label>
              <p style={{ fontSize: "12px", color: COLOURS.SLATE, margin: 0 }}>Check it with them first. Most addresses in HR look made up and could belong to a stranger. Nothing is emailed: you get a temporary password to hand over.</p>
              <button disabled={busy} style={{ ...primaryButtonStyle, padding: "11px" }} onClick={async () => {
                const d = await post({ action: "login", do: "create", staff: login.p.id, email: login.email }, "") as { email: string; password: string } | null;
                if (d) setLogin({ ...login, made: d });
              }}>Create login</button>
            </div>)}
        </Modal>)}

      {/* ── History ── */}
      {hist && (
        <Modal title={`History: ${hist.p.name}`} onClose={() => setHist(null)}>
          {!hist.rows ? <SkeletonRows count={3} /> : hist.rows.length === 0 ? <p style={{ fontSize: "13px", color: COLOURS.SLATE }}>Nothing yet.</p> : hist.rows.map((h, i) => (
            <div key={i} style={{ borderTop: `1px solid ${COLOURS.HAIRLINE}`, padding: "9px 0", fontSize: "13px", color: COLOURS.INK_700 }}>
              <strong style={{ fontWeight: 600, textTransform: "capitalize" }}>{h.action}</strong>: {h.detail}
              <div style={{ fontSize: "12px", color: COLOURS.SLATE }}>{h.by}, {formatDateTimeUK(h.at)}</div>
            </div>))}
        </Modal>)}
    </div>
  );
}
