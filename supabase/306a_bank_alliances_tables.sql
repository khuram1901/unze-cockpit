-- Migration 306a: Bank Alliances — tables, seed data, permissions
-- 18/12/2026
--
-- Bank card discount reimbursement for the Hospitality companies
-- (Baranh, K&K Jhang, Haute Dolci, Elysian Sweets). We upload the raw
-- discount file each bank portal gives us (monthly); the database works out
-- how much each bank owes us (discount x the bank's share) and builds one
-- claim per bank per month, tracked until the bank pays.
--
-- ALL tables have RLS on with NO policies: only the server (service role)
-- reads/writes, through API routes that check the user first.

-- ── Permissions (Access Matrix toggles) ───────────────────────────
ALTER TABLE public.member_permissions
  ADD COLUMN IF NOT EXISTS can_view_bank_alliances   boolean DEFAULT NULL,
  ADD COLUMN IF NOT EXISTS can_manage_bank_alliances boolean DEFAULT NULL;
COMMENT ON COLUMN public.member_permissions.can_view_bank_alliances
  IS 'Grants access to /finance/bank-alliances. PA always blocked. NULL = role default (Admin/CEO = true).';
COMMENT ON COLUMN public.member_permissions.can_manage_bank_alliances
  IS 'Upload bank files, change share rules, generate/send claims, record payments. NULL = role default (Admin/CEO = true).';

-- ── Company groups (a share can be set per group) ─────────────────
CREATE TABLE IF NOT EXISTS public.ba_groups (
  code        text PRIMARY KEY,
  label       text NOT NULL,
  sort_order  int  NOT NULL DEFAULT 0
);

-- ── Branches and their MIDs (a branch can have several MIDs) ──────
CREATE TABLE IF NOT EXISTS public.ba_branches (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name        text NOT NULL UNIQUE,
  group_code  text NOT NULL REFERENCES public.ba_groups(code),
  sort_order  int  NOT NULL DEFAULT 0,
  active      boolean NOT NULL DEFAULT true,
  created_at  timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.ba_mids (
  mid         text PRIMARY KEY,
  branch_id   uuid NOT NULL REFERENCES public.ba_branches(id),
  active      boolean NOT NULL DEFAULT true,
  created_at  timestamptz NOT NULL DEFAULT now()
);

-- ── Banks ─────────────────────────────────────────────────────────
-- offer_code is the bank token inside the portal's "Discount Name"
-- (e.g. BARANH-HBL-20%-C5K-W -> HBL). The offer decides which bank
-- we claim from, not the issuing-bank name on the card.
CREATE TABLE IF NOT EXISTS public.ba_banks (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name        text NOT NULL UNIQUE,
  short_name  text NOT NULL,
  offer_code  text NOT NULL UNIQUE,
  sort_order  int  NOT NULL DEFAULT 0,
  active      boolean NOT NULL DEFAULT true,
  created_at  timestamptz NOT NULL DEFAULT now()
);

-- Spellings of the bank name seen in the portal files (upper-case, trimmed).
-- Fallback only, when an offer name carries no bank code.
CREATE TABLE IF NOT EXISTS public.ba_bank_aliases (
  alias    text PRIMARY KEY,
  bank_id  uuid NOT NULL REFERENCES public.ba_banks(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS public.ba_bank_contacts (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  bank_id     uuid NOT NULL REFERENCES public.ba_banks(id) ON DELETE CASCADE,
  name        text NOT NULL,
  email       text NOT NULL,
  role        text,
  is_primary  boolean NOT NULL DEFAULT false,
  active      boolean NOT NULL DEFAULT true,
  created_at  timestamptz NOT NULL DEFAULT now()
);

-- ── Share rules: what % of each discount the BANK pays us ────────
-- Most specific rule wins: BIN prefix > MID > company group > bank-wide;
-- among equals the newest effective_from wins. A rule applies to a swipe
-- by the swipe's date. Rules are never edited retroactively: use
-- ba_set_share() to end the old rule and start a new one.
CREATE TABLE IF NOT EXISTS public.ba_share_rules (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  bank_id         uuid NOT NULL REFERENCES public.ba_banks(id),
  group_code      text REFERENCES public.ba_groups(code),
  mid             text REFERENCES public.ba_mids(mid),
  bin_prefix      text CHECK (bin_prefix IS NULL OR bin_prefix ~ '^[0-9]{4,8}$'),
  bank_share_pct  numeric(5,2) NOT NULL CHECK (bank_share_pct >= 0 AND bank_share_pct <= 100),
  effective_from  date NOT NULL,
  effective_to    date,
  note            text,
  created_by      text,
  created_at      timestamptz NOT NULL DEFAULT now(),
  CHECK (effective_to IS NULL OR effective_to >= effective_from)
);
CREATE INDEX IF NOT EXISTS ba_share_rules_bank_idx ON public.ba_share_rules(bank_id);

-- ── Uploaded raw files and their rows ─────────────────────────────
CREATE TABLE IF NOT EXISTS public.ba_uploads (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  source_name    text NOT NULL,            -- portal "User Name", e.g. BARANH ADMIN
  period_from    date NOT NULL,
  period_to      date NOT NULL,
  month          date NOT NULL,            -- first day of period_from's month
  file_name      text,
  row_count      int  NOT NULL DEFAULT 0,
  status         text NOT NULL DEFAULT 'active' CHECK (status IN ('active','superseded')),
  uploaded_by    text,
  uploaded_at    timestamptz NOT NULL DEFAULT now(),
  superseded_at  timestamptz,
  superseded_by  uuid
);
CREATE INDEX IF NOT EXISTS ba_uploads_month_idx ON public.ba_uploads(month, status);

CREATE TABLE IF NOT EXISTS public.ba_transactions (
  id             bigserial PRIMARY KEY,
  upload_id      uuid NOT NULL REFERENCES public.ba_uploads(id) ON DELETE CASCADE,
  ref_no         text NOT NULL,
  discount_name  text,
  type_pct       numeric(6,4),             -- 0.40 for "40.00%"
  redeem_at      timestamp NOT NULL,       -- Pakistan local time, as the portal shows it
  mid            text,
  tid            text,
  card_number    text,
  bin            text,
  card_bank_name text,
  scheme         text,
  entered        numeric(14,2) NOT NULL DEFAULT 0,   -- bill amount
  pre_tax        numeric(14,2) NOT NULL DEFAULT 0,
  tax            numeric(14,2) NOT NULL DEFAULT 0,
  discount       numeric(14,2) NOT NULL DEFAULT 0,
  tip            numeric(14,2) NOT NULL DEFAULT 0,
  actual         numeric(14,2) NOT NULL DEFAULT 0,
  trnx_type      text,                     -- Authorized / Not Authorized / Not Availed / Void
  res_code       text,
  apr_code       text,
  ref_void       text,                     -- on a Void row: ref_no of the swipe it cancels
  UNIQUE (upload_id, ref_no)
);
CREATE INDEX IF NOT EXISTS ba_tx_upload_idx   ON public.ba_transactions(upload_id);
CREATE INDEX IF NOT EXISTS ba_tx_redeem_idx   ON public.ba_transactions(redeem_at);
CREATE INDEX IF NOT EXISTS ba_tx_refvoid_idx  ON public.ba_transactions(ref_void) WHERE ref_void IS NOT NULL;
CREATE INDEX IF NOT EXISTS ba_tx_mid_idx      ON public.ba_transactions(mid);

-- ── Monthly confirmation: "these shares are correct this month" ───
CREATE TABLE IF NOT EXISTS public.ba_month_confirmations (
  month           date PRIMARY KEY,
  confirmed_by    text NOT NULL,
  confirmed_at    timestamptz NOT NULL DEFAULT now(),
  rules_snapshot  jsonb
);

-- ── Claims: one per bank per month, with frozen lines ─────────────
CREATE TABLE IF NOT EXISTS public.ba_claims (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  claim_no       text NOT NULL,
  bank_id        uuid NOT NULL REFERENCES public.ba_banks(id),
  month          date NOT NULL,
  status         text NOT NULL DEFAULT 'draft'
                 CHECK (status IN ('draft','sent','part_paid','paid','cancelled')),
  line_count     int NOT NULL DEFAULT 0,
  bill_total     numeric(14,2) NOT NULL DEFAULT 0,
  discount_total numeric(14,2) NOT NULL DEFAULT 0,
  bank_total     numeric(14,2) NOT NULL DEFAULT 0,   -- what the bank owes us
  our_total      numeric(14,2) NOT NULL DEFAULT 0,   -- what stays with us
  paid_total     numeric(14,2) NOT NULL DEFAULT 0,
  generated_at   timestamptz NOT NULL DEFAULT now(),
  generated_by   text,
  sent_at        timestamptz,
  sent_by        text,
  sent_to        text[],
  last_reminder_at timestamptz,
  created_at     timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS ba_claims_bank_month_uq
  ON public.ba_claims(bank_id, month) WHERE status <> 'cancelled';

CREATE TABLE IF NOT EXISTS public.ba_claim_lines (
  id           bigserial PRIMARY KEY,
  claim_id     uuid NOT NULL REFERENCES public.ba_claims(id) ON DELETE CASCADE,
  tx_id        bigint REFERENCES public.ba_transactions(id) ON DELETE SET NULL,
  branch_id    uuid NOT NULL REFERENCES public.ba_branches(id),
  group_code   text NOT NULL,
  mid          text,
  redeem_at    timestamp NOT NULL,
  card_number  text,
  apr_code     text,
  bill_amount  numeric(14,2) NOT NULL,
  discount     numeric(14,2) NOT NULL,
  discount_pct numeric(6,4),
  pre_tax      numeric(14,2) NOT NULL,
  tax          numeric(14,2) NOT NULL,
  actual       numeric(14,2) NOT NULL,
  share_pct    numeric(5,2) NOT NULL,
  rule_id      uuid,
  bank_amount  numeric(14,2) NOT NULL,
  our_amount   numeric(14,2) NOT NULL
);
CREATE INDEX IF NOT EXISTS ba_claim_lines_claim_idx ON public.ba_claim_lines(claim_id);

CREATE TABLE IF NOT EXISTS public.ba_claim_payments (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  claim_id     uuid NOT NULL REFERENCES public.ba_claims(id) ON DELETE CASCADE,
  amount       numeric(14,2) NOT NULL CHECK (amount > 0),
  received_on  date NOT NULL,
  reference    text,
  note         text,
  voided       boolean NOT NULL DEFAULT false,
  recorded_by  text,
  recorded_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS ba_claim_payments_claim_idx ON public.ba_claim_payments(claim_id);

CREATE TABLE IF NOT EXISTS public.ba_claim_events (
  id        bigserial PRIMARY KEY,
  claim_id  uuid NOT NULL REFERENCES public.ba_claims(id) ON DELETE CASCADE,
  event     text NOT NULL,
  detail    jsonb,
  by_email  text,
  at        timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS ba_claim_events_claim_idx ON public.ba_claim_events(claim_id);

-- ── RLS: on, no policies (service role only) ──────────────────────
ALTER TABLE public.ba_groups              ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ba_branches            ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ba_mids                ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ba_banks               ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ba_bank_aliases        ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ba_bank_contacts       ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ba_share_rules         ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ba_uploads             ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ba_transactions        ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ba_month_confirmations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ba_claims              ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ba_claim_lines         ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ba_claim_payments      ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ba_claim_events        ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.ba_groups, public.ba_branches, public.ba_mids, public.ba_banks,
  public.ba_bank_aliases, public.ba_bank_contacts, public.ba_share_rules, public.ba_uploads,
  public.ba_transactions, public.ba_month_confirmations, public.ba_claims, public.ba_claim_lines,
  public.ba_claim_payments, public.ba_claim_events FROM anon, authenticated;
REVOKE ALL ON SEQUENCE public.ba_transactions_id_seq, public.ba_claim_lines_id_seq,
  public.ba_claim_events_id_seq FROM anon, authenticated;

-- ── Seed: groups, branches, MIDs (from "MID DETAILS (BANK ALLIANCES)") ──
INSERT INTO public.ba_groups (code, label, sort_order) VALUES
  ('BARANH','Baranh',1), ('JHANG','K&K Jhang',2), ('HD','Haute Dolci',3), ('ELYSIAN','Elysian Sweets',4)
ON CONFLICT (code) DO NOTHING;

INSERT INTO public.ba_branches (name, group_code, sort_order) VALUES
  ('BARANH GULBERG','BARANH',1), ('BARANH PACKAGES','BARANH',2), ('BARANH RAYA','BARANH',3), ('BARANH Y BLOCK','BARANH',4),
  ('BARANH JHANG','JHANG',5),
  ('HD DOLMEN','HD',6), ('HD GULBERG','HD',7), ('HD PACKAGES','HD',8), ('HD RAYA','HD',9), ('HD Y BLOCK','HD',10), ('HD ISLAMABAD','HD',11),
  ('ELYSIAN SWEETS','ELYSIAN',12)
ON CONFLICT (name) DO NOTHING;

INSERT INTO public.ba_mids (mid, branch_id)
SELECT v.mid, b.id FROM (VALUES
  ('4258600042815','BARANH GULBERG'), ('4258600042814','BARANH RAYA'),
  ('4258600057916','BARANH PACKAGES'), ('4258600057915','BARANH Y BLOCK'),
  ('4258600042816','BARANH JHANG'), ('4258600042817','BARANH JHANG'),
  ('4258600047911','HD GULBERG'), ('4258600042823','HD RAYA'),
  ('4258600057914','HD PACKAGES'), ('4258600057913','HD Y BLOCK'),
  ('4258600049434','HD DOLMEN'), ('4258600046838','HD DOLMEN'),
  ('4258600059928','HD ISLAMABAD'), ('4258600059927','HD ISLAMABAD'), ('4258600061820','HD ISLAMABAD'),
  ('4258600042818','ELYSIAN SWEETS')
) AS v(mid, branch_name)
JOIN public.ba_branches b ON b.name = v.branch_name
ON CONFLICT (mid) DO NOTHING;

-- ── Seed: banks and the spellings seen in the portal files ────────
INSERT INTO public.ba_banks (name, short_name, offer_code, sort_order) VALUES
  ('Habib Bank Limited','HBL','HBL',1),
  ('Allied Bank Limited','ABL','ABL',2),
  ('Dubai Islamic Bank Pakistan Limited','DIB','DIB',3),
  ('Habib Metropolitan Bank Limited','HMB','HMB',4),
  ('JS Bank','JSBL','JSBL',5),
  ('MCB Bank Limited','MCB','MCB',6)
ON CONFLICT (name) DO NOTHING;

INSERT INTO public.ba_bank_aliases (alias, bank_id)
SELECT v.alias, b.id FROM (VALUES
  ('HABIB BANK LIMITED','HBL'), ('HABIB BANK LTD','HBL'), ('HABIB BANK LTD.','HBL'),
  ('ALLIED BANK LIMITED','ABL'), ('ALLIED BANK LTD','ABL'),
  ('DUBAI ISLAMIC BANK PAKISTAN LIMITED','DIB'),
  ('HABIB METROPOLITAN BANK LIMITED','HMB'),
  ('JS BANK','JSBL'), ('JS BANK LIMITED','JSBL'),
  ('MCB BANK LIMITED','MCB')
) AS v(alias, code)
JOIN public.ba_banks b ON b.offer_code = v.code
ON CONFLICT (alias) DO NOTHING;

-- ── Seed: shares from the MID details sheet (bank % = what the BANK pays us) ──
-- Applies from 01/01/2026; Khuram confirms the shares at each month's upload.
INSERT INTO public.ba_share_rules (bank_id, group_code, bank_share_pct, effective_from, note, created_by)
SELECT b.id, v.grp, v.pct, DATE '2026-01-01', v.note, 'migration 306a'
FROM (VALUES
  ('HBL','BARANH', 50.00, 'MID details sheet: HBL 50/50 (Jhang & Baranh)'),
  ('HBL','JHANG',  50.00, 'MID details sheet: HBL 50/50 (Jhang & Baranh)'),
  ('HBL','HD',     40.00, 'MID details sheet: HBL 40/60 (Haute Dolci)'),
  ('ABL','BARANH', 80.00, 'MID details sheet: Allied 80/20 (Baranh)'),
  ('ABL','JHANG',  70.00, 'MID details sheet: Allied 70/30 (Haute Dolci & Jhang)'),
  ('ABL','HD',     70.00, 'MID details sheet: Allied 70/30 (Haute Dolci & Jhang)'),
  ('ABL','ELYSIAN',80.00, 'Confirmed by Khuram 18/12/2026: Allied 80% for Elysian'),
  ('DIB',NULL,     90.00, 'MID details sheet: DIB 90/10 (all)'),
  ('HMB',NULL,     65.00, 'MID details sheet: Habib Metropolitan 65/35 (all)'),
  ('JSBL',NULL,    80.00, 'MID details sheet: JS Bank 80/20 (all)'),
  ('MCB',NULL,     50.00, 'MID details sheet: MCB 50/50 (all)')
) AS v(code, grp, pct, note)
JOIN public.ba_banks b ON b.offer_code = v.code
WHERE NOT EXISTS (SELECT 1 FROM public.ba_share_rules r WHERE r.bank_id = b.id AND r.group_code IS NOT DISTINCT FROM v.grp AND r.mid IS NULL AND r.bin_prefix IS NULL);
