// Loads what the claim letter needs from the database / storage and builds the PDF.
// (Addressee per bank: ba_banks.letter_to_*; stamp + signature images: private bucket "bank-letter-assets".)
import { buildClaimLetterPdf, letterFileName, letterheadFor, LETTER_ASSET_BUCKET } from "./bank-claim-letter";
import type { createServiceClient } from "./supabase-server";
import type { ClaimDetail } from "./bank-alliance-xlsx";

type Db = ReturnType<typeof createServiceClient>;

async function loadImage(db: Db, path: string): Promise<Uint8Array | null> {
  try {
    const { data, error } = await db.storage.from(LETTER_ASSET_BUCKET).download(path);
    if (error || !data) return null;
    return new Uint8Array(await data.arrayBuffer());
  } catch {
    return null;
  }
}

export async function buildLetterForClaim(db: Db, detail: ClaimDetail): Promise<{ pdf: Buffer; fileName: string }> {
  const c = detail.claim;
  const head = letterheadFor(c.group_label);
  if (!head) throw new Error(`No letterhead set up for company "${c.group_label ?? ""}"`);
  const { data: bank } = await db.from("ba_banks").select("letter_to_name, letter_to_title").eq("short_name", c.bank_short).maybeSingle();
  const [stampPng, signaturePng] = await Promise.all([
    loadImage(db, `${head.key}-stamp.png`),
    loadImage(db, `${head.key}-signature.png`),
  ]);
  const pdf = await buildClaimLetterPdf({
    groupLabel: c.group_label, bankName: c.bank_name,
    addresseeName: bank?.letter_to_name ?? null, addresseeTitle: bank?.letter_to_title ?? null,
    month: c.month, amount: Number(c.bank_total), claimNo: c.claim_no, stampPng, signaturePng,
  });
  return { pdf, fileName: letterFileName(c.bank_short, c.month, c.group_label) };
}
