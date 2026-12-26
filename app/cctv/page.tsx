"use client";
import { useEffect, useState } from "react";
import AuthWrapper from "../lib/AuthWrapper";
import { useRequireCapability } from "../lib/useRouteGuard";
import { canEnterCctv, canFixCctv, canViewCctv } from "../lib/permissions";
import { COLOURS, RADII, SectionTitle, useToast } from "../lib/SharedUI";
import { Loading, Pills, muted } from "./shared";
import DashboardTab from "./DashboardTab";
import ChecksTab from "./ChecksTab";
import FaultsTab from "./FaultsTab";
import IncidentsTab from "./IncidentsTab";
import HandoverPanel from "./HandoverPanel";
import ReportsTab from "./ReportsTab";
import SetupTab from "./SetupTab";

const TABS: [string, string][] = [["dashboard", "Dashboard"], ["checks", "Shift checks"], ["faults", "Faults"], ["incidents", "Incidents"], ["handover", "Handover"], ["reports", "Reports"], ["setup", "Cameras and settings"]];

export default function CctvPage() {
  const { checking, ctx } = useRequireCapability("cctv");
  const { show, element } = useToast();
  const [tab, setTab] = useState("");
  const full = !!ctx && canViewCctv(ctx);

  // Emails link straight to a tab: /cctv?tab=faults
  useEffect(() => {
    if (checking) return;
    const asked = new URLSearchParams(window.location.search).get("tab") ?? "";
    setTab(!full ? "faults" : TABS.some(([k]) => k === asked) ? asked : "dashboard");
  }, [checking, full]);

  return (
    <AuthWrapper>
      <main style={{ padding: "16px 16px 40px", maxWidth: 1280, minWidth: 0 }}>
        {checking || !ctx || !tab ? <Loading /> : (
          <>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 10, flexWrap: "wrap", marginBottom: 12 }}>
              <div><SectionTitle title={full ? "CCTV" : "CCTV faults"} style={{ margin: 0 }} />{!full && <div style={{ ...muted, marginTop: 4 }}>Fix it, then mark it fixed. The CCTV team confirms the picture is back.</div>}</div>
              {canEnterCctv(ctx) && <a href="/cctv/check" style={{ background: COLOURS.NAVY, color: "white", padding: "10px 18px", borderRadius: RADII.SM, fontSize: 14, fontWeight: 600, textDecoration: "none" }}>Start shift check</a>}
            </div>
            {full && <div style={{ marginBottom: 16 }}><Pills options={TABS} value={tab} onChange={(t) => { setTab(t); window.history.replaceState(null, "", `/cctv?tab=${t}`); }} /></div>}
            {tab === "dashboard" && <DashboardTab />}
            {tab === "checks" && <ChecksTab />}
            {tab === "faults" && <FaultsTab canFix={full || canFixCctv(ctx)} canConfirm={canEnterCctv(ctx)} toast={show} />}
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
