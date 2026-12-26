"use client";
import { useState } from "react";
import { ErrorBanner } from "../lib/SharedUI";
import { daysAgoISO, todayPakistanISO } from "../lib/dateUtils";
import { Loading, Pills, useCctv } from "./shared";
import { Insights, Kpis, SiteCards, type Dash } from "./Overview";

export default function DashboardTab() {
  const [days, setDays] = useState("30");
  const { data, err, reload } = useCctv<Dash>("dashboard", new URLSearchParams({ from: daysAgoISO(Number(days) - 1), to: todayPakistanISO() }).toString());
  if (err) return <ErrorBanner message={err} onRetry={reload} />;
  if (!data) return <Loading />;
  return (
    <div style={{ display: "grid", gap: 14 }}>
      <Pills options={[["7", "7 days"], ["30", "30 days"], ["90", "90 days"], ["365", "12 months"]]} value={days} onChange={setDays} />
      <Kpis d={data} /><SiteCards d={data} /><Insights d={data} live />
    </div>
  );
}
