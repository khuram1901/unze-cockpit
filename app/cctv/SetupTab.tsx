"use client";
import { useEffect, useState } from "react";
import { COLOURS, ErrorBanner } from "../lib/SharedUI";
import { Btn, Field, Loading, card, cctvPost, errText, field, h3, muted, useCctv, type Toast } from "./shared";

type Cam = { id: string; no: number; name: string | null; active: boolean };
type Settings = Record<"morning_start" | "evening_start", string> & Record<"step1_hours" | "step2_hours" | "step3_hours" | "step4_hours" | "repeat_faults" | "repeat_days", number>;
type Setup = { settings: Settings; sites: { id: string; name: string; cameras: Cam[] }[]; available: { id: string; name: string }[]; told: { group: string; first: string | null; site_head: string | null; ceo: string | null; incident: string | null }[] };
const GROUP: Record<string, string> = { office: "Head Office", plant: "Plants and Meter Factory", restaurant: "Restaurants", retail: "Retail stores" };

export default function SetupTab({ toast }: { toast: Toast }) {
  const { data, err, reload } = useCctv<Setup>("setup");
  const [open, setOpen] = useState("");
  const [s, setS] = useState<Settings | null>(null);
  const [add, setAdd] = useState({ location: "", cameras: "" });
  const [busy, setBusy] = useState(false);
  useEffect(() => { if (data) setS(data.settings); }, [data]);
  if (err) return <ErrorBanner message={err} onRetry={reload} />;
  if (!data || !s) return <Loading />;
  async function save(payload: Record<string, unknown>, done: string) {
    setBusy(true);
    try { await cctvPost("setup", payload); toast(done, "success"); reload(); return true; } catch (e) { toast(errText(e), "error"); return false; } finally { setBusy(false); }
  }
  const num = (k: keyof Settings, label: string) => <Field label={label}><input type="number" min={1} value={s[k]} onChange={(e) => setS({ ...s, [k]: Number(e.target.value) })} style={field} /></Field>;
  return (
    <div style={{ display: "grid", gap: 14 }}>
      <div style={{ ...card, display: "grid", gap: 10 }}>
        <h3 style={{ ...h3, margin: 0 }}>Camera names</h3>
        {data.sites.map((x) => (
          <div key={x.id} style={{ borderTop: `1px solid ${COLOURS.HAIRLINE}`, paddingTop: 10 }}>
            <button type="button" onClick={() => setOpen(open === x.id ? "" : x.id)} aria-expanded={open === x.id} style={{ width: "100%", minHeight: 44, display: "flex", justifyContent: "space-between", alignItems: "center", background: "none", border: "none", cursor: "pointer", fontFamily: "inherit", fontSize: 15, fontWeight: 600, color: COLOURS.NAVY, padding: 0 }}>
              <span>{x.name}</span><span style={muted}>{x.cameras.length} cameras {open === x.id ? "▲" : "▼"}</span>
            </button>
            {open === x.id && (
              <div style={{ display: "grid", gap: 8, paddingTop: 8 }}>
                {x.cameras.map((c) => <CamRow key={c.id} c={c} busy={busy} save={save} />)}
                <div><Btn small disabled={busy} onClick={() => save({ action: "add_camera", site: x.id }, "Camera added.")}>Add a camera</Btn></div>
              </div>
            )}
          </div>
        ))}
      </div>

      {data.available.length > 0 && (
        <div style={{ ...card, display: "flex", gap: 12, flexWrap: "wrap", alignItems: "flex-end" }}>
          <h3 style={{ ...h3, margin: 0, width: "100%" }}>Add a location</h3>
          <div style={{ flex: "1 1 220px" }}><Field label="Location"><select value={add.location} onChange={(e) => setAdd({ ...add, location: e.target.value })} style={field}><option value="">Choose</option>{data.available.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}</select></Field></div>
          <div style={{ width: 130 }}><Field label="Cameras"><input type="number" min={1} value={add.cameras} onChange={(e) => setAdd({ ...add, cameras: e.target.value })} style={field} /></Field></div>
          <Btn tone="dark" disabled={busy || !add.location || !add.cameras} onClick={async () => { if (await save({ action: "add_site", ...add }, "Location added. Its cameras are CAM 1, CAM 2 and so on.")) setAdd({ location: "", cameras: "" }); }}>Add</Btn>
        </div>
      )}

      <div style={{ ...card, display: "grid", gap: 14 }}>
        <h3 style={{ ...h3, margin: 0 }}>Shifts and escalation</h3>
        <div style={{ display: "grid", gap: 12, gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 170px), 1fr))" }}>
          <Field label="Morning shift starts"><input type="time" value={s.morning_start} onChange={(e) => setS({ ...s, morning_start: e.target.value })} style={field} /></Field>
          <Field label="Evening shift starts"><input type="time" value={s.evening_start} onChange={(e) => setS({ ...s, evening_start: e.target.value })} style={field} /></Field>
          {num("step1_hours", "Reminder after (hours)")}{num("step2_hours", "Site head after (hours)")}{num("step3_hours", "Urgent after (hours)")}{num("step4_hours", "CEO after (hours)")}
          {num("repeat_faults", "Flag a camera after (faults)")}{num("repeat_days", "within (days)")}
        </div>
        <div><Btn tone="dark" disabled={busy} onClick={() => save({ action: "settings", ...s }, "Settings saved.")}>Save settings</Btn></div>
      </div>

      <div style={{ ...card, display: "grid", gap: 12 }}>
        <h3 style={{ ...h3, margin: 0 }}>Who gets the emails</h3>
        {data.told.map((t) => (
          <div key={t.group} style={{ borderTop: `1px solid ${COLOURS.HAIRLINE}`, paddingTop: 10, fontSize: 14, color: COLOURS.INK_700, lineHeight: 1.6 }}>
            <b style={{ color: COLOURS.NAVY }}>{GROUP[t.group]}</b><br />Faults: {t.first ?? "nobody"}<br />Site head: {t.site_head ?? "nobody"}<br />CEO: {t.ceo ?? "nobody"}<br />Incidents: {t.incident ?? "nobody"}
          </div>
        ))}
        <div style={muted}>IT staff and CCTV managers come from Members, so new joiners are added by themselves.</div>
      </div>
    </div>
  );
}

function CamRow({ c, busy, save }: { c: Cam; busy: boolean; save: (p: Record<string, unknown>, done: string) => Promise<boolean> }) {
  const [name, setName] = useState(c.name ?? "");
  const changed = name.trim() !== (c.name ?? "");
  return (
    <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap", opacity: c.active ? 1 : 0.55 }}>
      <span style={{ width: 62, fontSize: 14, fontWeight: 600, color: COLOURS.NAVY }}>CAM {c.no}</span>
      <input value={name} maxLength={60} placeholder="Name this camera" aria-label={`Name for camera ${c.no}`} onChange={(e) => setName(e.target.value)} style={{ ...field, flex: "1 1 160px", width: "auto", minWidth: 0 }} />
      {changed && <Btn small tone="dark" disabled={busy} onClick={() => save({ action: "rename", id: c.id, name }, `CAM ${c.no} renamed.`)}>Save</Btn>}
      {!changed && <Btn small disabled={busy} onClick={() => save({ action: "active", id: c.id, active: !c.active }, c.active ? `CAM ${c.no} switched off.` : `CAM ${c.no} switched on.`)}>{c.active ? "Remove" : "Bring back"}</Btn>}
    </div>
  );
}
