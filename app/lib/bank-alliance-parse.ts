// Parses a raw "Discount Transactions" .xls exported from the bank portal into
// plain rows. PARSING ONLY — every calculation happens in Postgres
// (ba_import_upload / ba_tx_resolved). Dates are turned into 'YYYY-MM-DD HH:MM:SS'.
import * as XLSX from "xlsx";

export type BaRow = {
  ref_no: string; discount_name: string; type_pct: number | null; redeem_at: string;
  mid: string; tid: string; card_number: string; bin: string; card_bank: string; scheme: string;
  entered: number; pre_tax: number; tax: number; discount: number; tip: number; actual: number;
  trnx_type: string; res_code: string; apr_code: string; ref_void: string;
};

export type BaParsed = {
  source: string;          // "BARANH ADMIN" — the portal user the file belongs to
  periodFrom: string;      // YYYY-MM-DD
  periodTo: string;        // YYYY-MM-DD
  rows: BaRow[];
  skipped: number;         // junk / unreadable rows ignored
};

const MONTHS: Record<string, string> = {
  jan: "01", feb: "02", mar: "03", apr: "04", may: "05", jun: "06",
  jul: "07", aug: "08", sep: "09", oct: "10", nov: "11", dec: "12",
};

const norm = (v: unknown) => String(v ?? "").toLowerCase().replace(/[^a-z0-9]/g, "");
const str = (v: unknown) => String(v ?? "").trim();
function num(v: unknown): number {
  if (typeof v === "number") return Number.isFinite(v) ? v : 0;
  const n = Number(String(v ?? "").replace(/[,\s%]/g, ""));
  return Number.isFinite(n) ? n : 0;
}

// "30/Nov/2026 23:54:59" -> "2026-11-30 23:54:59"
function parseRedeem(v: unknown): string | null {
  if (typeof v === "number") {
    const d = XLSX.SSF.parse_date_code(v);
    if (!d) return null;
    const p = (n: number) => String(n).padStart(2, "0");
    return `${d.y}-${p(d.m)}-${p(d.d)} ${p(d.H)}:${p(d.M)}:${p(Math.floor(d.S))}`;
  }
  const m = String(v ?? "").trim().match(/^(\d{1,2})\/([A-Za-z]{3})[A-Za-z]*\/(\d{4})\s+(\d{1,2}):(\d{2})(?::(\d{2}))?$/);
  if (!m) return null;
  const mon = MONTHS[m[2].toLowerCase()];
  if (!mon) return null;
  return `${m[3]}-${mon}-${m[1].padStart(2, "0")} ${m[4].padStart(2, "0")}:${m[5]}:${(m[6] ?? "00").padStart(2, "0")}`;
}

const dmy = (s: string) => {
  const m = s.match(/(\d{1,2})\/(\d{1,2})\/(\d{4})/);
  return m ? `${m[3]}-${m[2].padStart(2, "0")}-${m[1].padStart(2, "0")}` : null;
};

export function parseBankDiscountFile(buf: Buffer): BaParsed {
  const wb = XLSX.read(buf, { type: "buffer", raw: true });
  const ws = wb.Sheets[wb.SheetNames[0]];
  if (!ws) throw new Error("The file has no sheets.");
  const grid = XLSX.utils.sheet_to_json<unknown[]>(ws, { header: 1, raw: true, defval: "" });

  // Title area: "User Name : X" and "From Date : dd/mm/yyyy - To Date:dd/mm/yyyy"
  const title = grid.slice(0, 4).flat().map(str).join(" | ");
  const user = title.match(/User Name\s*:\s*([^|]+)/i)?.[1]?.trim() ?? "";
  const dates = title.match(/From Date\s*:\s*(\d{1,2}\/\d{1,2}\/\d{4})\s*-\s*To Date\s*:\s*(\d{1,2}\/\d{1,2}\/\d{4})/i);
  const periodFrom = dates ? dmy(dates[1]) : null;
  const periodTo = dates ? dmy(dates[2]) : null;
  if (!user) throw new Error("Could not find the portal user name (\"User Name : …\") in the file.");
  if (!periodFrom || !periodTo) throw new Error("Could not read the From/To dates in the file title.");

  // Header row: the first of the top rows that contains "Ref. No"
  const hIdx = grid.slice(0, 8).findIndex((r) => r.some((c) => norm(c) === "refno"));
  if (hIdx < 0) throw new Error("This does not look like a bank Discount Transactions file (no \"Ref. No\" column).");
  const col: Record<string, number> = {};
  grid[hIdx].forEach((c, i) => { const k = norm(c); if (k && col[k] === undefined) col[k] = i; });
  const need = ["refno", "discountname", "redeemtime", "mid", "cardnumber", "entered", "discount", "trnxtype"];
  const missing = need.filter((k) => col[k] === undefined);
  if (missing.length) throw new Error(`Missing expected columns: ${missing.join(", ")}.`);
  const g = (r: unknown[], k: string) => (col[k] === undefined ? "" : r[col[k]]);

  const rows: BaRow[] = [];
  let skipped = 0;
  for (const r of grid.slice(hIdx + 1)) {
    const ref = str(g(r, "refno"));
    const when = parseRedeem(g(r, "redeemtime"));
    if (!ref || !when) { skipped++; continue; } // blank row, the trailing "1" row, etc.
    rows.push({
      ref_no: ref,
      discount_name: str(g(r, "discountname")),
      type_pct: str(g(r, "type")) ? num(g(r, "type")) : null,
      redeem_at: when,
      mid: str(g(r, "mid")),
      tid: str(g(r, "tid")),
      card_number: str(g(r, "cardnumber")),
      bin: str(g(r, "bin")),
      card_bank: str(g(r, "bankname")),
      scheme: str(g(r, "scheme")),
      entered: num(g(r, "entered")),
      pre_tax: num(g(r, "pretax")),
      tax: num(g(r, "tax")),
      discount: num(g(r, "discount")),
      tip: num(g(r, "tipamt")),
      actual: num(g(r, "actual")),
      trnx_type: str(g(r, "trnxtype")),
      res_code: str(g(r, "rescode")),
      apr_code: str(g(r, "aprcode")),
      ref_void: str(g(r, "refvoid")),
    });
  }
  if (!rows.length) throw new Error("No transaction rows found in the file.");
  return { source: user, periodFrom, periodTo, rows, skipped };
}
