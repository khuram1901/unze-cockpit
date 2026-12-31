-- 314: the covering letter is dated the day the claim is first sent, and that exact PDF is kept.
-- letter_date = the date printed on the sent letter; letter_path = the saved PDF in private bucket bank-letter-assets.
-- Reprints of a sent claim always return the saved PDF, so the date never changes.
ALTER TABLE public.ba_claims
  ADD COLUMN IF NOT EXISTS letter_date date,
  ADD COLUMN IF NOT EXISTS letter_path text;
