"use client";
// The figures shared by the Dashboard and Reports tabs. All worked out in cctv_dashboard().
import { COLOURS, kpiGrid } from "../lib/SharedUI";
import { formatDateTimeUK, formatDateUK } from "../lib/dateUtils";
import { Bar, Tag, age, card, h3, muted, severityTone, what } from "./shared";

export type Dash = {
  from: string; to: string; shift: string; shift_date: string; repeat_rule: { faults: number; days: number };
  kpi: { cameras: number; unchecked: number; working: number; down: number; issue: number; uptime: number | null; open_faults: number; to_confirm: number; over24: number; faults: number; fix_hours: number | null; incidents: number; serious: number; open_incidents: number; checks: number; missed: number };
  sites: { id: string; name: string; total: number; working: number; uptime: number | null; open_faults: number; faults: number; fix_hours: number | null; incidents: number; serious: number; checks: number; missed: number; last_at: string | null; last_by: string | null; done_now: boolean; cams: { no: number; label: string; state: "ok" | "issue" | "down" }[] }[];
  active: { site: string; camera: string; type: string; status: string; step: number; hours: number }[];
  repeat: { site: string; camera: string; faults: number; days: number; flag: boolean; pct: number }[];
  fault_types: { name: string; n: number; pct: number }[];
  categories: { name: string; n: number; serious: number; pct: number }[];
  standing: { site: string; details: string; severity: string; times: number; since: string }[];
  trend: { week: string; uptime: number | null; faults: number; incidents: number }[];
  operators: { name: string; checks: number }[];
};

export const show = (n: number | null, unit = "") => (n === null ? "No data" : `${n}${unit}`);
const two = { display: "grid", gap: 14, gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 340px), 1fr))" } as const;

export function Kpis({ d }: { d: Dash }) {
  const k = d.kpi;
  const items: [string, string, string, string][] = [
    ["Cameras working now", k.cameras ? `${k.working} of ${k.cameras}` : "No checks yet", [k.issue && `${k.issue} with a view or time problem`, k.unchecked && `${k.unchecked} not checked yet`].filter(Boolean).join(", "), !k.cameras ? COLOURS.SLATE : k.down ? COLOURS.RED : COLOURS.GREEN],
    ["Uptime", show(k.uptime, "%"), "across shift checks in this period", COLOURS.NAVY],
    ["Open faults", String(k.open_faults), `${k.over24} over 24 hours, ${k.to_confirm} to confirm`, k.open_faults ? COLOURS.RED : COLOURS.GREEN],
    ["IT repair time", k.fix_hours === null ? "No data" : `${k.fix_hours} hours`, "average, reported to fixed", COLOURS.NAVY],
    ["Incidents", String(k.incidents), `${k.serious} High or Critical, ${k.open_incidents} still open`, k.serious ? COLOURS.AMBER : COLOURS.NAVY],
    ["Shift checks", String(k.checks), `${k.missed} missed`, k.missed ? COLOURS.AMBER : COLOURS.NAVY],
  ];
  return (
    <div style={{ display: "grid", gridTemplateColumns: kpiGrid(150), gap: 12 }}>
      {items.map(([label, value, sub, col]) => (
        <div key={label} style={card}><div style={{ fontSize: 13, color: COLOURS.SLATE, fontWeight: 500 }}>{label}</div><div style={{ fontSize: 24, fontWeight: 600, color: col, margin: "6px 0 2px", fontVariantNumeric: "tabular-nums" }}>{value}</div><div style={{ fontSize: 12, color: COLOURS.SLATE }}>{sub}</div></div>
      ))}
    </div>
  );
}

export function SiteCards({ d }: { d: Dash }) {
  const col = { ok: COLOURS.GREEN, issue: COLOURS.AMBER, down: COLOURS.RED };
  return (
    <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 190px), 1fr))", gap: 12 }}>
      {d.sites.map((s) => (
        <div key={s.id} style={{ ...card, display: "grid", gap: 10, alignContent: "start" }}>
          <div style={{ display: "flex", justifyContent: "space-between", gap: 8, alignItems: "center" }}><b style={{ fontSize: 15, color: COLOURS.NAVY }}>{s.name}</b><Tag text={s.done_now ? "Checked" : "Not yet"} tone={s.done_now ? "good" : "warn"} /></div>
          <div style={{ fontSize: s.last_at ? 26 : 18, fontWeight: 600, color: !s.last_at ? COLOURS.SLATE : s.working < s.total ? COLOURS.RED : COLOURS.GREEN }}>{s.last_at ? `${s.working} of ${s.total}` : "No checks yet"}</div>
          <div style={{ display: "flex", flexWrap: "wrap", gap: 4 }}>{s.cams.map((c) => <span key={c.no} title={`${c.label}: ${c.state === "ok" ? "OK" : c.state === "issue" ? "view or time problem" : "down"}`} style={{ width: 13, height: 13, borderRadius: 3, background: s.last_at ? col[c.state] : COLOURS.INK_300 }} />)}</div>
          <div style={muted}>{s.last_at ? `Last checked ${formatDateTimeUK(s.last_at)} by ${s.last_by}` : `${s.total} cameras`}</div>
        </div>
      ))}
    </div>
  );
}

export function Insights({ d, live }: { d: Dash; live: boolean }) {
  const steps = ["IT", "6h", "12h", "24h", "CEO"];
  return (
    <>
      <div style={two}>
        {live && (
          <div style={{ ...card, display: "grid", gap: 14, alignContent: "start" }}>
            <h3 style={{ ...h3, margin: 0 }}>Longest open faults and who has been told</h3>
            {d.active.length === 0 && <div style={muted}>No open faults.</div>}
            {d.active.map((f, i) => (
              <div key={i} style={{ display: "grid", gap: 6 }}>
                <div style={{ display: "flex", justifyContent: "space-between", gap: 10, fontSize: 14, color: COLOURS.NAVY }}><span style={{ minWidth: 0 }}><b>{f.site}</b>, {what(f)}</span><span style={{ whiteSpace: "nowrap", color: COLOURS.SLATE }}>{age(f.hours)}</span></div>
                {f.status === "Fixed" ? <div><Tag text="Fixed, waiting for the CCTV team to confirm" tone="info" /></div> : (
                  <div style={{ display: "grid", gridTemplateColumns: "repeat(5, minmax(0, 1fr))", gap: 4 }}>{steps.map((s, n) => <span key={s} style={{ textAlign: "center", padding: "5px 2px", borderRadius: 6, fontSize: 12, fontWeight: 600, background: n <= f.step ? (n === 4 ? COLOURS.RED : COLOURS.NAVY) : COLOURS.TRACK, color: n <= f.step ? "white" : COLOURS.SLATE }}>{s}</span>)}</div>
                )}
              </div>
            ))}
          </div>
        )}
        <div style={{ ...card, display: "grid", gap: 12, alignContent: "start" }}>
          <h3 style={{ ...h3, margin: 0 }}>Cameras that keep failing</h3>
          {d.repeat.length === 0 && <div style={muted}>No camera faults in this period.</div>}
          {d.repeat.map((r, i) => <Bar key={i} label={`${r.site}, ${r.camera}`} value={`${r.faults} ${r.faults === 1 ? "fault" : "faults"}, ${r.days} days`} pct={r.pct} tag={r.flag ? <Tag text="Consider replacing" tone="bad" /> : null} />)}
          <div style={muted}>{d.repeat_rule.faults} faults in {d.repeat_rule.days} days flags a camera.</div>
        </div>
      </div>
      <div style={two}>
        <div style={{ ...card, display: "grid", gap: 12, alignContent: "start" }}>
          <h3 style={{ ...h3, margin: 0 }}>Incidents by type</h3>
          {d.categories.length === 0 && <div style={muted}>No incidents in this period.</div>}
          {d.categories.map((c) => <Bar key={c.name} label={c.name} value={`${c.n}${c.serious ? `, ${c.serious} serious` : ""}`} pct={c.pct} tone={c.serious ? COLOURS.RED : COLOURS.BLUE} />)}
        </div>
        <div style={{ ...card, display: "grid", gap: 12, alignContent: "start" }}>
          <h3 style={{ ...h3, margin: 0 }}>Faults by type</h3>
          {d.fault_types.length === 0 && <div style={muted}>No faults in this period.</div>}
          {d.fault_types.map((c) => <Bar key={c.name} label={c.name} value={String(c.n)} pct={c.pct} tone={COLOURS.BLUE} />)}
        </div>
      </div>
      {d.standing.length > 0 && (
        <div style={{ ...card, display: "grid", gap: 10 }}>
          <h3 style={{ ...h3, margin: 0 }}>Problems seen again and again, still not solved</h3>
          {d.standing.map((s, i) => <div key={i} style={{ fontSize: 14, color: COLOURS.NAVY, display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}><Tag text={`Seen ${s.times} times`} tone={severityTone(s.severity)} /><span><b>{s.site}</b>: {s.details}</span><span style={muted}>since {formatDateUK(s.since)}</span></div>)}
        </div>
      )}
      <div style={{ ...card, overflowX: "auto" }}>
        <h3 style={h3}>Week by week</h3>
        <Table head={["Week starting", "Uptime", "Faults", "Incidents"]} rows={d.trend.map((t) => [formatDateUK(t.week), show(t.uptime, "%"), String(t.faults), String(t.incidents)])} />
      </div>
    </>
  );
}

export function Table({ head, rows }: { head: string[]; rows: string[][] }) {
  return (
    <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 14, color: COLOURS.NAVY, fontVariantNumeric: "tabular-nums" }}>
      <thead><tr>{head.map((h, i) => <th key={h} scope="col" style={{ textAlign: i ? "right" : "left", padding: "8px 10px", fontSize: 12.5, fontWeight: 600, color: COLOURS.SLATE, borderBottom: `1px solid ${COLOURS.INK_300}`, whiteSpace: "nowrap" }}>{h}</th>)}</tr></thead>
      <tbody>{rows.map((r, n) => <tr key={n}>{r.map((c, i) => <td key={i} style={{ textAlign: i ? "right" : "left", padding: "9px 10px", borderBottom: `1px solid ${COLOURS.HAIRLINE}`, whiteSpace: "nowrap" }}>{c}</td>)}</tr>)}</tbody>
    </table>
  );
}
