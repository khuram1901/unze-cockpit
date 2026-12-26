"use client";
import { useState } from "react";
import { COLOURS, ErrorBanner } from "../lib/SharedUI";
import { daysAgoISO, formatDateTimeUK, formatDateUK, todayPakistanISO } from "../lib/dateUtils";
import { Empty, Loading, Pills, Tag, card, muted, useCctv } from "./shared";

type Row = { site: string; date: string; shift: string; missed: boolean; by?: string; at?: string; total?: number; down?: number; issue?: number; backup_days?: number | null; remarks?: string | null; exceptions: { q: string; a: string; r: string }[] };

export default function ChecksTab() {
  const [days, setDays] = useState("7");
  const { data, err, reload } = useCctv<Row[]>("checks", new URLSearchParams({ from: daysAgoISO(Number(days)), to: todayPakistanISO() }).toString());
  return (
    <div style={{ display: "grid", gap: 12 }}>
      <Pills options={[["2", "2 days"], ["7", "7 days"], ["30", "30 days"], ["60", "60 days"]]} value={days} onChange={setDays} />
      {err ? <ErrorBanner message={err} onRetry={reload} /> : !data ? <Loading /> : data.length === 0 ? <Empty text="No shift checks yet. They appear here as soon as the team does the first one." /> : data.map((r) => (
        <div key={`${r.site}${r.date}${r.shift}`} style={{ ...card, display: "grid", gap: 8 }}>
          <div style={{ display: "flex", justifyContent: "space-between", gap: 10, flexWrap: "wrap", alignItems: "center", fontSize: 14, color: COLOURS.NAVY }}>
            <span><b>{r.site}</b>, {formatDateUK(r.date)}, {r.shift.toLowerCase()}</span>
            {r.missed ? <Tag text="Missed" tone="bad" /> : <Tag text={r.down ? `${r.down} of ${r.total} down` : `All ${r.total} working`} tone={r.down ? "bad" : "good"} />}
          </div>
          {!r.missed && <div style={muted}>{r.by}, {formatDateTimeUK(r.at ?? null)}{r.issue ? `. ${r.issue} with a view or time problem` : ""}{r.backup_days != null && `. ${r.backup_days} days of recording`}{r.remarks && `. ${r.remarks}`}</div>}
          {r.exceptions.map((x) => <div key={x.q} style={{ fontSize: 14, color: COLOURS.INK_700 }}><Tag text={x.a} tone="warn" /> {x.q} <b style={{ fontWeight: 600 }}>{x.r}</b></div>)}
        </div>
      ))}
    </div>
  );
}
