// Loads what the claim letter needs from the database / storage and builds the PDF.
// (Addressee per bank: ba_banks.letter_to_*; stamp + signature images: bank-letter-images.ts.)
import { buildClaimLetterPdf, letterFileName, letterheadFor } from "./bank-claim-letter";
import { LETTER_IMAGES } from "./bank-letter-images";
import type { createServiceClient } from "./supabase-server";
import type { ClaimDetail } from "./bank-alliance-xlsx";

type Db = ReturnType<typeof createServiceClient>;

type Built = { pdf: Buffer; fileName: string };
export const LETTER_BUCKET = "bank-letter-assets";

async function build(db: Db, detail: ClaimDetail, opts: { letterDate?: Date; draft?: boolean }): Promise<Built> {
  const c = detail.claim;
  const head = letterheadFor(c.group_label);
  if (!head) throw new Error(`No letterhead set up for company "${c.group_label ?? ""}"`);
  const { data: bank } = await db.from("ba_banks").select("letter_to_name, letter_to_title").eq("short_name", c.bank_short).maybeSingle();
  const img = LETTER_IMAGES[head.key];
  const toBytes = (b64?: string) => (b64 ? new Uint8Array(Buffer.from(b64, "base64")) : null);
  const pdf = await buildClaimLetterPdf({
    groupLabel: c.group_label, bankName: c.bank_name,
    addresseeName: bank?.letter_to_name ?? null, addresseeTitle: bank?.letter_to_title ?? null,
    month: c.month, amount: Number(c.bank_total), claimNo: c.claim_no,
    stampPng: toBytes(img?.stamp), signaturePng: toBytes(img?.signature),
    letterDate: opts.letterDate, draft: opts.draft,
  });
  return { pdf, fileName: letterFileName(c.bank_short, c.month, c.group_label) };
}

// Letter for the Letter button / reprints.
// Not yet sent: preview with today's date and a DRAFT mark. Sent: the exact PDF saved at sending (original date).
export async function getClaimLetter(db: Db, detail: ClaimDetail, claimId: string): Promise<Built> {
  const { data: row } = await db.from("ba_claims").select("status, sent_at, letter_path").eq("id", claimId).maybeSingle();
  const sent = !!row && row.status !== "draft" && !!row.sent_at;
  if (!sent) return build(db, detail, { draft: true });
  if (row?.letter_path) {
    const dl = await db.storage.from(LETTER_BUCKET).download(row.letter_path);
    if (!dl.error && dl.data) {
      return { pdf: Buffer.from(await dl.data.arrayBuffer()), fileName: letterFileName(detail.claim.bank_short, detail.claim.month, detail.claim.group_label) };
    }
    console.error("saved letter could not be read", claimId, dl.error);
  }
  // Safety net (a sent claim with no saved copy): rebuild using the date it was sent.
  return build(db, detail, { letterDate: new Date(row!.sent_at as string) });
}

// Letter that goes in the email. First send: dated today, saved to storage. Reminder: the saved original.
export async function prepareSendLetter(db: Db, detail: ClaimDetail, claimId: string): Promise<Built & { isNew: boolean; letterDate: string; letterPath: string }> {
  const { data: row } = await db.from("ba_claims").select("status, letter_path, letter_date").eq("id", claimId).maybeSingle();
  if (row && row.status !== "draft") {
    const l = await getClaimLetter(db, detail, claimId);
    return { ...l, isNew: false, letterDate: row.letter_date ?? "", letterPath: row.letter_path ?? "" };
  }
  const now = new Date();
  const l = await build(db, detail, { letterDate: now });
  const letterPath = `sent/${claimId}.pdf`;
  const up = await db.storage.from(LETTER_BUCKET).upload(letterPath, new Uint8Array(l.pdf), { contentType: "application/pdf", upsert: true });
  if (up.error) throw new Error(`The letter could not be saved: ${up.error.message}`);
  const letterDate = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Karachi" }).format(now); // YYYY-MM-DD
  return { ...l, isNew: true, letterDate, letterPath };
}
