"use client";
import React, { useCallback, useEffect, useRef, useState } from "react";
import { COLOURS, SkeletonRows, ErrorBanner } from "../../lib/SharedUI";
import { authFetch } from "../../lib/supabase";
import { formatDateUK, formatDateTimeUK } from "../../lib/dateUtils";
import { Btn, Chip, Panel, Table, API, getJson, int, monthLabel } from "./shared";

type Checked = {
  source: string; period_from: string; period_to: string; rows: number; skipped: number; file_name: string;
  check: { same_period: { id: string; rows: number; uploaded_at: string; uploaded_by: string } | null; overlap: { id: string; period_from: string; period_to: string } | null; sent_claims: number };
};
type UploadRow = { id: string; source: string; month: string; period_from: string; period_to: string; rows: number; file: string; status: string; uploaded_by: string; uploaded_at: string };

export function UploadPanel({ onChanged, toast, onClose }: {
  onChanged: (month?: string) => void; toast: (m: string, t?: "success" | "error" | "info" | "warning") => void; onClose: () => void;
}) {
  const [file, setFile] = useState<File | null>(null);
  const [chk, setChk] = useState<Checked | null>(null);
  const [replace, setReplace] = useState(false);
  const [busy, setBusy] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

  async function send(mode: "check" | "import", f: File) {
    const fd = new FormData();
    fd.append("file", f); fd.append("mode", mode); if (replace) fd.append("replace", "1");
    const res = await authFetch(`${API}/upload`, { method: "POST", body: fd });
    const j = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(j.error || `Upload failed (${res.status})`);
    return j.data;
  }

  async function pick(f: File | null) {
    setFile(f); setChk(null); setReplace(false);
    if (!f) return;
    setBusy(true);
    try { setChk(await send("check", f)); } catch (e) { toast(e instanceof Error ? e.message : "Could not read the file", "error"); setFile(null); if (inputRef.current) inputRef.current.value = ""; }
    setBusy(false);
  }
  async function doImport() {
    if (!file) return;
    setBusy(true);
    try {
      const d = await send("import", file);
      toast(`Imported ${int(d.result?.rows ?? d.rows)} rows from ${d.source}.${d.result?.duplicates_skipped ? ` ${int(d.result.duplicates_skipped)} rows already uploaded elsewhere were skipped.` : ""}`, "success");
      const m = d.result?.month as string | undefined;
      setFile(null); setChk(null); setReplace(false); if (inputRef.current) inputRef.current.value = "";
      onChanged(m); onClose();
    } catch (e) { toast(e instanceof Error ? e.message : "Import failed", "error"); }
    setBusy(false);
  }

  const blocked = !!chk && (!!chk.check.overlap || (!!chk.check.same_period && chk.check.sent_claims > 0));
  const needsReplace = !!chk?.check.same_period;

  return (
        <Panel title="Upload a bank file">
          <p style={{ margin: "0 0 10px", fontSize: 13, color: COLOURS.INK_700 }}>Upload the “Discount Transactions” .xls exactly as downloaded from the bank portal — one file per portal user (Baranh, Haute Dolci, Elysian Sweets, Islamabad…). The dates and the branch list are read from the file itself.</p>
          <input ref={inputRef} type="file" accept=".xls,.xlsx" onChange={(e) => void pick(e.target.files?.[0] ?? null)} style={{ display: "none" }} />
          <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
            <Btn onClick={() => inputRef.current?.click()} disabled={busy}>{file ? "Choose a different file" : "1. Choose file"}</Btn>
            <span style={{ fontSize: 13, color: file ? COLOURS.NAVY : COLOURS.SLATE, wordBreak: "break-all" }}>{file ? file.name : "No file chosen yet"}</span>
          </div>
          {busy && !chk && <p style={{ fontSize: 13, color: COLOURS.SLATE }}>Reading file…</p>}
          {chk && (
            <div style={{ marginTop: 14, padding: 12, border: `1px solid ${COLOURS.HAIRLINE}`, borderRadius: 10, background: COLOURS.CARD_ALT }}>
              <div style={{ fontSize: 14, fontWeight: 600, color: COLOURS.NAVY }}>{chk.source}</div>
              <div style={{ fontSize: 13, color: COLOURS.INK_700, marginTop: 2 }}>
                {formatDateUK(chk.period_from)} – {formatDateUK(chk.period_to)} · {int(chk.rows)} rows{chk.skipped ? ` · ${chk.skipped} blank/summary rows ignored` : ""}
              </div>
              {chk.check.overlap && <p style={{ fontSize: 13, color: COLOURS.RED, margin: "8px 0 0" }}>⚠ A different upload for “{chk.source}” already covers {formatDateUK(chk.check.overlap.period_from)} – {formatDateUK(chk.check.overlap.period_to)}, which overlaps these dates. It can't be added on top.</p>}
              {chk.check.same_period && !chk.check.overlap && (
                <div style={{ marginTop: 8 }}>
                  <p style={{ fontSize: 13, color: COLOURS.AMBER, margin: "0 0 6px" }}>This period was already uploaded on {formatDateTimeUK(chk.check.same_period.uploaded_at)} ({int(chk.check.same_period.rows)} rows).</p>
                  {chk.check.sent_claims > 0
                    ? <p style={{ fontSize: 13, color: COLOURS.RED, margin: 0 }}>A claim for this month has already been sent to a bank, so it can't be replaced.</p>
                    : <label style={{ fontSize: 13, display: "flex", gap: 8, alignItems: "center" }}><input type="checkbox" checked={replace} onChange={(e) => setReplace(e.target.checked)} /> Replace it with this file (draft claims for the month will be removed)</label>}
                </div>
              )}
            </div>
          )}
          <div style={{ display: "flex", gap: 8, marginTop: 14, alignItems: "center", flexWrap: "wrap" }}>
            <Btn onClick={doImport} disabled={!chk || busy || blocked || (needsReplace && !replace)}>{busy && chk ? "Importing…" : "2. Import this file"}</Btn>
            {!chk && <span style={{ fontSize: 12, color: COLOURS.SLATE }}>Choose a file first — it is checked before anything is saved.</span>}
            {chk && <Btn kind="ghost" onClick={() => { setFile(null); setChk(null); if (inputRef.current) inputRef.current.value = ""; }}>Clear</Btn>}
          </div>
        </Panel>
  );
}

export default function UploadsTab({ tick }: { tick: number }) {
  const [list, setList] = useState<UploadRow[] | null>(null);
  const [err, setErr] = useState("");
  const load = useCallback(async () => {
    setErr("");
    try { setList((await getJson<UploadRow[]>("uploads")).data); } catch (e) { setErr(e instanceof Error ? e.message : "Failed"); }
  }, []);
  useEffect(() => { void load(); }, [load, tick]);
  if (err) return <ErrorBanner message={err} onRetry={load} />;
  return (
    <>
      <Panel title="Uploaded files">
        {!list ? <SkeletonRows count={3} /> : (
          <Table
            head={["Month", "Portal user", "Period", "Rows", "Status", "Uploaded"]}
            right={[3]}
            empty="Nothing uploaded yet."
            rows={list.map((u) => [
              monthLabel(u.month), u.source, `${formatDateUK(u.period_from)} – ${formatDateUK(u.period_to)}`, int(u.rows),
              u.status === "active" ? <Chip key="s" text="In use" fg={COLOURS.GREEN} bg={COLOURS.SUCCESS_SOFT} /> : <Chip key="s" text="Replaced" fg={COLOURS.SLATE} bg={COLOURS.TRACK} />,
              `${formatDateTimeUK(u.uploaded_at)} · ${u.uploaded_by.split("@")[0]}`,
            ])}
          />
        )}
      </Panel>
    </>
  );
}
