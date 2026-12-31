// Builds the covering letter that goes to a bank with each claim (PDF, on the company's letterhead).
// The letter only displays figures that come from the database (ba_claim_detail); nothing is calculated here.
import { PDFDocument, StandardFonts, degrees, rgb, type PDFFont, type PDFPage } from "pdf-lib";

export type LetterInput = {
  groupLabel: string | null | undefined;   // "Baranh", "K&K Jhang", "Haute Dolci", "Elysian Sweets"
  bankName: string;                         // e.g. "Dubai Islamic Bank Pakistan Limited"
  addresseeName?: string | null;            // e.g. "Ayaz Hussain"
  addresseeTitle?: string | null;           // e.g. "Manager Alliances"
  month: string;                            // claim month, YYYY-MM-DD
  amount: number;                           // bank_total from the database
  claimNo: string;
  letterDate?: Date;                        // defaults to today (Pakistan time)
  draft?: boolean;                          // preview before sending: adds a DRAFT mark
  stampPng?: Uint8Array | null;             // company stamp (optional)
  signaturePng?: Uint8Array | null;         // authorised signature (optional)
};

// Letterhead per company, copied from the approved Word letterheads (Baranh, Haute Dolci, K&K Jhang).
// Elysian Sweets uses the K&K Jhang letterhead (decision 30/12/2026).
type Letterhead = { key: string; title: string };
export function letterheadFor(groupLabel: string | null | undefined): Letterhead | null {
  const g = (groupLabel ?? "").trim().toLowerCase();
  if (g === "baranh") return { key: "baranh", title: "BARANH (PRIVATE) LIMITED" };
  if (g === "haute dolci") return { key: "haute-dolci", title: "DOLCI RESTAURANTS (PRIVATE) LIMITED" };
  if (g === "k&k jhang" || g === "elysian sweets") return { key: "kk-jhang", title: "K&K BARANH JHANG" };
  return null;
}

const FOOTER_BOLD = "Office Address";
const FOOTER_REST = ": 62/A, Block – XX Phase III Khayaban-e-Iqbal, DHA, Lahore - Pakistan.";
const FOOTER_LINE2 = "Tel. +92 42 35748025, 35743313 Mobile +92 300 8491590 Fax. (0)42 357 457 05.";
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const MONTHS_LONG = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

function dateText(d: Date): string {
  // Pakistan calendar date, written like the approved sample ("06 Aug 2026").
  const p = new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Karachi", day: "2-digit", month: "2-digit", year: "numeric" }).formatToParts(d);
  const get = (t: string) => p.find((x) => x.type === t)?.value ?? "";
  return `${get("day")} ${MONTHS[Number(get("month")) - 1]} ${get("year")}`;
}
function monthText(iso: string): string {
  const [y, m] = iso.slice(0, 10).split("-").map(Number);
  return `${MONTHS_LONG[m - 1]} ${y}`;
}
function money(n: number): string {
  return n.toLocaleString("en-GB", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

type Run = { text: string; bold?: boolean };
function wrap(runs: Run[], regular: PDFFont, bold: PDFFont, size: number, maxW: number): Run[][] {
  // Split into words keeping each word's weight, then fill lines.
  const words: Run[] = [];
  for (const r of runs) for (const w of r.text.split(/(\s+)/).filter((x) => x.length)) words.push({ text: w, bold: r.bold });
  const lines: Run[][] = [[]];
  let w = 0;
  for (const word of words) {
    const f = word.bold ? bold : regular;
    const ww = f.widthOfTextAtSize(word.text, size);
    if (/^\s+$/.test(word.text)) { if (lines[lines.length - 1].length) { lines[lines.length - 1].push(word); w += ww; } continue; }
    if (w + ww > maxW && lines[lines.length - 1].length) { lines.push([]); w = 0; }
    lines[lines.length - 1].push(word); w += ww;
  }
  return lines;
}
function drawRuns(page: PDFPage, runs: Run[], x: number, y: number, regular: PDFFont, bold: PDFFont, size: number) {
  let cx = x;
  for (const r of runs) {
    const f = r.bold ? bold : regular;
    page.drawText(r.text, { x: cx, y, size, font: f, color: rgb(0, 0, 0) });
    cx += f.widthOfTextAtSize(r.text, size);
  }
}

export async function buildClaimLetterPdf(inp: LetterInput): Promise<Buffer> {
  const head = letterheadFor(inp.groupLabel);
  if (!head) throw new Error(`No letterhead set up for company "${inp.groupLabel ?? ""}"`);

  const pdf = await PDFDocument.create();
  pdf.setTitle(`Reimbursement of amount against discount — ${inp.bankName} — ${monthText(inp.month)}`);
  pdf.setAuthor("Unze Group");
  const page = pdf.addPage([612, 792]); // US Letter, same as the Word letterheads
  const serif = await pdf.embedFont(StandardFonts.TimesRoman);
  const serifBold = await pdf.embedFont(StandardFonts.TimesRomanBold);
  const sans = await pdf.embedFont(StandardFonts.Helvetica);
  const sansBold = await pdf.embedFont(StandardFonts.HelveticaBold);

  const L = 72, R = 540, W = R - L;
  const top = (y: number) => 792 - y; // y measured from the top of the page

  // Letterhead: centred bold company name with a rule underneath.
  let ts = 24;
  while (serifBold.widthOfTextAtSize(head.title, ts) > W && ts > 14) ts -= 0.5;
  const tw = serifBold.widthOfTextAtSize(head.title, ts);
  page.drawText(head.title, { x: 306 - tw / 2, y: top(78), size: ts, font: serifBold });
  page.drawLine({ start: { x: L, y: top(84) }, end: { x: R, y: top(84) }, thickness: 0.8, color: rgb(0, 0, 0) });

  // Footer: office address in the approved wording.
  const fs = 10;
  const l1w = sansBold.widthOfTextAtSize(FOOTER_BOLD, fs) + sans.widthOfTextAtSize(FOOTER_REST, fs);
  drawRuns(page, [{ text: FOOTER_BOLD, bold: true }, { text: FOOTER_REST }], 306 - l1w / 2, top(735), sans, sansBold, fs);
  const l2w = sans.widthOfTextAtSize(FOOTER_LINE2, fs);
  page.drawText(FOOTER_LINE2, { x: 306 - l2w / 2, y: top(749), size: fs, font: sans });

  // Letter body.
  const size = 12, lead = 16;
  let y = 150;
  const line = (runs: Run[], gap = lead) => { drawRuns(page, runs, L, top(y), serif, serifBold, size); y += gap; };

  line([{ text: `Dated: ${dateText(inp.letterDate ?? new Date())}` }], lead * 2.2);
  line([{ text: "To," }]);
  if (inp.addresseeName?.trim()) line([{ text: inp.addresseeName.trim() }]);
  line([{ text: inp.addresseeTitle?.trim() || "Manager Alliances" }]);
  line([{ text: inp.bankName }], lead * 2.4);

  // Subject (label plain, wording underlined, as in the sample)
  const subjLabel = "Subject: ";
  const subjText = "Reimbursement of amount against Discount";
  drawRuns(page, [{ text: subjLabel }], L, top(y), serif, serifBold, size);
  const sx = L + serif.widthOfTextAtSize(subjLabel, size);
  page.drawText(subjText, { x: sx, y: top(y), size, font: serif });
  page.drawLine({ start: { x: sx, y: top(y) - 2 }, end: { x: sx + serif.widthOfTextAtSize(subjText, size), y: top(y) - 2 }, thickness: 0.7 });
  y += lead * 2.4;

  const paras: Run[][] = [
    [{ text: `You are hereby requested to reimburse the amount pertaining to the discount on credit card with ${inp.bankName}. Please make payment of ` },
     { text: `PKR ${money(inp.amount)}/-`, bold: true },
     { text: ` for the month of ${monthText(inp.month)}.` }],
    [{ text: `The detailed transaction statement (reference ${inp.claimNo}) is attached with this letter for your verification.` }],
  ];
  for (const p of paras) {
    for (const ln of wrap(p, serif, serifBold, size, W)) line(ln);
    y += lead * 0.9;
  }
  y += lead * 0.4;
  line([{ text: "Your early response in this regard is highly appreciated." }], lead * 2.4);
  line([{ text: "Regards," }], lead * 0.8);

  // Stamp and signature (images supplied by the company, background removed).
  // Like the approved sample: stamp on the left, signature sitting on the signature line and overlapping the stamp's edge.
  const lineY = y + 104;
  try {
    if (inp.stampPng) {
      const img = await pdf.embedPng(inp.stampPng);
      const d = 92; // stamp diameter in points
      const sc = d / Math.max(img.width, img.height);
      const w = img.width * sc, h = img.height * sc;
      page.drawImage(img, { x: L - 4, y: top(lineY - 8), width: w, height: h });
    }
    if (inp.signaturePng) {
      const img = await pdf.embedPng(inp.signaturePng);
      const sc = Math.min(110 / img.width, 62 / img.height);
      const w = img.width * sc, h = img.height * sc;
      page.drawImage(img, { x: L + 80, y: top(lineY - 3) , width: w, height: h });
    }
  } catch (e) {
    console.error("letter stamp/signature could not be added", e);
  }
  y = lineY;
  page.drawLine({ start: { x: L, y: top(y) }, end: { x: L + 190, y: top(y) }, thickness: 0.7 });
  y += 14;
  line([{ text: "Authorised Signatory" }]);

  if (inp.draft) {
    const t = "DRAFT - NOT YET SENT";
    const w = sansBold.widthOfTextAtSize(t, 54);
    page.drawText(t, { x: 306 - (w / 2) * Math.cos(Math.PI / 6), y: 396 - (w / 2) * Math.sin(Math.PI / 6), size: 54, font: sansBold, color: rgb(0.85, 0.85, 0.85), rotate: degrees(30), opacity: 0.7 });
  }

  return Buffer.from(await pdf.save());
}

export function letterFileName(bankShort: string, month: string, groupLabel: string | null | undefined): string {
  const [y, m] = month.slice(0, 10).split("-");
  const co = (groupLabel ?? "").replace(/[^A-Za-z0-9 ]/g, "").trim();
  return `Letter ${bankShort} ${co ? co + " " : ""}${MONTHS[Number(m) - 1]}-${y}.pdf`.replace(/\s+/g, " ");
}
