-- 313: Bank Alliances claim letters (30/12/2026)
-- Each claim email carries a PDF covering letter on the company letterhead.
-- 1) Optional addressee per bank for the "To," block of the letter (default: "Manager Alliances").
alter table public.ba_banks add column if not exists letter_to_name  text;
alter table public.ba_banks add column if not exists letter_to_title text;
update public.ba_banks set letter_to_name = 'Ayaz Hussain', letter_to_title = 'Manager Alliances'
 where short_name = 'DIB' and letter_to_name is null;   -- from the approved sample letter (DIB, Jul-2026)

-- 2) Private storage bucket for each company's stamp and signature images
--    (files: baranh-stamp.png, baranh-signature.png, haute-dolci-..., kk-jhang-...). Service role only.
insert into storage.buckets (id, name, public) values ('bank-letter-assets', 'bank-letter-assets', false)
on conflict (id) do nothing;
