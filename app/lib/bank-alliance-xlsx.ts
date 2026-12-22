// Builds the claim workbook sent to a bank: one sheet per branch + SUMMARY,
// in the DIB template layout. Every figure (line values AND totals) comes from
// the database (ba_claim_detail); nothing is summed here.
import ExcelJS from "exceljs";

type Line = {
  redeem_at: string; card_number: string; apr_code: string | null;
  bill_amount: number; discount: number; discount_pct: number | null; pre_tax: number; tax: number; actual: number;
  share_pct: number; bank_amount: number; our_amount: number;
};
type Branch = {
  branch_name: string; bill_amount: number; discount: number; pre_tax: number; tax: number; actual: number;
  bank_amount: number; our_amount: number; lines: Line[] | null;
};
export type ClaimDetail = {
  claim: { claim_no: string; month: string; bank_name: string; bank_short: string; bank_total: number; group_label?: string | null };
  branches: Branch[];
};

const ACC = '_-* #,##0.00_-;\\-* #,##0.00_-;_-* "-"??_-;_-@_-';
const PCT = "0%";
const thin = { style: "thin" as const };
const box = { top: thin, left: thin, bottom: thin, right: thin };

function sheetName(raw: string, used: Set<string>): string {
  let n = raw.replace(/[\\/?*[\]:]/g, " ").trim().slice(0, 31) || "Branch";
  let i = 2;
  while (used.has(n.toLowerCase())) n = `${raw.replace(/[\\/?*[\]:]/g, " ").trim().slice(0, 28)} ${i++}`;
  used.add(n.toLowerCase());
  return n;
}

export async function buildClaimWorkbook(d: ClaimDetail): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  wb.creator = "Unze Group";
  const used = new Set<string>(["summary"]);
  const font = { name: "Calibri", size: 11 };
  const bold = { name: "Calibri", size: 11, bold: true };

  for (const b of d.branches) {
    const ws = wb.addWorksheet(sheetName(b.branch_name, used));
    ws.getCell("A1").value = "Bank Name"; ws.getCell("B1").value = d.claim.bank_name;
    ws.getCell("A2").value = "Branch";    ws.getCell("B2").value = b.branch_name;
    const hdr = ["A1", "B1", "A2", "B2"];
    if (d.claim.group_label) { ws.getCell("A3").value = "Company"; ws.getCell("B3").value = d.claim.group_label; hdr.push("A3", "B3"); }
    for (const c of hdr) { ws.getCell(c).font = bold; ws.getCell(c).border = box; }

    const heads = ["DATE& TIME", "Card Number", "Apr Code", "Bill Amount", "Discount", "DISCOUNT %", "Pre-tax Amount", "Tax",
      "Actual Amount", "BANK SHARE %", "BANK SHARE", "MERCHANT SHARE %", "MERCHANT SHARE"];
    const hr = ws.getRow(4);
    heads.forEach((h, i) => { const c = hr.getCell(i + 1); c.value = h; c.font = bold; c.border = box; c.alignment = { horizontal: "center", vertical: "middle", wrapText: true }; });

    let r = 5;
    for (const l of b.lines ?? []) {
      const row = ws.getRow(r++);
      const vals: (string | number | null)[] = [
        l.redeem_at, l.card_number, l.apr_code, l.bill_amount, l.discount,
        l.discount_pct == null ? null : l.discount_pct / 100, l.pre_tax, l.tax, l.actual,
        l.share_pct / 100, l.bank_amount, (100 - l.share_pct) / 100, l.our_amount,
      ];
      vals.forEach((v, i) => {
        const c = row.getCell(i + 1);
        c.value = v; c.font = font;
        if ([3, 4, 6, 7, 8, 10, 12].includes(i)) c.numFmt = ACC;
        if ([5, 9, 11].includes(i)) c.numFmt = PCT;
      });
    }
    const tr = ws.getRow(r);
    tr.getCell(1).value = "Grand Total";
    const totals: Record<number, number> = { 4: b.bill_amount, 5: b.discount, 7: b.pre_tax, 8: b.tax, 9: b.actual, 11: b.bank_amount, 13: b.our_amount };
    for (let i = 1; i <= 13; i++) {
      const c = tr.getCell(i);
      if (totals[i] !== undefined) { c.value = totals[i]; c.numFmt = ACC; }
      c.font = bold; c.border = box;
    }
    const widths = [22, 20, 11, 15, 14, 12, 16, 12, 16, 13, 15, 16, 16];
    widths.forEach((w, i) => { ws.getColumn(i + 1).width = w; });
    ws.views = [{ state: "frozen", ySplit: 4 }];
  }

  const sm = wb.addWorksheet("SUMMARY");
  sm.getCell("A1").value = "Branch"; sm.getCell("B1").value = "Receivable Amount";
  for (const c of ["A1", "B1"]) { sm.getCell(c).font = bold; sm.getCell(c).border = box; }
  let r = 2;
  for (const b of d.branches) {
    sm.getCell(`A${r}`).value = b.branch_name; sm.getCell(`A${r}`).font = font; sm.getCell(`A${r}`).border = box;
    sm.getCell(`B${r}`).value = b.bank_amount; sm.getCell(`B${r}`).numFmt = ACC; sm.getCell(`B${r}`).font = font; sm.getCell(`B${r}`).border = box;
    r++;
  }
  sm.getCell(`A${r}`).value = "Grand Total"; sm.getCell(`A${r}`).font = bold; sm.getCell(`A${r}`).border = box;
  sm.getCell(`B${r}`).value = d.claim.bank_total; sm.getCell(`B${r}`).numFmt = ACC; sm.getCell(`B${r}`).font = bold; sm.getCell(`B${r}`).border = box;
  sm.getColumn(1).width = 28; sm.getColumn(2).width = 22;
  sm.getCell("D1").value = "Bank Name"; sm.getCell("E1").value = d.claim.bank_name;
  if (d.claim.group_label) { sm.getCell("D2").value = "Company"; sm.getCell("E2").value = d.claim.group_label; }
  sm.getCell("D3").value = "Claim reference"; sm.getCell("E3").value = d.claim.claim_no;
  for (const c of ["D1", "E1", "D2", "E2", "D3", "E3"]) sm.getCell(c).font = bold;
  sm.getColumn(4).width = 18; sm.getColumn(5).width = 40;

  const out = await wb.xlsx.writeBuffer();
  return Buffer.from(out as ArrayBuffer);
}

export function claimFileName(shortName: string, month: string, groupLabel?: string | null): string {
  const d = new Date(month + "T00:00:00Z");
  const mon = d.toLocaleString("en-GB", { month: "short", timeZone: "UTC" });
  const co = groupLabel ? ` ${groupLabel.replace(/[^A-Za-z0-9 ]/g, "").trim()}` : "";
  return `${shortName}${co} ${mon}-${d.getUTCFullYear()} Unze Bank Alliance Claim.xlsx`;
}
