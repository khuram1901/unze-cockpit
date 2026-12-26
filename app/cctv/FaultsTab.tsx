"use client";
import { useState } from "react";
import DateInput from "../lib/DateInput";
import { COLOURS, ErrorBanner } from "../lib/SharedUI";
import { formatDateTimeUK, formatDateUK, todayPakistanISO } from "../lib/dateUtils";
import { Btn, Empty, Field, Loading, PhotoLinks, Pills, Tag, age, card, cctvPost, errText, field, muted, useCctv, what, type Toast } from "./shared";

type Fault = {
  id: string; no: number; site: string; camera: string; type: string; status: "Open" | "Fixed" | "Closed"; details: string | null; links: string[]; opened_at: string; opened_by: string; step: number; hours: number;
  delay_reason: string | null; target_date: string | null; fixed_at: string | null; fixed_by: string | null; fix_note: string | null; closed_at: string | null; closed_by: string | null; reopened: number;
  events: { event: string; note: string | null; by: string; at: string }[] | null;
};
type List = { total: number; counts: { open: number; fixed: number; over24: number }; rows: Fault[] };
const DONE: Record<string, string> = { fixed: "Marked fixed. The CCTV team will confirm.", delay: "Reason and date saved.", confirm: "Confirmed and closed.", still_broken: "Reopened. IT has been told." };

export default function FaultsTab({ canFix, canConfirm, toast }: { canFix: boolean; canConfirm: boolean; toast: Toast }) {
  const [status, setStatus] = useState("active");
  const { data, err, reload } = useCctv<List>("faults", `status=${status}`);
  const c = data?.counts;
  return (
    <div style={{ display: "grid", gap: 12 }}>
      <Pills options={[["active", "All open"], ["Open", c ? `To fix (${c.open})` : "To fix"], ["Fixed", c ? `To confirm (${c.fixed})` : "To confirm"], ["Closed", "Closed"]]} value={status} onChange={setStatus} />
      {err ? <ErrorBanner message={err} onRetry={reload} /> : !data ? <Loading /> : data.rows.length === 0 ? <Empty text={status === "Closed" ? "No closed faults yet." : "No faults here."} /> : (
        <>
          {data.rows.map((f) => <FaultCard key={f.id} f={f} canFix={canFix} canConfirm={canConfirm} toast={toast} onDone={reload} />)}
          {data.total > data.rows.length && <div style={muted}>Showing the latest {data.rows.length} of {data.total}.</div>}
        </>
      )}
    </div>
  );
}

function FaultCard({ f, canFix, canConfirm, toast, onDone }: { f: Fault; canFix: boolean; canConfirm: boolean; toast: Toast; onDone: () => void }) {
  const [form, setForm] = useState<"" | "fixed" | "delay">("");
  const [note, setNote] = useState("");
  const [date, setDate] = useState("");
  const [history, setHistory] = useState(false);
  const [busy, setBusy] = useState(false);
  async function act(what: string, extra: Record<string, unknown> = {}) {
    setBusy(true);
    try { await cctvPost("fault", { do: what, note, ...extra }, f.id); toast(DONE[what], "success"); setForm(""); setNote(""); onDone(); }
    catch (e) { toast(errText(e), "error"); } finally { setBusy(false); }
  }
  return (
    <div style={{ ...card, display: "grid", gap: 10 }}>
      <div style={{ display: "flex", justifyContent: "space-between", gap: 10, flexWrap: "wrap", alignItems: "center" }}>
        <div style={{ fontSize: 15, color: COLOURS.NAVY, minWidth: 0 }}><b>{f.site}</b>, {what(f)}</div>
        <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
          {f.status === "Open" && f.step > 0 && <Tag text={["", "Reminded", "Site head told", "Urgent", "CEO told"][f.step]} tone={f.step > 2 ? "bad" : "warn"} />}
          <Tag text={f.status === "Open" ? `Open ${age(f.hours)}` : f.status === "Fixed" ? "Fixed, to confirm" : `Closed, took ${age(f.hours)}`} tone={f.status === "Open" ? "bad" : f.status === "Fixed" ? "info" : "good"} />
        </div>
      </div>
      <div style={muted}>Fault {f.no}, reported by {f.opened_by} at {formatDateTimeUK(f.opened_at)}{f.reopened > 0 && `. Came back ${f.reopened} ${f.reopened === 1 ? "time" : "times"} after a fix`}</div>
      {f.details && <div style={{ fontSize: 14, color: COLOURS.INK_700 }}>{f.details}</div>}
      {f.delay_reason && f.status === "Open" && <div style={{ fontSize: 14, color: COLOURS.INK_700 }}>IT: {f.delay_reason}. Fix date {formatDateUK(f.target_date)}.</div>}
      {f.fix_note && f.status !== "Open" && <div style={{ fontSize: 14, color: COLOURS.INK_700 }}>Fixed by {f.fixed_by}: {f.fix_note}</div>}
      <PhotoLinks links={f.links} />
      {form !== "" ? (
        <div style={{ display: "grid", gap: 10 }}>
          <Field label={form === "fixed" ? "What was done" : "Why is it taking longer"}><input value={note} onChange={(e) => setNote(e.target.value)} style={field} /></Field>
          {form === "delay" && <div style={{ maxWidth: 200 }}><Field label="Fix date"><DateInput value={date} onChange={(e) => setDate(e.target.value)} min={todayPakistanISO()} style={field} /></Field></div>}
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}><Btn small tone="dark" disabled={busy} onClick={() => act(form, form === "delay" ? { target_date: date } : {})}>Save</Btn><Btn small onClick={() => setForm("")}>Cancel</Btn></div>
        </div>
      ) : (
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
          {f.status === "Open" && canFix && <><Btn small tone="dark" onClick={() => setForm("fixed")}>Mark fixed</Btn><Btn small onClick={() => setForm("delay")}>Explain delay</Btn></>}
          {f.status === "Fixed" && canConfirm && <><Btn small tone="good" disabled={busy} onClick={() => act("confirm")}>Picture is back</Btn><Btn small disabled={busy} onClick={() => act("still_broken")}>Still not working</Btn></>}
          <Btn small onClick={() => setHistory((h) => !h)}>{history ? "Hide history" : "History"}</Btn>
        </div>
      )}
      {history && <div style={{ display: "grid", gap: 4 }}>{(f.events ?? []).map((e, i) => <div key={i} style={muted}>{formatDateTimeUK(e.at)}: {e.event}{e.note && `, ${e.note}`} ({e.by})</div>)}</div>}
    </div>
  );
}
