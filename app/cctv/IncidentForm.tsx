"use client";
import { useEffect, useState } from "react";
import DateInput from "../lib/DateInput";
import { todayPakistanISO } from "../lib/dateUtils";
import { Btn, CATEGORIES, Field, LinksInput, SEVERITIES, card, cctvGet, cctvPost, errText, field, h3, muted, type Site, type Toast } from "./shared";

const nowPk = () => new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Karachi", hour: "2-digit", minute: "2-digit" }).format(new Date());

export default function IncidentForm({ sites, initialSite, toast, onDone, onCancel }: { sites: Site[]; initialSite?: string; toast: Toast; onDone: () => void; onCancel: () => void }) {
  const [site, setSite] = useState(initialSite || (sites.length === 1 ? sites[0].id : ""));
  const [cams, setCams] = useState<{ id: string; no: number; name: string | null }[]>([]);
  const [f, setF] = useState({ camera: "", category: "", severity: "", details: "", action_taken: "", date: todayPakistanISO(), time: nowPk() });
  const [links, setLinks] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF((v) => ({ ...v, [k]: e.target.value }));

  useEffect(() => {
    setCams([]);
    if (!site) return;
    let on = true;
    cctvGet<{ cameras: { id: string; no: number; name: string | null }[] }>("form", { site }).then((d) => { if (on) setCams(d.cameras); }).catch(() => { /* camera is optional */ });
    return () => { on = false; };
  }, [site]);

  async function save() {
    if (!site) return toast("Choose the location", "error");
    setBusy(true);
    try {
      const r = await cctvPost<{ no: number }>("report_incident", { site, ...f, links });
      toast(`Incident ${r.no} reported.`, "success");
      onDone();
    } catch (e) { toast(errText(e), "error"); } finally { setBusy(false); }
  }

  return (
    <div style={{ ...card, display: "grid", gap: 14 }}>
      <h3 style={{ ...h3, margin: 0 }}>Report an incident</h3>
      <div style={{ display: "grid", gap: 14, gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 220px), 1fr))" }}>
        <Field label="Location"><select value={site} onChange={(e) => { setSite(e.target.value); setF((v) => ({ ...v, camera: "" })); }} style={field}><option value="">Choose</option>{sites.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</select></Field>
        <Field label="What kind"><select value={f.category} onChange={set("category")} style={field}><option value="">Choose</option>{CATEGORIES.map((c) => <option key={c}>{c}</option>)}</select></Field>
        <Field label="How serious"><select value={f.severity} onChange={set("severity")} style={field}><option value="">Choose</option>{SEVERITIES.map((c) => <option key={c}>{c}</option>)}</select></Field>
        <Field label="Camera (optional)"><select value={f.camera} onChange={set("camera")} style={field}><option value="">Not one camera</option>{cams.map((c) => <option key={c.id} value={c.id}>CAM {c.no} {c.name ?? ""}</option>)}</select></Field>
        <Field label="Date"><DateInput value={f.date} onChange={set("date")} max={todayPakistanISO()} style={field} /></Field>
        <Field label="Time"><input type="time" value={f.time} onChange={set("time")} style={field} /></Field>
      </div>
      <Field label="What happened"><textarea value={f.details} onChange={set("details")} rows={3} style={field} /></Field>
      <Field label="What was done (optional)"><textarea value={f.action_taken} onChange={set("action_taken")} rows={2} style={field} /></Field>
      <Field label="Photos in Folder-it (optional)"><LinksInput value={links} onChange={setLinks} /></Field>
      <div style={muted}>High and Critical incidents are emailed at once. Low and Medium go in the 9am summary.</div>
      <div style={{ display: "flex", gap: 10, flexWrap: "wrap" }}><Btn tone="dark" onClick={save} disabled={busy}>{busy ? "Saving…" : "Report incident"}</Btn><Btn onClick={onCancel}>Cancel</Btn></div>
    </div>
  );
}
