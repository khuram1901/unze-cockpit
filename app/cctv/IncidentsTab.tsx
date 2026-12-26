"use client";
import { useState } from "react";
import DateInput from "../lib/DateInput";
import { COLOURS, ErrorBanner } from "../lib/SharedUI";
import { formatDateTimeUK, formatDateUK } from "../lib/dateUtils";
import IncidentForm from "./IncidentForm";
import { Btn, Empty, Field, Loading, PhotoLinks, Pills, Tag, card, cctvPost, errText, field, muted, severityTone, useCctv, type Site, type Toast } from "./shared";

type Incident = { id: string; no: number; site: string; camera: string | null; category: string; severity: string; details: string; action_taken: string | null; links: string[]; occurred_at: string; reported_by: string; times_seen: number; last_seen_at: string; status: string; responsible: string | null; target_date: string | null; resolution_note: string | null; resolved_at: string | null; resolved_by: string | null };

export default function IncidentsTab({ toast }: { toast: Toast }) {
  const [status, setStatus] = useState("active");
  const [adding, setAdding] = useState(false);
  const { data, err, reload } = useCctv<{ total: number; rows: Incident[] }>("incidents", `status=${status}`);
  const home = useCctv<{ sites: Site[] }>("home");
  return (
    <div style={{ display: "grid", gap: 12 }}>
      <div style={{ display: "flex", justifyContent: "space-between", gap: 10, flexWrap: "wrap" }}>
        <Pills options={[["active", "Open"], ["Resolved", "Resolved"], ["all", "All"]]} value={status} onChange={setStatus} />
        {!adding && home.data && <Btn small tone="dark" onClick={() => setAdding(true)}>Report an incident</Btn>}
      </div>
      {adding && home.data && <IncidentForm sites={home.data.sites} toast={toast} onDone={() => { setAdding(false); reload(); }} onCancel={() => setAdding(false)} />}
      {err ? <ErrorBanner message={err} onRetry={reload} /> : !data ? <Loading /> : data.rows.length === 0 ? <Empty text="No incidents here." /> : (
        <>
          {data.rows.map((i) => <IncidentCard key={i.id} i={i} toast={toast} onDone={reload} />)}
          {data.total > data.rows.length && <div style={muted}>Showing the latest {data.rows.length} of {data.total}.</div>}
        </>
      )}
    </div>
  );
}

function IncidentCard({ i, toast, onDone }: { i: Incident; toast: Toast; onDone: () => void }) {
  const [open, setOpen] = useState(false);
  const [f, setF] = useState({ status: i.status === "Pending" ? "In Progress" : i.status, responsible: i.responsible ?? "", target_date: i.target_date ?? "", note: "" });
  const [busy, setBusy] = useState(false);
  async function save() {
    setBusy(true);
    try { await cctvPost("incident", f, i.id); toast("Incident updated.", "success"); setOpen(false); onDone(); } catch (e) { toast(errText(e), "error"); } finally { setBusy(false); }
  }
  return (
    <div style={{ ...card, display: "grid", gap: 10 }}>
      <div style={{ display: "flex", justifyContent: "space-between", gap: 10, flexWrap: "wrap", alignItems: "center" }}>
        <div style={{ fontSize: 15, color: COLOURS.NAVY, minWidth: 0 }}><b>{i.site}</b>, {i.category}{i.camera && `, ${i.camera}`}</div>
        <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}><Tag text={i.severity} tone={severityTone(i.severity)} /><Tag text={i.status} tone={i.status === "Resolved" ? "good" : i.status === "In Progress" ? "info" : "warn"} /></div>
      </div>
      <div style={{ fontSize: 14, color: COLOURS.INK_700, lineHeight: 1.5 }}>{i.details}</div>
      {i.action_taken && <div style={{ fontSize: 14, color: COLOURS.INK_700 }}>Done: {i.action_taken}</div>}
      <div style={muted}>Incident {i.no}, {formatDateTimeUK(i.occurred_at)}, reported by {i.reported_by}{i.times_seen > 1 && `. Seen ${i.times_seen} times, last ${formatDateTimeUK(i.last_seen_at)}`}{i.responsible && `. With ${i.responsible}`}{i.target_date && `, due ${formatDateUK(i.target_date)}`}</div>
      {i.resolution_note && <div style={{ fontSize: 14, color: COLOURS.INK_700 }}>{i.resolved_by ? `Resolved by ${i.resolved_by}: ` : "Note: "}{i.resolution_note}</div>}
      <PhotoLinks links={i.links} />
      {i.status !== "Resolved" && !open && <div><Btn small onClick={() => setOpen(true)}>Update</Btn></div>}
      {open && (
        <div style={{ display: "grid", gap: 12 }}>
          <div style={{ display: "grid", gap: 12, gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 190px), 1fr))" }}>
            <Field label="Status"><select value={f.status} onChange={(e) => setF({ ...f, status: e.target.value })} style={field}>{["Pending", "In Progress", "Resolved"].map((s) => <option key={s}>{s}</option>)}</select></Field>
            <Field label="Who is responsible"><input value={f.responsible} onChange={(e) => setF({ ...f, responsible: e.target.value })} style={field} /></Field>
            <Field label="Target date"><DateInput value={f.target_date} onChange={(e) => setF({ ...f, target_date: e.target.value })} style={field} /></Field>
          </div>
          <Field label={f.status === "Resolved" ? "How was it resolved" : "Note (optional)"}><textarea rows={2} value={f.note} onChange={(e) => setF({ ...f, note: e.target.value })} style={field} /></Field>
          <div style={{ display: "flex", gap: 8 }}><Btn small tone="dark" disabled={busy} onClick={save}>Save</Btn><Btn small onClick={() => setOpen(false)}>Cancel</Btn></div>
        </div>
      )}
    </div>
  );
}
