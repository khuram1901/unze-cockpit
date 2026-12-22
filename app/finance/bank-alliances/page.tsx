"use client";

import { useCallback, useEffect, useState } from "react";
import AuthWrapper from "../../lib/AuthWrapper";
import { useRequireCapability } from "../../lib/useRouteGuard";
import { useMobile } from "../../lib/useMobile";
import { COLOURS, RADII, PageHeader, SectionTitle, useToast, ErrorBanner } from "../../lib/SharedUI";
import { getJson, monthLabel } from "./shared";
import OverviewTab from "./OverviewTab";
import ClaimsTab from "./ClaimsTab";
import BranchesTab from "./BranchesTab";
import AnalysisTab from "./AnalysisTab";
import SharesTab from "./SharesTab";
import TrackerTab from "./TrackerTab";
import UploadsTab, { UploadPanel } from "./UploadsTab";

const TABS: { key: string; label: string; needsMonth: boolean }[] = [
  { key: "overview", label: "Overview", needsMonth: true },
  { key: "claims", label: "Claims & payments", needsMonth: false },
  { key: "tracker", label: "Receivables tracker", needsMonth: false },
  { key: "branches", label: "Branches", needsMonth: true },
  { key: "analysis", label: "Sales analysis", needsMonth: true },
  { key: "shares", label: "Shares & banks", needsMonth: true },
  { key: "uploads", label: "Upload history", needsMonth: false },
];

export default function BankAlliancesPage() {
  const { checking } = useRequireCapability("bank_alliances");
  const isMobile = useMobile();
  const { show, element: toastEl } = useToast();

  const [months, setMonths] = useState<string[] | null>(null);
  const [month, setMonth] = useState("");
  const [listMonth, setListMonth] = useState(""); // "" = all months (Claims and Upload history tabs)
  const [canManage, setCanManage] = useState(false);
  const [isAdmin, setIsAdmin] = useState(false);
  const [tab, setTab] = useState("overview");
  const [tick, setTick] = useState(0);
  const [err, setErr] = useState("");
  const [showUpload, setShowUpload] = useState(false);

  const loadMonths = useCallback(async (select?: string) => {
    setErr("");
    try {
      const r = await getJson<string[]>("months");
      setMonths(r.data); setCanManage(r.canManage); setIsAdmin(!!r.isAdmin);
      setMonth((cur) => (select && r.data.includes(select) ? select : cur && r.data.includes(cur) ? cur : r.data[0] ?? ""));
    } catch (e) { setErr(e instanceof Error ? e.message : "Failed to load"); }
  }, []);
  useEffect(() => { if (!checking) void loadMonths(); }, [checking, loadMonths]);

  const changed = useCallback((m?: string) => { setTick((t) => t + 1); void loadMonths(m); }, [loadMonths]);
  const toast = show;

  if (checking) return <AuthWrapper><main style={{ padding: "14px 18px" }}><p style={{ color: COLOURS.SLATE }}>Checking permissions…</p></main></AuthWrapper>;

  const cur = TABS.find((t) => t.key === tab) ?? TABS[0];
  const noData = months !== null && months.length === 0;

  return (
    <AuthWrapper>
      <main style={{ padding: isMobile ? "12px 14px" : "20px 24px", maxWidth: "100%", minWidth: 0 }}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", flexWrap: "wrap", gap: 10, marginBottom: 12 }}>
          <PageHeader />
          {canManage && (
            <button type="button" onClick={() => setShowUpload((v) => !v)} style={{
              padding: "5px 13px", borderRadius: RADII.PILL, fontSize: 12, fontWeight: 600, cursor: "pointer",
              border: `1px solid ${showUpload ? COLOURS.NAVY : COLOURS.HAIRLINE}`,
              background: showUpload ? COLOURS.NAVY : COLOURS.CARD, color: showUpload ? "white" : COLOURS.INK_700,
            }}>{showUpload ? "Close upload" : "Upload bank file"}</button>
          )}
        </div>
        <SectionTitle title="Bank Alliances" style={{ margin: "0 0 2px" }} />
        <p style={{ fontSize: 13, color: COLOURS.SLATE, margin: "0 0 14px" }}>Card-discount claims on Baranh, K&amp;K Jhang, Haute Dolci and Elysian Sweets — what each bank owes us, and whether it has paid.</p>

        {showUpload && canManage && (
          <UploadPanel toast={toast} onClose={() => setShowUpload(false)} onChanged={(m) => { changed(m); if (m) { setMonth(m); setTab("overview"); } }} />
        )}

        {err && <ErrorBanner message={err} onRetry={() => void loadMonths()} />}

        <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center", marginBottom: 14 }}>
          <div style={{ display: "flex", gap: 6, overflowX: "auto", maxWidth: "100%", paddingBottom: 2 }}>
            {TABS.map((t) => (
              <button key={t.key} type="button" onClick={() => setTab(t.key)} style={{
                padding: "7px 14px", borderRadius: RADII.PILL, fontSize: 13, fontWeight: 500, cursor: "pointer", whiteSpace: "nowrap",
                border: `1px solid ${tab === t.key ? COLOURS.NAVY : COLOURS.HAIRLINE}`,
                background: tab === t.key ? COLOURS.NAVY : COLOURS.CARD, color: tab === t.key ? "white" : COLOURS.NAVY,
              }}>{t.label}</button>
            ))}
          </div>
          {months && months.length > 0 && (
            <select value={cur.needsMonth ? month : listMonth} onChange={(e) => (cur.needsMonth ? setMonth(e.target.value) : setListMonth(e.target.value))} aria-label="Month"
              style={{ marginLeft: isMobile ? 0 : "auto", padding: "7px 12px", borderRadius: RADII.PILL, border: `1px solid ${COLOURS.HAIRLINE}`, fontSize: 13, background: COLOURS.CARD, color: COLOURS.NAVY }}>
              {!cur.needsMonth && <option value="">All months</option>}
              {months.map((m) => <option key={m} value={m}>{monthLabel(m)}</option>)}
            </select>
          )}
        </div>

        {months === null && !err && <p style={{ fontSize: 13, color: COLOURS.SLATE }}>Loading…</p>}

        {months !== null && (
          <>
            {tab === "overview" && (noData ? <EmptyState canManage={canManage} onUpload={() => setShowUpload(true)} /> : month && <OverviewTab month={month} canManage={canManage} tick={tick} onChanged={() => changed()} onGoto={setTab} toast={toast} />)}
            {tab === "claims" && <ClaimsTab canManage={canManage} month={listMonth} tick={tick} onChanged={() => changed()} toast={toast} />}
            {tab === "tracker" && <TrackerTab canManage={canManage} month={listMonth} tick={tick} onChanged={() => changed()} toast={toast} />}
            {tab === "branches" && (noData ? <EmptyState canManage={canManage} onUpload={() => setShowUpload(true)} /> : month && <BranchesTab month={month} tick={tick} />)}
            {tab === "analysis" && (noData ? <EmptyState canManage={canManage} onUpload={() => setShowUpload(true)} /> : month && <AnalysisTab month={month} tick={tick} />)}
            {tab === "shares" && (noData ? <EmptyState canManage={canManage} onUpload={() => setShowUpload(true)} /> : month && <SharesTab month={month} canManage={canManage} isAdmin={isAdmin} tick={tick} onChanged={() => changed()} toast={toast} />)}
            {tab === "uploads" && <UploadsTab tick={tick} month={listMonth} />}
          </>
        )}
      </main>
      {toastEl}
    </AuthWrapper>
  );
}

function EmptyState({ canManage, onUpload }: { canManage: boolean; onUpload: () => void }) {
  return (
    <div style={{ border: `1px dashed ${COLOURS.HAIRLINE}`, borderRadius: RADII.CARD, padding: 24, background: COLOURS.CARD, fontSize: 14, color: COLOURS.INK_700 }}>
      <strong style={{ color: COLOURS.NAVY }}>No bank data yet.</strong>
      <p style={{ margin: "6px 0 12px" }}>Upload the monthly “Discount Transactions” files from the bank portal to see what each bank owes.</p>
      {canManage && <button type="button" onClick={onUpload} style={{ background: COLOURS.NAVY, color: "white", border: "none", borderRadius: RADII.PILL, padding: "8px 18px", fontSize: 13, cursor: "pointer" }}>Upload bank file</button>}
    </div>
  );
}
