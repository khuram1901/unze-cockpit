"use client";
import React, { useCallback, useEffect, useState } from "react";
import { COLOURS, kpiGrid, SkeletonRows, ErrorBanner } from "../../lib/SharedUI";
import { formatDateUK } from "../../lib/dateUtils";
import { Kpi, Panel, Table, getJson, pkr, int, pct } from "./shared";

type Data = {
  kpis: { swipes: number; bill: number; discount: number; bank_owes: number; we_carry: number; avg_bill: number; discount_rate_pct: number; bank_cover_pct: number; distinct_cards: number; cap_hits: number; cap_hit_discount: number };
  funnel: { status: string; swipes: number; bill: number }[];
  by_bank: { bank_short: string; swipes: number; bill: number; discount: number; bank_owes: number; we_carry: number; discount_rate_pct: number }[];
  by_offer: { discount_name: string; bank_short: string; swipes: number; bill: number; discount: number; bank_owes: number; we_carry: number; cap_hits: number }[];
  by_day: { day: string; swipes: number; bill: number; discount: number; we_carry: number }[];
  by_hour: { hour: number; swipes: number; discount: number }[];
  top_cards: { card_number: string; bank_short: string; swipes: number; discount: number; bank_owes: number; pct_of_total: number }[];
  repeat_cards: { cards: number; swipes: number; discount: number };
};

const FUNNEL: Record<string, string> = {
  counted: "Counted — claimed from banks", declined: "Declined by the bank", not_availed: "Offer not availed (no discount)",
  voided: "Voided / cancelled", no_approval: "No approval code — not claimed", not_eligible: "Foreign / unrecognised card on a non-HBL offer — not claimed", no_discount: "Authorised but zero discount",
};

// Bars are scaled by the largest value in the series (display scaling only).
function Bars({ items, valueKey, label, fmt }: { items: Record<string, number | string>[]; valueKey: string; label: (r: Record<string, number | string>) => string; fmt: (n: number) => string }) {
  const max = Math.max(1, ...items.map((i) => Number(i[valueKey])));
  return (
    <div style={{ display: "flex", alignItems: "flex-end", gap: 2, height: 110, overflowX: "auto" }}>
      {items.map((i, idx) => (
        <div key={idx} title={`${label(i)}: ${fmt(Number(i[valueKey]))}`} style={{ flex: "1 0 10px", minWidth: 10, display: "flex", flexDirection: "column", justifyContent: "flex-end", height: "100%" }}>
          <div style={{ background: COLOURS.BLUE, opacity: 0.85, height: `${Math.max(2, (Number(i[valueKey]) / max) * 100)}%`, borderRadius: "3px 3px 0 0" }} />
        </div>
      ))}
    </div>
  );
}

export default function AnalysisTab({ month, tick }: { month: string; tick: number }) {
  const [d, setD] = useState<Data | null>(null);
  const [err, setErr] = useState("");
  const load = useCallback(async () => {
    setErr("");
    try { setD((await getJson<Data>("analysis", { month })).data); } catch (e) { setErr(e instanceof Error ? e.message : "Failed"); }
  }, [month]);
  useEffect(() => { setD(null); void load(); }, [load, tick]);

  if (err) return <ErrorBanner message={err} onRetry={load} />;
  if (!d) return <SkeletonRows count={5} />;
  const k = d.kpis;
  if (!k.swipes) return <Panel><p style={{ margin: 0, fontSize: 13, color: COLOURS.SLATE }}>No data for this month yet.</p></Panel>;

  return (
    <>
      <div style={{ display: "grid", gridTemplateColumns: kpiGrid(160), gap: 12, marginBottom: 16 }}>
        <Kpi label="Swipes" value={int(k.swipes)} sub={`${int(k.distinct_cards)} different cards`} />
        <Kpi label="Average bill" value={pkr(k.avg_bill)} />
        <Kpi label="Discount as % of sales" value={pct(k.discount_rate_pct, 1)} sub="Average across all offers" />
        <Kpi label="Banks pay of discount" value={pct(k.bank_cover_pct, 1)} tone="good" sub={`We carry ${pkr(k.we_carry)}`} />
        <Kpi label="Hit the cap" value={int(k.cap_hits)} tone={k.cap_hits ? "warn" : undefined} sub={`${pkr(k.cap_hit_discount)} of discount`} />
      </div>

      <Panel title="What happened to every swipe">
        <Table head={["Outcome", "Swipes", "Bill value"]} right={[1, 2]} rows={d.funnel.map((f) => [FUNNEL[f.status] ?? f.status, int(f.swipes), pkr(f.bill)])} />
      </Panel>

      <Panel title="By bank">
        <Table head={["Bank", "Swipes", "Sales", "Discount", "Discount %", "Bank owes", "We carry"]} right={[1, 2, 3, 4, 5, 6]}
          rows={d.by_bank.map((b) => [b.bank_short, int(b.swipes), pkr(b.bill), pkr(b.discount), pct(b.discount_rate_pct, 1), pkr(b.bank_owes), pkr(b.we_carry)])} />
      </Panel>

      <Panel title="By offer" right={<span style={{ fontSize: 12, color: COLOURS.SLATE }}>“Cap” = swipes where the offer's maximum discount was reached</span>}>
        <Table head={["Offer", "Bank", "Swipes", "Discount", "Bank owes", "We carry", "Cap hits"]} right={[2, 3, 4, 5, 6]}
          rows={d.by_offer.map((o) => [o.discount_name, o.bank_short, int(o.swipes), pkr(o.discount), pkr(o.bank_owes), pkr(o.we_carry), int(o.cap_hits)])} />
      </Panel>

      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 340px), 1fr))", gap: 16 }}>
        <Panel title="Discount by day">
          <Bars items={d.by_day as unknown as Record<string, number | string>[]} valueKey="discount" label={(r) => formatDateUK(String(r.day))} fmt={pkr} />
          <p style={{ fontSize: 12, color: COLOURS.SLATE, margin: "8px 0 0" }}>Hover a bar for the date and amount.</p>
        </Panel>
        <Panel title="Swipes by hour of day">
          <Bars items={d.by_hour as unknown as Record<string, number | string>[]} valueKey="swipes" label={(r) => `${r.hour}:00`} fmt={int} />
          <p style={{ fontSize: 12, color: COLOURS.SLATE, margin: "8px 0 0" }}>From 00:00 to 23:00, left to right.</p>
        </Panel>
      </div>

      <Panel title="Cards using the offers the most" right={<span style={{ fontSize: 12, color: COLOURS.SLATE }}>{int(d.repeat_cards.cards)} cards used 5+ times ({pkr(d.repeat_cards.discount)} of discount)</span>}>
        <Table head={["Card", "Bank", "Swipes", "Discount", "Share of total"]} right={[2, 3, 4]}
          rows={d.top_cards.map((c) => [<span key="c" style={{ fontFamily: "var(--font-mono, monospace)" }}>{c.card_number}</span>, c.bank_short, int(c.swipes), pkr(c.discount), pct(c.pct_of_total, 1)])} />
      </Panel>
    </>
  );
}
