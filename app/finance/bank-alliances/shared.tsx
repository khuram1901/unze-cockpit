"use client";
// Shared helpers for the Bank Alliances page. Display only — every number shown
// here arrives already calculated by Postgres (ba_* functions).
import React from "react";
import { authFetch } from "../../lib/supabase";
import { COLOURS, RADII, cardStyle, tableHeaderStyle, tableCellStyle } from "../../lib/SharedUI";

export const API = "/api/finance/bank-alliances";

export function pkr(n: number | null | undefined): string {
  const v = Number(n ?? 0);
  return "PKR " + v.toLocaleString("en-GB", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}
export function int(n: number | null | undefined): string { return Number(n ?? 0).toLocaleString("en-GB"); }
export function pct(n: number | null | undefined, d = 0): string { return `${Number(n ?? 0).toLocaleString("en-GB", { maximumFractionDigits: d })}%`; }
export function monthLabel(m: string): string {
  const d = new Date(m + "T00:00:00Z");
  return d.toLocaleString("en-GB", { month: "long", year: "numeric", timeZone: "UTC" });
}
export const GROUP_LABEL: Record<string, string> = { BARANH: "Baranh", JHANG: "K&K Jhang", HD: "Haute Dolci", ELYSIAN: "Elysian Sweets" };

export async function getJson<T = unknown>(view: string, params: Record<string, string> = {}): Promise<{ data: T; canManage: boolean; isAdmin?: boolean }> {
  const qs = new URLSearchParams({ view, ...params }).toString();
  const res = await authFetch(`${API}?${qs}`);
  const j = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(j.error || `Request failed (${res.status})`);
  return j;
}
export async function postAction<T = unknown>(action: string, body: Record<string, unknown> = {}): Promise<T> {
  const res = await authFetch(API, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action, ...body }) });
  const j = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(j.error || `Request failed (${res.status})`);
  return j.data as T;
}

export const CLAIM_STATUS: Record<string, { label: string; fg: string; bg: string }> = {
  draft:     { label: "Draft",        fg: COLOURS.SLATE, bg: COLOURS.TRACK },
  sent:      { label: "Sent",         fg: COLOURS.BLUE,  bg: COLOURS.INFO_SOFT },
  part_paid: { label: "Part paid",    fg: COLOURS.AMBER, bg: COLOURS.WARNING_SOFT },
  paid:      { label: "Paid",         fg: COLOURS.GREEN, bg: COLOURS.SUCCESS_SOFT },
  cancelled: { label: "Cancelled",    fg: COLOURS.SLATE, bg: COLOURS.TRACK },
};

export function Chip({ text, fg, bg }: { text: string; fg: string; bg: string }) {
  return <span style={{ display: "inline-block", padding: "2px 10px", borderRadius: RADII.PILL, fontSize: 11.5, fontWeight: 600, color: fg, background: bg, whiteSpace: "nowrap" }}>{text}</span>;
}
export function StatusChip({ status, overdue }: { status: string; overdue?: boolean }) {
  if (overdue) return <Chip text="Overdue" fg={COLOURS.RED} bg={COLOURS.DANGER_SOFT} />;
  const s = CLAIM_STATUS[status] ?? CLAIM_STATUS.draft;
  return <Chip text={s.label} fg={s.fg} bg={s.bg} />;
}

export function Kpi({ label, value, sub, tone }: { label: string; value: string; sub?: string; tone?: "good" | "warn" | "bad" }) {
  const col = tone === "good" ? COLOURS.GREEN : tone === "warn" ? COLOURS.AMBER : tone === "bad" ? COLOURS.RED : COLOURS.NAVY;
  return (
    <div style={{ ...cardStyle, padding: "14px 16px", minWidth: 0 }}>
      <div style={{ fontSize: 10.5, fontWeight: 500, letterSpacing: "0.06em", textTransform: "uppercase", color: COLOURS.SLATE }}>{label}</div>
      <div style={{ fontSize: 20, fontWeight: 600, color: col, marginTop: 4, fontVariantNumeric: "tabular-nums", wordBreak: "break-word" }}>{value}</div>
      {sub && <div style={{ fontSize: 12, color: COLOURS.SLATE, marginTop: 2 }}>{sub}</div>}
    </div>
  );
}

export function Panel({ title, right, children, tone }: { title?: string; right?: React.ReactNode; children: React.ReactNode; tone?: "warn" | "bad" }) {
  const border = tone === "bad" ? COLOURS.RED : tone === "warn" ? COLOURS.AMBER : COLOURS.HAIRLINE;
  const bg = tone === "bad" ? COLOURS.DANGER_SOFT : tone === "warn" ? COLOURS.WARNING_SOFT : COLOURS.CARD;
  return (
    <section style={{ ...cardStyle, padding: 16, marginBottom: 16, background: bg, border: `1px solid ${border}`, minWidth: 0 }}>
      {(title || right) && (
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8, flexWrap: "wrap", marginBottom: 10 }}>
          {title && <h3 style={{ margin: 0, fontSize: 15, fontWeight: 600, color: COLOURS.NAVY }}>{title}</h3>}
          {right}
        </div>
      )}
      {children}
    </section>
  );
}

/** Scrolls sideways on phones instead of squashing the table. */
export function Scroll({ children }: { children: React.ReactNode }) {
  return <div style={{ overflowX: "auto", WebkitOverflowScrolling: "touch", maxWidth: "100%" }}>{children}</div>;
}

export function Table({ head, rows, right = [], empty = "Nothing to show." }: {
  head: string[]; rows: React.ReactNode[][]; right?: number[]; empty?: string;
}) {
  if (!rows.length) return <p style={{ margin: 0, fontSize: 13, color: COLOURS.SLATE }}>{empty}</p>;
  return (
    <Scroll>
      <table style={{ width: "100%", borderCollapse: "collapse", minWidth: 480 }}>
        <thead>
          <tr>{head.map((h, i) => <th key={i} style={{ ...tableHeaderStyle, padding: "8px 10px", textAlign: right.includes(i) ? "right" : "left", whiteSpace: "nowrap" }}>{h}</th>)}</tr>
        </thead>
        <tbody>
          {rows.map((r, ri) => (
            <tr key={ri}>{r.map((c, ci) => <td key={ci} style={{ ...tableCellStyle, padding: "8px 10px", textAlign: right.includes(ci) ? "right" : "left" }}>{c}</td>)}</tr>
          ))}
        </tbody>
      </table>
    </Scroll>
  );
}

export function Btn({ children, onClick, kind = "primary", disabled, small }: {
  children: React.ReactNode; onClick?: () => void; kind?: "primary" | "ghost" | "danger"; disabled?: boolean; small?: boolean;
}) {
  const base: React.CSSProperties = {
    borderRadius: RADII.PILL, fontSize: small ? 12 : 13, fontWeight: 500, padding: small ? "5px 12px" : "8px 18px",
    cursor: disabled ? "not-allowed" : "pointer", opacity: disabled ? 0.55 : 1, fontFamily: "var(--font-sans, Inter, sans-serif)", whiteSpace: "nowrap",
  };
  const look: React.CSSProperties =
    kind === "primary" ? { background: COLOURS.NAVY, color: "white", border: "none" }
    : kind === "danger" ? { background: COLOURS.CARD, color: COLOURS.RED, border: `1px solid ${COLOURS.RED}` }
    : { background: COLOURS.CARD, color: COLOURS.NAVY, border: `1px solid ${COLOURS.HAIRLINE}` };
  return <button type="button" onClick={onClick} disabled={disabled} style={{ ...base, ...look }}>{children}</button>;
}

export function Modal({ title, onClose, children }: { title: string; onClose: () => void; children: React.ReactNode }) {
  return (
    <div onClick={onClose} style={{ position: "fixed", inset: 0, zIndex: 9990, background: "rgba(15,23,32,0.4)", display: "flex", alignItems: "center", justifyContent: "center", padding: 12 }}>
      <div onClick={(e) => e.stopPropagation()} style={{ background: COLOURS.CARD, borderRadius: RADII.CARD, padding: 20, width: "100%", maxWidth: 520, maxHeight: "92vh", overflowY: "auto", boxSizing: "border-box" }}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 12 }}>
          <h3 style={{ margin: 0, fontSize: 16, fontWeight: 600, color: COLOURS.NAVY }}>{title}</h3>
          <button type="button" onClick={onClose} aria-label="Close" style={{ background: "none", border: "none", fontSize: 20, cursor: "pointer", color: COLOURS.SLATE }}>×</button>
        </div>
        {children}
      </div>
    </div>
  );
}

export async function downloadClaim(claimId: string, fallbackName: string, letter = false): Promise<void> {
  const res = await authFetch(`${API}/export?claim=${encodeURIComponent(claimId)}${letter ? "&letter=1" : ""}`);
  if (!res.ok) { const j = await res.json().catch(() => ({})); throw new Error(j.error || "Download failed"); }
  const cd = res.headers.get("content-disposition") ?? "";
  const name = cd.match(/filename="([^"]+)"/)?.[1] ?? fallbackName;
  const url = URL.createObjectURL(await res.blob());
  const a = document.createElement("a");
  a.href = url; a.download = name; document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}

// ── Types returned by the ba_* functions ─────────────────────────────────────
export type BankRow = {
  bank_id: string; name: string; short_name: string; swipes: number; bill: number; discount: number; bank_owes: number; we_carry: number;
  paid_total: number;
  claims: { claim_id: string; claim_no: string; group_code: string | null; group_label: string | null; status: string; total: number; paid: number; sent_at: string | null }[];
};
export type Overview = {
  month: string;
  confirmed: { by: string; at: string } | null;
  uploads: { id: string; source: string; period_from: string; period_to: string; rows: number; file: string; uploaded_by: string; uploaded_at: string }[];
  banks: BankRow[];
  totals: { swipes: number; bill: number; discount: number; bank_owes: number; we_carry: number; paid: number };
  issues: { status: string; swipes: number; discount: number }[];
  funnel: Record<string, { swipes: number; bill: number }>;
};
export type ClaimRow = {
  id: string; claim_no: string; month: string; bank_short: string; bank_name: string; group_code: string | null; group_label: string | null; status: string; line_count: number;
  discount_total: number; bank_total: number; our_total: number; paid_total: number; balance: number;
  generated_at: string; sent_at: string | null; sent_to: string[] | null; last_reminder_at: string | null; days_since_sent: number | null; overdue: boolean;
};
export type Contact = { id: string; bank_id: string; name: string; email: string; role: string | null; is_primary: boolean };
export type Bank = { id: string; name: string; short_name: string; offer_code: string; active: boolean };
export type Rule = {
  id: string; bank_id: string; bank_short: string; group_code: string | null; mid: string | null; bin_prefix: string | null;
  bank_share_pct: number; effective_from: string; effective_to: string | null; note: string | null; created_by: string | null;
};
export type Config = { groups: { code: string; label: string }[]; branches: { id: string; name: string; group_code: string; mids: string[] }[]; banks: Bank[]; rules: Rule[]; contacts: Contact[]; claimed_months?: string[] };
