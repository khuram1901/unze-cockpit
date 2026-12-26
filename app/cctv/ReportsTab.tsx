"use client";
import { useState } from "react";
import DateInput from "../lib/DateInput";
import { COLOURS, ErrorBanner } from "../lib/SharedUI";
import { formatDateUK, todayPakistanISO } from "../lib/dateUtils";
import { Btn, Field, Loading, SiteSelect, card, field, h3, muted, useCctv } from "./shared";
import { Insights, Kpis, Table, show, type Dash } from "./Overview";

const monthStart = (back: number) => { const [y, m] = todayPakistanISO().split("-").map(Number); return new Date(Date.UTC(y, m - 1 - back, 1)).toISOString().slice(0, 10); };
const monthEnd = (start: string) => { const [y, m] = start.split("-").map(Number); return new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10); };
// Only the report prints: hide the rest of the app, put the report at the top of the page.
const PRINT = `@media print { @page { size: A4; margin: 14mm; } body * { visibility: hidden !important; } #cctv-report, #cctv-report * { visibility: visible !important; } #cctv-report { position: absolute; left: 0; top: 0; width: 100%; } #cctv-report > div, #cctv-report > div > div { break-inside: avoid; } #cctv-report table { font-size: 10px !important; } #cctv-report th, #cctv-report td { padding: 4px 5px !important; font-size: 10px !important; } * { -webkit-print-color-adjust: exact; print-color-adjust: exact; } }`;

export default function ReportsTab() {
  const [from, setFrom] = useState(monthStart(0));
  const [to, setTo] = useState(todayPakistanISO());
  const [site, setSite] = useState("");
  const all = useCctv<Dash>("dashboard", new URLSearchParams({ from, to }).toString());
  const { data, err, reload } = useCctv<Dash>("dashboard", new URLSearchParams({ from, to, site }).toString());
  const name = site ? all.data?.sites.find((s) => s.id === site)?.name : "All locations";
  return (
    <div style={{ display: "grid", gap: 14 }}>
      <style>{PRINT}</style>
      <div style={{ ...card, display: "flex", gap: 12, flexWrap: "wrap", alignItems: "flex-end" }}>
        <div style={{ width: 160 }}><Field label="From"><DateInput value={from} onChange={(e) => e.target.value && setFrom(e.target.value)} style={field} /></Field></div>
        <div style={{ width: 160 }}><Field label="To"><DateInput value={to} onChange={(e) => e.target.value && setTo(e.target.value)} style={field} /></Field></div>
        <SiteSelect sites={all.data?.sites ?? []} value={site} onChange={setSite} />
        <Btn small onClick={() => { setFrom(monthStart(0)); setTo(todayPakistanISO()); }}>This month</Btn>
        <Btn small onClick={() => { const s = monthStart(1); setFrom(s); setTo(monthEnd(s)); }}>Last month</Btn>
        <Btn small tone="dark" onClick={() => window.print()} disabled={!data}>Save as PDF</Btn>
      </div>
      {err ? <ErrorBanner message={err} onRetry={reload} /> : !data ? <Loading /> : (
        <div id="cctv-report" style={{ display: "grid", gap: 14 }}>
          <div><div style={{ fontSize: 20, fontWeight: 600, color: COLOURS.NAVY }}>CCTV report: {name}</div><div style={muted}>{formatDateUK(data.from)} to {formatDateUK(data.to)}</div></div>
          <Kpis d={data} />
          <div style={{ ...card, overflowX: "auto" }}>
            <h3 style={h3}>By location</h3>
            <Table head={["Location", "Cameras", "Uptime", "Faults", "Repair hours", "Incidents", "Serious", "Checks", "Missed"]}
              rows={data.sites.map((s) => [s.name, String(s.total), show(s.uptime, "%"), String(s.faults), show(s.fix_hours), String(s.incidents), String(s.serious), String(s.checks), String(s.missed)])} />
          </div>
          <Insights d={data} live={false} />
          {data.operators.length > 0 && <div style={{ ...card, overflowX: "auto" }}><h3 style={h3}>Checks done by</h3><Table head={["Operator", "Checks"]} rows={data.operators.map((o) => [o.name, String(o.checks)])} /></div>}
        </div>
      )}
    </div>
  );
}
