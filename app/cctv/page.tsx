"use client";
import { useEffect, useState } from "react";
import AuthWrapper from "../lib/AuthWrapper";
import { useRequireCapability } from "../lib/useRouteGuard";
import { canEnterCctv, canFixCctv, canSeeCctv, type CctvSection } from "../lib/permissions";
import { COLOURS, RADII, SectionTitle, useToast } from "../lib/SharedUI";
import { Loading, Pills, muted } from "./shared";
import DashboardTab from "./DashboardTab";
import ChecksTab from "./ChecksTab";
import FaultsTab from "./FaultsTab";
import IncidentsTab from "./IncidentsTab";
import HandoverPanel from "./HandoverPanel";
import ReportsTab from "./ReportsTab";
import SetupTab from "./SetupTab";

const TABS: [CctvSection, string][] = [["dashboard", "Dashboard"], ["checks", "Shift checks"], ["faults", "Faults"], ["incidents", "Incidents"], ["handover", "Handover"], ["reports", "Reports"], ["setup", "Cameras and settings"]];

export default function CctvPage() {
  const { checking, ctx } = useRequireCapability("cctv");
  const { show, element } = useToast();
  const [tab, setTab] = useState("");
  const tabs = ctx ? TABS.filter(([k]) => canSeeCctv(ctx, k)) : []; // only the sections this person may see
  const allowed = tabs.map(([k]) => k).join(",");
  const faultsOnly = allowed === "faults";

  // Emails link straight to a tab: /cctv?tab=faults
  useEffect(() => {
    if (checking) return;
    const asked = new URLSearchParams(window.location.search).get("tab") ?? "";
    const mine = allowed.split(",");
    setTab(mine.includes(asked) ? asked : mine[0]);
  }, [checking, allowed]);

  return (
    <AuthWrapper>
      <main style={{ padding: "16px 16px 40px", maxWidth: 1280, minWidth: 0 }}>
        {checking || !ctx || !tab ? <Loading /> : (
          <>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 10, flexWrap: "wrap", marginBottom: 12 }}>
              <div><SectionTitle title={tabs.length === 1 ? `CCTV ${tabs[0][1].toLowerCase()}` : "CCTV"} style={{ margin: 0 }} />{faultsOnly && canFixCctv(ctx) && <div style={{ ...muted, marginTop: 4 }}>Fix it, then mark it fixed. The CCTV team confirms the picture is back.</div>}</div>
              {canEnterCctv(ctx) && <a href="/cctv/check" style={{ background: COLOURS.NAVY, color: "white", padding: "10px 18px", borderRadius: RADII.SM, fontSize: 14, fontWeight: 600, textDecoration: "none" }}>Start shift check</a>}
            </div>
            {tabs.length > 1 && <div style={{ marginBottom: 16 }}><Pills options={tabs} value={tab} onChange={(t) => { setTab(t); window.history.replaceState(null, "", `/cctv?tab=${t}`); }} /></div>}
            {tab === "dashboard" && <DashboardTab />}
            {tab === "checks" && <ChecksTab />}
            {tab === "faults" && <FaultsTab canFix={canFixCctv(ctx)} canConfirm={canEnterCctv(ctx)} toast={show} />}
            {tab === "incidents" && <IncidentsTab toast={show} />}
            {tab === "handover" && <HandoverPanel canAct={canEnterCctv(ctx)} toast={show} />}
            {tab === "reports" && <ReportsTab />}
            {tab === "setup" && <SetupTab toast={show} />}
          </>
        )}
      </main>
      {element}
    </AuthWrapper>
  );
}
