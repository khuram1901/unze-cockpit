"use client";
import React, { useCallback, useEffect, useState } from "react";
import { COLOURS, kpiGrid, SkeletonRows, ErrorBanner } from "../../lib/SharedUI";
import { Kpi, Panel, Table, getJson, pkr, int, GROUP_LABEL } from "./shared";

type Bk = { bank_short: string; swipes: number; bill: number; discount: number; bank_owes: number; we_carry: number };
type Br = { branch_id: string; branch_name: string; group_code: string; swipes: number; bill: number; discount: number; bank_owes: number; we_carry: number; banks: Bk[] };
type Data = { branches: Br[]; totals: { swipes: number; bill: number; discount: number; bank_owes: number; we_carry: number } };

export default function BranchesTab({ month, tick }: { month: string; tick: number }) {
  const [d, setD] = useState<Data | null>(null);
  const [err, setErr] = useState("");
  const load = useCallback(async () => {
    setErr("");
    try { setD((await getJson<Data>("branches", { month })).data); } catch (e) { setErr(e instanceof Error ? e.message : "Failed"); }
  }, [month]);
  useEffect(() => { setD(null); void load(); }, [load, tick]);

  if (err) return <ErrorBanner message={err} onRetry={load} />;
  if (!d) return <SkeletonRows count={5} />;

  return (
    <>
      <div style={{ display: "grid", gridTemplateColumns: kpiGrid(160), gap: 12, marginBottom: 16 }}>
        <Kpi label="Sales on discount cards" value={pkr(d.totals.bill)} />
        <Kpi label="Discount given" value={pkr(d.totals.discount)} />
        <Kpi label="Banks owe" value={pkr(d.totals.bank_owes)} tone="good" />
        <Kpi label="Unze carries" value={pkr(d.totals.we_carry)} tone="warn" />
      </div>
      {d.branches.length === 0 && <Panel><p style={{ margin: 0, fontSize: 13, color: COLOURS.SLATE }}>No data for this month yet.</p></Panel>}
      {d.branches.map((b) => (
        <Panel key={b.branch_id} title={b.branch_name} right={<span style={{ fontSize: 12, color: COLOURS.SLATE }}>{GROUP_LABEL[b.group_code] ?? b.group_code} · {int(b.swipes)} swipes · banks owe <strong style={{ color: COLOURS.NAVY }}>{pkr(b.bank_owes)}</strong></span>}>
          <Table
            head={["Bank", "Swipes", "Sales", "Discount", "Bank owes", "We carry"]}
            right={[1, 2, 3, 4, 5]}
            rows={[
              ...b.banks.map((k) => [k.bank_short, int(k.swipes), pkr(k.bill), pkr(k.discount), pkr(k.bank_owes), pkr(k.we_carry)]),
              [<strong key="t">Total</strong>, <strong key="s">{int(b.swipes)}</strong>, <strong key="b">{pkr(b.bill)}</strong>, <strong key="d">{pkr(b.discount)}</strong>, <strong key="o">{pkr(b.bank_owes)}</strong>, <strong key="w">{pkr(b.we_carry)}</strong>],
            ]}
          />
        </Panel>
      ))}
    </>
  );
}
