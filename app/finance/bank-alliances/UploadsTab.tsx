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

type Item = {
  id: string; file: File; state: "checking" | "ready" | "error" | "importing" | "done";
  chk?: Checked; err?: string; replace: boolean; note?: string;
};

async function sendFile(mode: "check" | "import", f: File, replace: boolean) {
  const fd = new FormData();
  fd.append("file", f); fd.append("mode", mode); if (replace) fd.append("replace", "1");
  const res = await authFetch(`${API}/upload`, { method: "POST", body: fd });
  const j = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(j.error || `Upload failed (${res.status})`);
  return j.data;
}

const isBlocked = (i: Item) => !!i.chk && (!!i.chk.check.overlap || (!!i.chk.check.same_period && i.chk.check.sent_claims > 0));
const canImport = (i: Item) => i.state === "ready" && !!i.chk && !isBlocked(i) && (!i.chk.check.same_period || i.replace);

export function UploadPanel({ onChanged, toast, onClose }: {
  onChanged: (month?: string) => void; toast: (m: string, t?: "success" | "error" | "info" | "warning") => void; onClose: () => void;
}) {
  const [items, setItems] = useState<Item[]>([]);
  const [busy, setBusy] = useState(false);
  const [drag, setDrag] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

  const patch = (id: string, p: Partial<Item>) => setItems((cur) => cur.map((x) => (x.id === id ? { ...x, ...p } : x)));

  async function addFiles(list: FileList | File[] | null) {
    if (!list) return;
    const picked = Array.from(list).filter((f) => /\.xlsx?$/i.test(f.name));
    if (picked.length < Array.from(list).length) toast("Only .xls / .xlsx files are accepted — others were ignored.", "warning");
    const fresh: Item[] = picked
      .filter((f) => !items.some((x) => x.file.name === f.name && x.file.size === f.size))
      .map((f) => ({ id: `${f.name}-${f.size}-${Math.random().toString(36).slice(2, 7)}`, file: f, state: "checking" as const, replace: false }));
    if (!fresh.length) return;
    setItems((cur) => [...cur, ...fresh]);
    for (const it of fresh) {
      try { patch(it.id, { chk: (await sendFile("check", it.file, false)) as Checked, state: "ready" }); }
      catch (e) { patch(it.id, { state: "error", err: e instanceof Error ? e.message : "Could not read the file" }); }
    }
  }

  async function importAll() {
    setBusy(true);
    let ok = 0, failed = 0, lastMonth: string | undefined;
    for (const it of items) {
      if (!canImport(it)) continue;
      patch(it.id, { state: "importing" });
      try {
        const d = await sendFile("import", it.file, it.replace);
        const dup = d.result?.duplicates_skipped ? ` (${int(d.result.duplicates_skipped)} already uploaded elsewhere were skipped)` : "";
        patch(it.id, { state: "done", note: `Imported ${int(d.result?.rows ?? d.rows)} rows${dup}` });
        lastMonth = (d.result?.month as string | undefined) ?? lastMonth; ok++;
      } catch (e) { patch(it.id, { state: "error", err: e instanceof Error ? e.message : "Import failed" }); failed++; }
    }
    setBusy(false);
    if (ok) toast(`${ok} file${ok === 1 ? "" : "s"} imported${failed ? `, ${failed} failed` : ""}.`, failed ? "warning" : "success");
    if (ok) onChanged(lastMonth);
    if (ok && !failed) onClose();
  }

  const ready = items.filter(canImport).length;
  const checking = items.some((i) => i.state === "checking");

  return (
    <Panel title="Upload bank files">
      <p style={{ margin: "0 0 10px", fontSize: 13, color: COLOURS.INK_700 }}>Upload the “Discount Transactions” .xls files exactly as downloaded from the bank portal — you can add several at once (Baranh, Haute Dolci, Elysian Sweets and Islamabad). The dates and branches are read from each file, and every file is checked before anything is saved.</p>
      <input ref={inputRef} type="file" multiple accept=".xls,.xlsx" onChange={(e) => { void addFiles(e.target.files); if (inputRef.current) inputRef.current.value = ""; }} style={{ display: "none" }} />
      <div
        onDragOver={(e) => { e.preventDefault(); setDrag(true); }}
        onDragLeave={() => setDrag(false)}
        onDrop={(e) => { e.preventDefault(); setDrag(false); void addFiles(e.dataTransfer.files); }}
        onClick={() => inputRef.current?.click()}
        role="button" tabIndex={0}
        onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") inputRef.current?.click(); }}
        style={{
          border: `2px dashed ${drag ? COLOURS.NAVY : COLOURS.HAIRLINE}`, background: drag ? COLOURS.CARD_ALT : COLOURS.CARD,
          borderRadius: 12, padding: "22px 14px", textAlign: "center", cursor: "pointer",
        }}
      >
        <div style={{ fontSize: 14, fontWeight: 600, color: COLOURS.NAVY }}>Drag &amp; drop your files here</div>
        <div style={{ fontSize: 12, color: COLOURS.SLATE, margin: "4px 0 10px" }}>or</div>
        <Btn disabled={busy}>1. Choose files</Btn>
      </div>

      {items.length > 0 && (
        <div style={{ display: "flex", flexDirection: "column", gap: 8, marginTop: 14 }}>
          {items.map((it) => (
            <div key={it.id} style={{ padding: 12, border: `1px solid ${COLOURS.HAIRLINE}`, borderRadius: 10, background: COLOURS.CARD_ALT }}>
              <div style={{ display: "flex", justifyContent: "space-between", gap: 8, alignItems: "flex-start" }}>
                <div style={{ minWidth: 0 }}>
                  <div style={{ fontSize: 14, fontWeight: 600, color: COLOURS.NAVY }}>{it.chk ? it.chk.source : it.file.name}</div>
                  <div style={{ fontSize: 12, color: COLOURS.SLATE, wordBreak: "break-all" }}>{it.file.name}</div>
                </div>
                {!busy && it.state !== "importing" && it.state !== "done" && (
                  <button type="button" onClick={() => setItems((cur) => cur.filter((x) => x.id !== it.id))} aria-label="Remove file"
                    style={{ border: "none", background: "transparent", color: COLOURS.SLATE, fontSize: 18, cursor: "pointer", lineHeight: 1 }}>×</button>
                )}
              </div>
              {it.state === "checking" && <p style={{ fontSize: 13, color: COLOURS.SLATE, margin: "6px 0 0" }}>Reading file…</p>}
              {it.state === "importing" && <p style={{ fontSize: 13, color: COLOURS.SLATE, margin: "6px 0 0" }}>Importing…</p>}
              {it.state === "done" && <p style={{ fontSize: 13, color: COLOURS.GREEN, margin: "6px 0 0" }}>✓ {it.note}</p>}
              {it.state === "error" && <p style={{ fontSize: 13, color: COLOURS.RED, margin: "6px 0 0" }}>⚠ {it.err}</p>}
              {it.chk && it.state === "ready" && (
                <>
                  <div style={{ fontSize: 13, color: COLOURS.INK_700, marginTop: 2 }}>
                    {formatDateUK(it.chk.period_from)} – {formatDateUK(it.chk.period_to)} · {int(it.chk.rows)} rows{it.chk.skipped ? ` · ${it.chk.skipped} blank/summary rows ignored` : ""}
                  </div>
                  {it.chk.check.overlap && <p style={{ fontSize: 13, color: COLOURS.RED, margin: "8px 0 0" }}>⚠ A different upload for “{it.chk.source}” already covers {formatDateUK(it.chk.check.overlap.period_from)} – {formatDateUK(it.chk.check.overlap.period_to)}, which overlaps these dates. It can't be added on top.</p>}
                  {it.chk.check.same_period && !it.chk.check.overlap && (
                    <div style={{ marginTop: 8 }}>
                      <p style={{ fontSize: 13, color: COLOURS.AMBER, margin: "0 0 6px" }}>This period was already uploaded on {formatDateTimeUK(it.chk.check.same_period.uploaded_at)} ({int(it.chk.check.same_period.rows)} rows).</p>
                      {it.chk.check.sent_claims > 0
                        ? <p style={{ fontSize: 13, color: COLOURS.RED, margin: 0 }}>A claim for this month has already been sent to a bank, so it can't be replaced.</p>
                        : <label style={{ fontSize: 13, display: "flex", gap: 8, alignItems: "center" }}><input type="checkbox" checked={it.replace} onChange={(e) => patch(it.id, { replace: e.target.checked })} /> Replace it with this file (draft claims for the month will be removed)</label>}
                    </div>
                  )}
                  {canImport(it) && <p style={{ fontSize: 12, color: COLOURS.GREEN, margin: "6px 0 0" }}>Ready to import</p>}
                </>
              )}
            </div>
          ))}
        </div>
      )}

      <div style={{ display: "flex", gap: 8, marginTop: 14, alignItems: "center", flexWrap: "wrap" }}>
        <Btn onClick={() => void importAll()} disabled={busy || checking || ready === 0}>{busy ? "Importing…" : ready > 1 ? `2. Import ${ready} files` : "2. Import file"}</Btn>
        {items.length === 0 && <span style={{ fontSize: 12, color: COLOURS.SLATE }}>Add your files first — each one is checked before anything is saved.</span>}
        {items.length > 0 && !busy && <Btn kind="ghost" onClick={() => setItems([])}>Clear all</Btn>}
      </div>
    </Panel>
  );
}

export default function UploadsTab({ tick, month }: { tick: number; month: string }) {
  const [list, setList] = useState<UploadRow[] | null>(null);
  const [err, setErr] = useState("");
  const load = useCallback(async () => {
    setErr("");
    try { setList((await getJson<UploadRow[]>("uploads", month ? { month } : {})).data); } catch (e) { setErr(e instanceof Error ? e.message : "Failed"); }
  }, [month]);
  useEffect(() => { void load(); }, [load, tick]);
  if (err) return <ErrorBanner message={err} onRetry={load} />;
  return (
    <>
      <Panel title={month ? `Uploaded files — ${monthLabel(month)}` : "Uploaded files — all months"}>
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
