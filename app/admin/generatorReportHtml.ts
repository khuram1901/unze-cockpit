// One-page generator report. Every number comes from the get_generator_report
// database function (migration 315) — this file only lays it out.

export type GenReport = {
  generator: { location: string; entity: string; kva: number; model: string; label: string | null; standard_l_per_hr: number | null; flag_pct: number };
  period: { from: string | null; to: string };
  fuel: {
    totals: { refills: number; litres: number; hours: number; cost: number; avg_lph: number | null; avg_rate: number | null; cost_per_hour: number | null; over_count: number };
    refills: { date: string; hours_run: number | null; qty: number; rate: number; cost: number; lph: number | null; variance_pct: number | null; over: boolean }[];
  };
  maintenance: {
    areas: Record<string, number>;
    total: number;
    services: { date: string; vendor: string | null; service_hours: number | null; cost: number; remarks: string | null; other_mech: number; others: number }[];
    other_total: number;
    other_pct: number | null;
    other_rows: { date: string; other_mech: number; others: number; remarks: string | null; vendor: string | null }[];
    last_service: string | null;
    hours_since_service: number;
  };
  flags: { level: "red" | "amber" | "info"; text: string }[];
};

const esc = (s: string | null | undefined) =>
  (s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const uk = (d: string | null | undefined) => (d ? d.slice(0, 10).split("-").reverse().join("/") : "—");
const n0 = (v: number | null | undefined) => (v == null ? "—" : Number(v).toLocaleString("en-GB", { maximumFractionDigits: 0 }));

const AREAS: [string, string][] = [
  ["engine_oil", "Engine oil"], ["oil_filter", "Oil filter"], ["fuel_filter", "Fuel filter"], ["air_filter", "Air filter"],
  ["radiator_service", "Radiator service"], ["periodic_maintenance", "Periodic maintenance"],
  ["other_mechanical_work", "Other mechanical work"], ["others", "Others"],
];

export function buildGeneratorReportHtml(r: GenReport): string {
  const g = r.generator, ft = r.fuel.totals, m = r.maintenance;
  const std = g.standard_l_per_hr;
  const flagLvl = g.flag_pct;

  // chart (layout only: bar height = value / max)
  const refills = r.fuel.refills;
  const W = 690, H = 150, x0 = 30;
  const maxV = Math.max(1, ...refills.map(x => x.lph ?? 0), std ?? 0, std ? std * (1 + flagLvl / 100) : 0) * 1.1;
  const y = (v: number) => H - 20 - (v / maxV) * (H - 30);
  const bw = refills.length ? (W - x0) / refills.length : 1;
  let bars = "";
  refills.forEach((x, i) => {
    const v = x.lph ?? 0;
    bars += `<rect x="${(x0 + i * bw + 3).toFixed(1)}" y="${y(v).toFixed(1)}" width="${Math.max(2, bw - 6).toFixed(1)}" height="${(H - 20 - y(v)).toFixed(1)}" fill="${x.over ? "#B3261E" : "#0F7B5F"}" rx="2"/>` +
      `<text x="${(x0 + i * bw + bw / 2).toFixed(1)}" y="${(y(v) - 3).toFixed(1)}" font-size="8" text-anchor="middle" fill="#0F1720">${x.lph ?? ""}</text>` +
      `<text x="${(x0 + i * bw + bw / 2).toFixed(1)}" y="${H - 8}" font-size="7" text-anchor="middle" fill="#64748B">${uk(x.date).slice(0, 5)}</text>`;
  });
  const stdLines = std
    ? `<line x1="${x0}" x2="${W}" y1="${y(std).toFixed(1)}" y2="${y(std).toFixed(1)}" stroke="#0F1720" stroke-width="1.2" stroke-dasharray="4 3"/><text x="${x0 + 2}" y="${(y(std) - 3).toFixed(1)}" font-size="8" fill="#0F1720">Standard ${std}</text>` +
      `<line x1="${x0}" x2="${W}" y1="${y(std * (1 + flagLvl / 100)).toFixed(1)}" y2="${y(std * (1 + flagLvl / 100)).toFixed(1)}" stroke="#B3261E" stroke-width="1" stroke-dasharray="2 3"/><text x="${W - 2}" y="${(y(std * (1 + flagLvl / 100)) - 3).toFixed(1)}" font-size="8" fill="#B3261E" text-anchor="end">Flag level ${(std * (1 + flagLvl / 100)).toFixed(2)} (${flagLvl}% over)</text>`
    : "";
  const chart = refills.length
    ? `<svg viewBox="0 0 ${W} ${H}" width="100%" height="150">${stdLines}${bars}</svg>`
    : `<div style="color:#64748B;padding:20px">No refills recorded in this period.</div>`;

  const maxA = Math.max(1, ...AREAS.map(([k]) => m.areas[k] ?? 0));
  const areaRows = AREAS.map(([k, label]) => {
    const v = m.areas[k] ?? 0;
    const hi = k === "other_mechanical_work" || k === "others";
    return `<tr><td style="width:130px">${label}</td><td><div style="height:9px;width:${(v / maxA) * 100}%;background:${hi ? "#B4791F" : "#0F1720"};border-radius:2px"></div></td><td style="text-align:right;width:70px;font-weight:${hi ? 700 : 400}">${n0(v)}</td></tr>`;
  }).join("");

  const otherRows = m.other_rows.length
    ? m.other_rows.map(o => `<tr><td>${uk(o.date)}</td><td class="amber">${n0(o.other_mech)}</td><td class="${o.others ? "amber" : ""}">${n0(o.others)}</td><td>${o.remarks ? esc(o.remarks) : "<span style='color:#94A3B8'>No remarks entered</span>"}</td><td>${esc(o.vendor) || "—"}</td></tr>`).join("") +
      `<tr><td colspan="5" style="color:#64748B;border-top:1px solid #EEF0F3">Other work is ${m.other_pct ?? 0}% of all maintenance spend (PKR ${n0(m.other_total)} of ${n0(m.total)}).</td></tr>`
    : `<tr><td colspan="5" style="color:#64748B">Nothing was entered under Other in this period.</td></tr>`;

  const svcRows = m.services.length
    ? m.services.map(s => `<tr><td>${uk(s.date)}</td><td>${s.remarks ? esc(s.remarks) : "Routine service"}</td><td>${esc(s.vendor) || "—"}</td><td>${s.service_hours ? n0(s.service_hours) : "—"}</td><td style="text-align:right">${n0(s.cost)}</td></tr>`).join("")
    : `<tr><td colspan="5" style="color:#64748B">No services recorded in this period.</td></tr>`;

  const flagsHtml = r.flags.map(f => `<li class="${f.level === "red" ? "flag" : ""}">${esc(f.text)}</li>`).join("");
  const variance = ft.avg_lph != null && std ? Math.round((ft.avg_lph / std - 1) * 100) : null;
  const title = esc(g.label ? `${g.location} — ${g.label}` : g.location);
  const printed = new Date().toLocaleDateString("en-GB", { timeZone: "Asia/Karachi" });

  return `<!DOCTYPE html><html lang="en-GB"><head><meta charset="utf-8"><title>Generator report – ${title}</title><style>
@page{size:A4;margin:0}*{box-sizing:border-box}body{margin:0;background:#E8EAED;font-family:Arial,Helvetica,sans-serif;color:#0F1720;font-size:10px}
.page{width:210mm;min-height:297mm;margin:10px auto;background:#fff;padding:11mm 12mm 16mm;position:relative}
h1{font-size:19px;margin:0}h2{font-size:10.5px;text-transform:uppercase;letter-spacing:.06em;color:#64748B;margin:12px 0 5px;border-bottom:1px solid #EEF0F3;padding-bottom:3px}
.sub{color:#64748B;font-size:10.5px;margin-top:2px}.kpis{display:grid;grid-template-columns:repeat(6,1fr);gap:6px;margin-top:10px}
.k{border:1px solid #EEF0F3;border-radius:6px;padding:6px 7px}.k b{display:block;font-size:14px;margin-top:2px}.k span{font-size:8.5px;color:#64748B;text-transform:uppercase;letter-spacing:.04em}
table{width:100%;border-collapse:collapse}td,th{padding:3px 4px;text-align:left;vertical-align:top}th{font-size:8.5px;color:#64748B;text-transform:uppercase;border-bottom:1px solid #EEF0F3}
.box{border:1px solid #EEF0F3;border-radius:6px;padding:6px 8px}.flag{color:#B3261E;font-weight:700}.amber{color:#B4791F;font-weight:700}
.foot{margin-top:14px;color:#64748B;font-size:8px;display:flex;justify-content:space-between;border-top:1px solid #EEF0F3;padding-top:4px}
ul{margin:0;padding-left:14px}li{margin-bottom:3px}.btn{position:fixed;top:10px;right:14px;background:#0F1720;color:#fff;border:0;border-radius:6px;padding:8px 14px;font-size:12px;cursor:pointer}
@media print{body{background:#fff}.page{margin:0;box-shadow:none}.btn{display:none}}</style></head><body>
<button class="btn" onclick="window.print()">Print / Save as PDF</button>
<div class="page">
<h1>${title}</h1><div class="sub">Generator report · ${g.kva} kVA ${esc(g.model)} · ${esc(g.entity)} · Period ${uk(r.period.from)} – ${uk(r.period.to)} · Printed ${printed}</div>
<div class="kpis">
<div class="k"><span>Fuel cost</span><b>PKR ${n0(ft.cost)}</b></div>
<div class="k"><span>Diesel used</span><b>${n0(ft.litres)} L</b></div>
<div class="k"><span>Hours run</span><b>${n0(ft.hours)} hrs</b></div>
<div class="k"><span>Avg L/hr</span><b>${ft.avg_lph ?? "—"}</b><span style="text-transform:none">${std ? `Standard ${std}${variance != null ? ` · <b style="display:inline;font-size:9px;color:${variance > flagLvl ? "#B3261E" : "#0F7B5F"}">${variance > 0 ? "+" : ""}${variance}%</b>` : ""}` : "No standard set"}</span></div>
<div class="k"><span>Maintenance</span><b>PKR ${n0(m.total)}</b></div>
<div class="k"><span>Last service</span><b>${uk(m.last_service)}</b></div></div>

<h2>Fuel efficiency – litres per hour at each refill</h2>
<div class="box">${chart}<div style="color:#64748B;font-size:8.5px;margin-top:2px">Green = within ${flagLvl}% of standard. Red = more than ${flagLvl}% over standard. Cost per running hour averages PKR ${n0(ft.cost_per_hour)}. ${ft.refills} refill(s) in period.</div></div>

<h2>Maintenance – what was spent, by area (PKR)</h2>
<div class="box"><table>${areaRows}<tr><td colspan="2" style="border-top:1px solid #EEF0F3"><b>Total · ${m.areas.services ?? 0} service(s)</b></td><td style="text-align:right;border-top:1px solid #EEF0F3"><b>${n0(m.total)}</b></td></tr></table></div>

<h2>“Other” work – what was filled in under Other</h2>
<table><tr><th style="width:62px">Date</th><th style="width:78px">Other mech.</th><th style="width:58px">Others</th><th>Work carried out (remarks)</th><th style="width:90px">Vendor</th></tr>${otherRows}</table>

<h2>Service history</h2>
<table><tr><th style="width:62px">Date</th><th>Work carried out</th><th style="width:90px">Vendor</th><th style="width:55px">At hours</th><th style="text-align:right;width:70px">Cost (PKR)</th></tr>${svcRows}</table>

<h2>Analysis – what to look at</h2>
<div class="box"><ul>${flagsHtml || "<li>Nothing unusual found.</li>"}</ul></div>
<div class="foot"><span>Unze Group Cockpit · Generators · ${title}</span><span>All figures calculated in the database from the Diesel Log and Maintenance Log</span></div>
</div></body></html>`;
}
