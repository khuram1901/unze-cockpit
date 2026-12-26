"use client";
// Shared pieces for the CCTV pages. Display only: every figure arrives worked out by Postgres (cctv_* functions).
import React, { useCallback, useEffect, useState } from "react";
import { authFetch } from "../lib/supabase";
import { COLOURS, RADII, cardStyle } from "../lib/SharedUI";

export type Toast = (message: string, type?: "success" | "error" | "info" | "warning") => void;
export type Site = { id: string; name: string };

async function read<T>(res: Response): Promise<T> {
  const j = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(j.error || "Something went wrong. Please try again.");
  return j.data as T;
}
export async function cctvGet<T>(view: string, params: Record<string, string> = {}): Promise<T> {
  return read<T>(await authFetch(`/api/cctv?${new URLSearchParams({ view, ...params })}`));
}
export async function cctvPost<T = { ok: boolean }>(action: string, payload: Record<string, unknown>, id?: string): Promise<T> {
  return read<T>(await authFetch("/api/cctv", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action, id, payload }) }));
}
export const errText = (e: unknown) => (e instanceof Error ? e.message : "Something went wrong. Please try again.");

/** Load one view, with reload and error. `key` is the query string, so a changed filter reloads by itself. */
export function useCctv<T>(view: string, key = ""): { data: T | null; err: string; reload: () => void } {
  const [data, setData] = useState<T | null>(null);
  const [err, setErr] = useState("");
  const [tick, setTick] = useState(0);
  useEffect(() => {
    let on = true;
    setErr("");
    cctvGet<T>(view, Object.fromEntries(new URLSearchParams(key)))
      .then((d) => { if (on) setData(d); })
      .catch((e) => { if (on) setErr(errText(e)); });
    return () => { on = false; };
  }, [view, key, tick]);
  return { data, err, reload: useCallback(() => setTick((t) => t + 1), []) };
}

export const CATEGORIES = ["Theft or intrusion", "Unauthorised entry", "Bags not checked", "Material taken without issuance", "Guard absent or no rounds",
  "In-charge absent", "Attendance", "SOP breach", "Exit blocked", "UPS or power", "Internet down", "Machinery or pole damage", "Other"];
export const SEVERITIES = ["Low", "Medium", "High", "Critical"];
export const CAMERA_FAULTS = ["Not working", "Not recording", "Bad angle or view", "Wrong time or date"];
export const SITE_FAULTS = ["Whole site offline", "Recorder (DVR/NVR) failure"];

/** "CAM 4 Gate: not working", or just "whole site offline". */
export const what = (f: { camera: string; type: string }) => (f.camera === "Whole site" ? "" : `${f.camera}: `) + f.type.replace(/^[A-Z]/, (c) => c.toLowerCase());

export function age(hours: number): string {
  if (hours < 1) return "under 1 hour";
  if (hours < 48) return `${Math.round(hours)} hour${Math.round(hours) === 1 ? "" : "s"}`;
  return `${Math.round(hours / 24)} days`;
}

export const field: React.CSSProperties = {
  width: "100%", boxSizing: "border-box", minHeight: 44, padding: "10px 12px", borderRadius: RADII.SM, border: `1px solid ${COLOURS.INK_300}`,
  fontSize: 16, fontFamily: "inherit", background: COLOURS.CARD, color: COLOURS.NAVY,
};
export const card: React.CSSProperties = { ...cardStyle, padding: 16, minWidth: 0 };
export const h3: React.CSSProperties = { fontSize: 15, fontWeight: 600, color: COLOURS.NAVY, margin: "0 0 12px" };
export const muted: React.CSSProperties = { fontSize: 13, color: COLOURS.SLATE, lineHeight: 1.5 };

export function Btn({ children, onClick, tone = "plain", disabled, full, small }: {
  children: React.ReactNode; onClick: () => void; tone?: "plain" | "dark" | "good" | "bad"; disabled?: boolean; full?: boolean; small?: boolean;
}) {
  const bg = tone === "dark" ? COLOURS.NAVY : tone === "good" ? COLOURS.GREEN : tone === "bad" ? COLOURS.RED : COLOURS.CARD;
  return (
    <button type="button" onClick={onClick} disabled={disabled} style={{
      minHeight: small ? 36 : 44, padding: small ? "6px 14px" : "10px 18px", width: full ? "100%" : undefined, whiteSpace: small ? "nowrap" : undefined, flexShrink: small ? 0 : undefined, borderRadius: RADII.SM, fontSize: small ? 13 : 14, fontWeight: 600, fontFamily: "inherit",
      cursor: disabled ? "default" : "pointer", opacity: disabled ? 0.55 : 1, background: bg, color: tone === "plain" ? COLOURS.NAVY : "white",
      border: `1px solid ${tone === "plain" ? COLOURS.INK_300 : bg}`,
    }}>{children}</button>
  );
}

export function Tag({ text, tone }: { text: string; tone: "good" | "warn" | "bad" | "info" | "plain" }) {
  const [fg, bg] = { good: [COLOURS.GREEN, COLOURS.SUCCESS_SOFT], warn: [COLOURS.AMBER, COLOURS.WARNING_SOFT], bad: [COLOURS.RED, COLOURS.DANGER_SOFT],
    info: [COLOURS.BLUE, COLOURS.INFO_SOFT], plain: [COLOURS.INK_700, COLOURS.TRACK] }[tone];
  return <span style={{ display: "inline-block", padding: "3px 10px", borderRadius: RADII.PILL, fontSize: 12, fontWeight: 600, color: fg, background: bg, whiteSpace: "nowrap" }}>{text}</span>;
}
export const severityTone = (s: string) => (s === "Critical" || s === "High" ? "bad" : s === "Medium" ? "warn" : "plain") as "bad" | "warn" | "plain";

export function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return <label style={{ display: "block", fontSize: 13, fontWeight: 600, color: COLOURS.INK_700 }}>{label}<div style={{ marginTop: 6, fontWeight: 400 }}>{children}</div></label>;
}

/** One or more Folder-it links. */
export function LinksInput({ value, onChange }: { value: string[]; onChange: (v: string[]) => void }) {
  const rows = value.length ? value : [""];
  return (
    <div style={{ display: "grid", gap: 8 }}>
      {rows.map((v, i) => (
        <input key={i} type="url" inputMode="url" value={v} placeholder="Paste a Folder-it link" aria-label={`Photo link ${i + 1}`}
          onChange={(e) => onChange(rows.map((r, n) => (n === i ? e.target.value : r)))} style={field} />
      ))}
      {rows.length < 10 && rows[rows.length - 1].trim() !== "" && <div><Btn small onClick={() => onChange([...rows, ""])}>Add another link</Btn></div>}
    </div>
  );
}
export function PhotoLinks({ links }: { links: string[] }) {
  if (!links?.length) return null;
  return (
    <span style={{ display: "inline-flex", gap: 12, flexWrap: "wrap" }}>
      {links.map((l, i) => <a key={l} href={l} target="_blank" rel="noopener noreferrer" style={{ color: COLOURS.BLUE, fontSize: 13, fontWeight: 600 }}>Photo {links.length > 1 ? i + 1 : ""}</a>)}
    </span>
  );
}

export function Pills({ options, value, onChange }: { options: [string, string][]; value: string; onChange: (v: string) => void }) {
  return (
    <div style={{ display: "flex", gap: 6, overflowX: "auto", maxWidth: "100%", paddingBottom: 2 }}>
      {options.map(([k, label]) => (
        <button key={k} type="button" onClick={() => onChange(k)} aria-pressed={value === k} style={{
          padding: "8px 14px", minHeight: 38, borderRadius: RADII.PILL, fontSize: 13, fontWeight: 500, cursor: "pointer", whiteSpace: "nowrap", fontFamily: "inherit",
          border: `1px solid ${value === k ? COLOURS.NAVY : COLOURS.HAIRLINE}`, background: value === k ? COLOURS.NAVY : COLOURS.CARD, color: value === k ? "white" : COLOURS.NAVY,
        }}>{label}</button>
      ))}
    </div>
  );
}

export function SiteSelect({ sites, value, onChange }: { sites: Site[]; value: string; onChange: (v: string) => void }) {
  return (
    <select value={value} onChange={(e) => onChange(e.target.value)} aria-label="Location" style={{ ...field, width: "auto", maxWidth: "100%", fontSize: 14, minHeight: 38, padding: "6px 12px" }}>
      <option value="">All locations</option>
      {sites.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
    </select>
  );
}

export function Empty({ text }: { text: string }) {
  return <div style={{ ...card, border: `1px dashed ${COLOURS.INK_300}`, fontSize: 14, color: COLOURS.INK_700 }}>{text}</div>;
}
export function Loading() { return <p style={muted}>Loading…</p>; }

export function Bar({ label, value, pct, tone = COLOURS.AMBER, tag }: { label: string; value: string; pct: number; tone?: string; tag?: React.ReactNode }) {
  return (
    <div style={{ display: "grid", gap: 6 }}>
      <div style={{ display: "flex", justifyContent: "space-between", gap: 10, fontSize: 14, color: COLOURS.NAVY }}>
        <span style={{ minWidth: 0 }}>{label} {tag}</span><span style={{ fontWeight: 600, whiteSpace: "nowrap" }}>{value}</span>
      </div>
      <div style={{ height: 8, borderRadius: 4, background: COLOURS.TRACK }}><div style={{ height: 8, borderRadius: 4, width: `${Math.max(2, pct)}%`, background: tone }} /></div>
    </div>
  );
}
