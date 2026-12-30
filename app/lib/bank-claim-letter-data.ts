// Loads what the claim letter needs from the database / storage and builds the PDF.
// (Addressee per bank: ba_banks.letter_to_*; stamp + signature images: bank-letter-images.ts.)
import { buildClaimLetterPdf, letterFileName, letterheadFor } from "./bank-claim-letter";
import { LETTER_IMAGES } from "./bank-letter-images";
import type { createServiceClient } from "./supabase-server";
import type { ClaimDetail } from "./bank-alliance-xlsx";

type Db = ReturnType<typeof createServiceClient>;

export async function buildLetterForClaim(db: Db, detail: ClaimDetail): Promise<{ pdf: Buffer; fileName: string }> {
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
  });
  return { pdf, fileName: letterFileName(c.bank_short, c.month, c.group_label) };
}
