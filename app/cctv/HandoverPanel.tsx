"use client";
import { useState } from "react";
import { ErrorBanner, COLOURS } from "../lib/SharedUI";
import { formatDateTimeUK, formatDateUK } from "../lib/dateUtils";
import { Btn, Empty, Field, Loading, Tag, card, cctvPost, errText, field, h3, muted, severityTone, useCctv, what, type Toast } from "./shared";

type State = {
  shift_date: string; shift: string; me: string;
  faults: { site: string; camera: string; type: string; status: string; since: string }[];
  incidents: { site: string; category: string; severity: string; details: string; since: string }[];
  recent: { id: string; shift_date: string; shift: string; outgoing_id: string | null; outgoing_name: string; open_faults: number; open_incidents: number; remarks: string | null; created_at: string; incoming_name: string | null; accepted_at: string | null }[];
};
const CONFIRM = ["Every issue from every location has been entered", "Open issues have been explained to the incoming operator", "Fixed issues have been updated", "Any saved footage has been explained"];

export default function HandoverPanel({ canAct, toast }: { canAct: boolean; toast: Toast }) {
  const { data, err, reload } = useCctv<State>("handover");
  const [ticks, setTicks] = useState<boolean[]>(CONFIRM.map(() => false));
  const [remarks, setRemarks] = useState("");
  const [busy, setBusy] = useState(false);
  if (err) return <ErrorBanner message={err} onRetry={reload} />;
  if (!data) return <Loading />;
  const given = data.recent.some((h) => h.shift_date === data.shift_date && h.shift === data.shift);

  async function act(payload: Record<string, unknown>, done: string) {
    setBusy(true);
    try { await cctvPost("handover", payload); toast(done, "success"); setRemarks(""); setTicks(CONFIRM.map(() => false)); reload(); }
    catch (e) { toast(errText(e), "error"); } finally { setBusy(false); }
  }

  return (
    <div style={{ display: "grid", gap: 14 }}>
      <div style={card}>
        <h3 style={h3}>Open now, to hand over ({data.shift.toLowerCase()} shift, {formatDateUK(data.shift_date)})</h3>
        {data.faults.length === 0 && data.incidents.length === 0 && <div style={muted}>No open faults or incidents.</div>}
        <div style={{ display: "grid", gap: 10 }}>
          {data.faults.map((f, i) => (
            <div key={`f${i}`} style={{ fontSize: 14, color: COLOURS.NAVY, display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
              <Tag text={f.status === "Fixed" ? "Check it is back" : "Fault"} tone={f.status === "Fixed" ? "info" : "bad"} /><span><b>{f.site}</b>, {what(f)}</span><span style={muted}>since {formatDateTimeUK(f.since)}</span>
            </div>
          ))}
          {data.incidents.map((f, i) => (
            <div key={`i${i}`} style={{ fontSize: 14, color: COLOURS.NAVY, display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
              <Tag text={f.severity} tone={severityTone(f.severity)} /><span><b>{f.site}</b>, {f.category}: {f.details}</span>
            </div>
          ))}
        </div>
        {canAct && !given && (
          <div style={{ marginTop: 16, display: "grid", gap: 10 }}>
            {CONFIRM.map((c, i) => (
              <label key={c} style={{ display: "flex", gap: 10, alignItems: "center", minHeight: 40, fontSize: 14, color: COLOURS.NAVY }}>
                <input type="checkbox" checked={ticks[i]} onChange={() => setTicks((t) => t.map((v, n) => (n === i ? !v : v)))} style={{ width: 20, height: 20, flexShrink: 0 }} />{c}
              </label>
            ))}
            <Field label="Remarks (optional)"><textarea rows={2} value={remarks} onChange={(e) => setRemarks(e.target.value)} style={field} /></Field>
            <div><Btn tone="dark" disabled={busy || !ticks.every(Boolean)} onClick={() => act({ action: "give", remarks }, "Shift handed over.")}>Hand over this shift</Btn></div>
          </div>
        )}
      </div>
      <h3 style={{ ...h3, margin: "6px 0 0" }}>Recent handovers</h3>
      {data.recent.length === 0 && <Empty text="No handovers yet." />}
      {data.recent.map((h) => (
        <div key={h.id} style={{ ...card, display: "grid", gap: 6 }}>
          <div style={{ display: "flex", justifyContent: "space-between", gap: 8, flexWrap: "wrap", fontSize: 14, color: COLOURS.NAVY }}>
            <b>{formatDateUK(h.shift_date)}, {h.shift.toLowerCase()}</b><Tag text={h.accepted_at ? "Accepted" : "Waiting"} tone={h.accepted_at ? "good" : "warn"} />
          </div>
          <div style={muted}>From {h.outgoing_name} at {formatDateTimeUK(h.created_at)}. {h.open_faults} open faults, {h.open_incidents} open incidents.{h.accepted_at && ` Accepted by ${h.incoming_name} at ${formatDateTimeUK(h.accepted_at)}.`}</div>
          {h.remarks && <div style={{ fontSize: 14, color: COLOURS.INK_700 }}>{h.remarks}</div>}
          {canAct && !h.accepted_at && h.outgoing_id !== data.me && <div><Btn small tone="good" disabled={busy} onClick={() => act({ action: "accept", id: h.id }, "Handover accepted.")}>Accept handover</Btn></div>}
        </div>
      ))}
    </div>
  );
}
