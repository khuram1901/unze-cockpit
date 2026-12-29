"use client";
import React, { useCallback, useEffect, useState } from "react";
import { COLOURS, kpiGrid, SkeletonRows, ErrorBanner } from "../../lib/SharedUI";
import { formatDateUK, formatDateTimeUK } from "../../lib/dateUtils";
import { Btn, Kpi, Panel, StatusChip, Table, getJson, postAction, pkr, int, monthLabel, type Overview } from "./shared";

type Exceptions = {
  issues: { status: string; bank_short: string | null; group_code: string | null; mid: string | null; branch_name: string | null; card_bank_name: string | null; swipes: number; discount: number }[];
  voids: { void_ref: string; original_ref: string; redeem_at: string; branch_name: string; bank_short: string; original_bill: number | null; original_discount: number | null }[];
  card_bank_mismatch: { claimed_from: string; card_bank_name: string; swipes: number; discount: number }[];
  no_apr_code: { bank_short: string; swipes: number; discount: number; bank_owes: number; likely_duplicates: number }[];
};

const ISSUE_TEXT: Record<string, string> = {
  no_share: "No share valid on the swipe date (alliance ended, not started, or not set) — NOT in any claim until you set one",
  unknown_mid: "Unknown terminal (MID) — NOT in any claim",
  unknown_bank: "Bank not recognised — NOT in any claim",
  not_eligible: "Card belongs to a bank with no alliance on this offer (e.g. a foreign card) — NOT in any claim",
};

export default function OverviewTab({ month, canManage, tick, onChanged, onGoto, toast }: {
  month: string; canManage: boolean; tick: number; onChanged: () => void; onGoto: (t: string) => void; toast: (m: string, t?: "success" | "error" | "info" | "warning") => void;
}) {
  const [ov, setOv] = useState<Overview | null>(null);
  const [ex, setEx] = useState<Exceptions | null>(null);
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    setErr("");
    try {
      const [a, b] = await Promise.all([getJson<Overview>("overview", { month }), getJson<Exceptions>("exceptions", { month })]);
      setOv(a.data); setEx(b.data);
    } catch (e) { setErr(e instanceof Error ? e.message : "Failed to load"); }
  }, [month]);
  useEffect(() => { setOv(null); void load(); }, [load, tick]);

  if (err) return <ErrorBanner message={err} onRetry={load} />;
  if (!ov || !ex) return <SkeletonRows count={5} />;

  const hasClaims = ov.banks.some((b) => b.claims.length > 0);
  const issues = ex.issues;

  async function generate() {
    setBusy(true);
    try {
      const r = await postAction<{ generated: unknown[]; skipped: { bank: string; reason: string }[] }>("generate_claims", { month });
      toast(`${r.generated.length} claim(s) generated${r.skipped.length ? `, ${r.skipped.length} left as they were (${r.skipped.map((s) => s.bank).join(", ")})` : ""}.`, "success");
      onChanged(); onGoto("claims");
    } catch (e) { toast(e instanceof Error ? e.message : "Failed", "error"); }
    setBusy(false);
  }

  const step = (n: number, title: string, done: boolean, detail: string) => (
    <div style={{ flex: "1 1 180px", minWidth: 0, display: "flex", gap: 10, alignItems: "flex-start" }}>
      <div style={{ width: 26, height: 26, flex: "0 0 26px", borderRadius: 13, display: "flex", alignItems: "center", justifyContent: "center", fontSize: 12, fontWeight: 700, color: done ? "white" : COLOURS.SLATE, background: done ? COLOURS.GREEN : COLOURS.TRACK }}>{done ? "✓" : n}</div>
      <div style={{ minWidth: 0 }}>
        <div style={{ fontSize: 13, fontWeight: 600, color: COLOURS.NAVY }}>{title}</div>
        <div style={{ fontSize: 12, color: COLOURS.SLATE }}>{detail}</div>
      </div>
    </div>
  );

  return (
    <>
      <Panel title={`${monthLabel(month)} — where we are`}>
        <div style={{ display: "flex", gap: 14, flexWrap: "wrap" }}>
          {step(1, "Upload the bank files", ov.uploads.length > 0, ov.uploads.length ? `${ov.uploads.length} file(s) loaded` : "None yet")}
          {step(2, "Confirm the shares", !!ov.confirmed, ov.confirmed ? `By ${ov.confirmed.by.split("@")[0]}, ${formatDateTimeUK(ov.confirmed.at)}` : "Check each bank's % first")}
          {step(3, "Generate the claims", hasClaims, hasClaims ? "Claims ready" : "One file per bank per company")}
          {step(4, "Send & track payment", ov.banks.some((b) => b.claims.some((c) => c.status !== "draft")), "Claims tab")}
        </div>
        {canManage && (
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginTop: 14 }}>
            {ov.uploads.length === 0 && <Btn onClick={() => onGoto("uploads")}>Upload files</Btn>}
            {ov.uploads.length > 0 && !ov.confirmed && <Btn onClick={() => onGoto("shares")}>Review &amp; confirm shares</Btn>}
            {ov.confirmed && <Btn onClick={generate} disabled={busy}>{hasClaims ? "Regenerate draft claims" : "Generate claims"}</Btn>}
            {hasClaims && <Btn kind="ghost" onClick={() => onGoto("claims")}>Go to claims</Btn>}
          </div>
        )}
      </Panel>

      {issues.length > 0 && (
        <Panel tone="bad" title="⚠ Some swipes need your attention">
          <Table
            head={["Problem", "Bank", "Where", "Swipes", "Discount"]}
            right={[3, 4]}
            rows={issues.map((i) => [
              ISSUE_TEXT[i.status] ?? i.status,
              i.bank_short ?? i.card_bank_name ?? "—",
              i.branch_name ?? i.mid ?? "—",
              int(i.swipes), pkr(i.discount),
            ])}
          />
          {canManage && <div style={{ marginTop: 10 }}><Btn kind="ghost" small onClick={() => onGoto("shares")}>Open Shares to fix</Btn></div>}
        </Panel>
      )}

      <div style={{ display: "grid", gridTemplateColumns: kpiGrid(160), gap: 12, marginBottom: 16 }}>
        <Kpi label="Swipes claimed" value={int(ov.totals.swipes)} />
        <Kpi label="Total discount given" value={pkr(ov.totals.discount)} sub="What the customers saved" />
        <Kpi label="Banks owe us" value={pkr(ov.totals.bank_owes)} tone="good" />
        <Kpi label="Unze carries" value={pkr(ov.totals.we_carry)} tone="warn" sub="Our own share of the discount" />
        <Kpi label="Received so far" value={pkr(ov.totals.paid)} />
      </div>

      <Panel title="By bank">
        <Table
          head={["Bank", "Swipes", "Discount", "Bank owes", "We carry", "Claim"]}
          right={[1, 2, 3, 4]}
          empty="No data for this month yet — upload the bank files."
          rows={ov.banks.map((b) => [
            <strong key="n">{b.short_name}</strong>, int(b.swipes), pkr(b.discount), pkr(b.bank_owes), pkr(b.we_carry),
            b.claims.length ? <div key="c" style={{ display: "grid", gap: 4 }}>{b.claims.map((c) => <span key={c.claim_id} style={{ display: "inline-flex", gap: 6, alignItems: "center" }}><StatusChip status={c.status} /><span style={{ fontSize: 12, color: COLOURS.SLATE }}>{c.group_label ?? c.claim_no}</span></span>)}</div> : <span key="c" style={{ color: COLOURS.SLATE }}>—</span>,
          ])}
        />
      </Panel>

      {ex.voids.length > 0 && (
        <Panel title="Voided swipes (removed from claims)">
          <Table
            head={["When", "Branch", "Bank", "Bill cancelled", "Discount cancelled"]}
            right={[3, 4]}
            rows={ex.voids.map((v) => [v.redeem_at, v.branch_name, v.bank_short, v.original_bill == null ? "original not in this month" : pkr(v.original_bill), v.original_discount == null ? "—" : pkr(v.original_discount)])}
          />
        </Panel>
      )}

      {ex.card_bank_mismatch.length > 0 && (
        <Panel title="Card bank differs from the offer's bank" right={<span style={{ fontSize: 12, color: COLOURS.SLATE }}>Claimed under the offer's bank — shown so you can see it</span>}>
          <Table
            head={["Claimed under", "Card says", "Swipes", "Discount"]}
            right={[2, 3]}
            rows={ex.card_bank_mismatch.map((m) => [m.claimed_from, m.card_bank_name || "—", int(m.swipes), pkr(m.discount)])}
          />
        </Panel>
      )}

      {ex.no_apr_code && ex.no_apr_code.length > 0 && (
        <Panel title="No approval code — NOT claimed" right={<span style={{ fontSize: 12, color: COLOURS.SLATE }}>Left out of every claim: no approval code means not approved</span>}>
          <Table
            head={["Bank", "Swipes", "Possible repeats", "Discount", "Left out (bank share)"]}
            right={[1, 2, 3, 4]}
            rows={ex.no_apr_code.map((n) => [n.bank_short, int(n.swipes), int(n.likely_duplicates), pkr(n.discount), pkr(n.bank_owes)])}
          />
        </Panel>
      )}

      <Panel title="Files behind these numbers">
        <Table
          head={["Portal user", "Period", "Rows", "Uploaded"]}
          right={[2]}
          empty="No files."
          rows={ov.uploads.map((u) => [u.source, `${formatDateUK(u.period_from)} – ${formatDateUK(u.period_to)}`, int(u.rows), `${formatDateTimeUK(u.uploaded_at)} · ${u.uploaded_by.split("@")[0]}`])}
        />
      </Panel>
    </>
  );
}
