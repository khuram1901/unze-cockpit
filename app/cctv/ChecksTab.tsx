"use client";
import { useState } from "react";
import { COLOURS, ErrorBanner } from "../lib/SharedUI";
import { daysAgoISO, formatDateTimeUK, formatDateUK, todayPakistanISO } from "../lib/dateUtils";
import { Empty, Loading, Pills, Tag, card, h3, muted, useCctv } from "./shared";

type Row = { site: string; date: string; shift: string; missed: boolean; by?: string; at?: string; total?: number; down?: number; issue?: number; backup_days?: number | null; remarks?: string | null; exceptions: { q: string; a: string; r: string }[] };

type Quality = {
  fast: { date: string; shift: string; by: string; sites: number; seconds: number }[];
  spots: { date: string; shift: string; site: string; question: string; answer: string; problem: boolean; note: string | null; by: string }[];
};

function QualityCard({ range }: { range: string }) {
  const { data } = useCctv<Quality>("quality", range);
  if (!data || (!data.fast.length && !data.spots.length)) return null;
  return (
    <div style={{ ...card, display: "grid", gap: 12 }}>
      {data.fast.length > 0 && (
        <div style={{ display: "grid", gap: 6 }}>
          <h3 style={{ ...h3, margin: 0 }}>Marked OK very quickly</h3>
          <div style={muted}>Every location was marked OK in under 2 minutes. This may be fine if the screens were watched first.</div>
          {data.fast.map((f) => <div key={f.date + f.shift} style={{ fontSize: 14, color: COLOURS.NAVY }}><Tag text={`${f.seconds} seconds`} tone="warn" /> {formatDateUK(f.date)}, {f.shift.toLowerCase()}: {f.by}</div>)}
        </div>
      )}
      {data.spots.length > 0 && (
        <div style={{ display: "grid", gap: 6 }}>
          <h3 style={{ ...h3, margin: 0 }}>Spot checks</h3>
          {data.spots.map((s) => <div key={s.date + s.shift} style={{ fontSize: 14, color: COLOURS.NAVY, lineHeight: 1.6 }}><Tag text={s.answer} tone={s.problem ? "bad" : "good"} /> {formatDateUK(s.date)}, {s.shift.toLowerCase()}, {s.site}: {s.question}{s.note && ` ${s.note}`} <span style={muted}>{s.by}</span></div>)}
        </div>
      )}
    </div>
  );
}

export default function ChecksTab() {
  const [days, setDays] = useState("7");
  const range = new URLSearchParams({ from: daysAgoISO(Number(days)), to: todayPakistanISO() }).toString();
  const { data, err, reload } = useCctv<Row[]>("checks", range);
  return (
    <div style={{ display: "grid", gap: 12 }}>
      <Pills options={[["2", "2 days"], ["7", "7 days"], ["30", "30 days"], ["60", "60 days"]]} value={days} onChange={setDays} />
      <QualityCard range={range} />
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
