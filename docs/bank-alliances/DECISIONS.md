# Bank Alliances — decisions & handover

Page: `/finance/bank-alliances` (sidebar: Finance → Hospitality → Bank Alliances).
Owner decisions are from Khuram, 18/12/2026. Read this before touching the feature.

## What it does
Restaurants (Baranh, K&K Jhang, Haute Dolci, Elysian Sweets) give card discounts through bank alliances. Each bank reimburses a share of the discount.
Monthly flow: **1 Upload** raw bank files → **2 Confirm shares** → **3 Generate claims** (one per bank) → **4 Send to bank + track payment**.
The Excel file IS the invoice (no separate invoice). One workbook per bank per month: one sheet per branch + a SUMMARY sheet, same layout for every bank (DIB template, Haute Dolci layout).

## Rules (approved)
- Bank share % comes from the MID DETAILS sheet; whatever the bank share is, that is what the bank pays us. Unze's share stays with Unze.
- Shares can change: per bank, per brand, and per card BIN prefix (first 4–8 digits), with effective dates. The month's shares must be **confirmed on screen each month** before claims can be generated. Changing a share clears that month's confirmation (unless a claim was already sent).
- A swipe with no matching share rule is **not claimed** — it is flagged (`no_share`) on the Overview until a share is set. Same for unknown MID / unknown bank.
- Missing rows that exist in the raw data are included (the two DIB rows left out of the manual sheets — Jhang 13/Nov, HD Y Block 09/Nov — are now claimed).
- Voids: a Void row cancels the original swipe it points to (`Ref_Void`); both drop out of claims.
- Only `Authorized` rows with a discount count. Declined / Not Availed are shown in the analysis funnel only.
- All 8+ swipes labelled Bank of America / Banco Nacional de Costa Rica are HBL-offer swipes and are claimed under HBL (listed in "Card bank differs from the offer's bank").
- Islamabad is a separate file for now (3 MIDs = one branch). Dolmen (2 MIDs) and Jhang (2 MIDs) are one branch each.
- Email reminder rhythm (automatic follow-ups) is **not built yet** — Khuram will design it. Today: "Send" and "Remind" buttons on the Claims tab, `last_reminder_at`, 30-day overdue flag, ageing.

## Seed shares (bank pays %), effective 01/01/2026
| Bank | Baranh | Jhang | HD | Elysian |
|---|---|---|---|---|
| HBL | 50 | 50 | 40 | none (no swipes in Nov) |
| ABL | 80 | 70 | 70 | 80 |
| DIB | 90 | 90 | 90 | 90 |
| HMB | 65 | 65 | 65 | 65 |
| JS Bank | 80 | 80 | 80 | 80 |
| MCB | 50 | 50 | 50 | 50 |
Open item: "HBL is 50%" was read as HBL 50% for the Baranh/Jhang swipes (incl. the foreign-labelled ones). Haute Dolci HBL stays 40%. Confirm in the Shares tab each month.

## Database (migrations 306a–306d, applied live)
- Tables `ba_*` — RLS ON, **no policies**, no grants to anon/authenticated (service role only).
- `ba_tx_resolved` view resolves bank, branch, share and status per swipe. Share rule precedence: BIN prefix length → MID → brand → newest `effective_from`, judged on the swipe date.
- All calculation is in `ba_*` SECURITY DEFINER functions (`search_path=public`), execute granted to `service_role` only. Nothing is summed in JavaScript.
- Permissions: `member_permissions.can_view_bank_alliances`, `can_manage_bank_alliances`. Default: Admin tier + Finance & Tax managers. PA/Executive never.

## App
- Page: `app/finance/bank-alliances/` (tabs: Overview, Claims & payments, Branches, Sales analysis, Shares & banks, Uploads).
- API: `app/api/finance/bank-alliances/` (`route.ts` reads+actions, `upload/`, `export/`). Every route: `requireAuth` + `resolveBankAlliancePerms` (server-side).
- Libs: `bank-alliance-access.ts` (server perms), `bank-alliance-parse.ts` (xls parsing only), `bank-alliance-xlsx.ts` (exceljs workbook; totals come from the DB).
- Upload limit: 4 MB per file (Vercel body limit). November files are 0.1–1.8 MB.
- Send email: Resend, from `notifications@unzegroup.com`, reply-to = the sender, workbook attached. **Never send test emails to real bank addresses.**

## Verification baseline (November 2026, from the manual rebuild)
Banks owe (excl. Islamabad): HBL 2,013,118 · ABL 1,749,946 (+≈10,255 Elysian = 1,760,201) · DIB 800,021 · MCB 186,993 · HMB 158,276 · JS 129,538. Total ≈ 5,048,147. Total discount 8,153,745; Unze carries ≈ 3,115,853.
Swipes: ABL 1,066 · DIB 389 · HBL 2,002 · HMB 182 · JSBL 64 · MCB 142.
After the real upload, the Overview must match these (voids cancelled).

## Open / later
- Automatic reminder emails (rhythm to be designed by Khuram).
- Islamabad merged into the Haute Dolci file in future (currently separate upload).
- Setting a bank-specific e-mail contact per bank is in Shares & banks.

## Update 18/12/2026 (Nimra's replies)
- Upload is now a header button ("Upload bank file") on every tab, same pattern as the Restaurants page; the "Uploads" tab is now "Upload history" (list only).
- Islamabad: November came as its own file (portal user HAUTE IBTIDA ADMIN, MIDs 4258600059927/28 = HD ISLAMABAD). From December it is inside the master raw data. Migration 306e makes an import skip any swipe (by Ref. No) already held in another active upload, so a swipe can never be counted twice.
- Baranh Y Block HBL swipe REQ0004086678 (3,939, Not Availed, discount 0, card BIN 220543, HBL) is correctly not claimed.
- OPEN: 46 "Authorized" swipes in November have an empty approval code ("null"); Nimra's team leaves them out of discount. Currently the app counts them. Awaiting Khuram's decision.
- 18/12/2026 DECIDED: approved swipes with an empty approval code stay CLAIMED (Baranh DIB template has no approval-code column; HD template does). Overview shows them in "Approved without an approval code" with count, possible repeats (same terminal + amount within 1h of a coded swipe), discount and bank-owes (migration 306f).
- 18/12/2026: nimra@baranh.pk (Member, Accounts Baranh) given can_view_bank_alliances + can_manage_bank_alliances. Backup of prior values in docs/backups/member_permissions_nimra_2026-12-18.json.
- 18/12/2026 DEPLOY: production = 328d543 (Vercel GP6FHUFcW4FusCyTpYtE32PpK66u), Ready. ROLLBACK = fc643eb (Vercel 8j3uha62ZgYRe13nLaeMtwvgjjYt). Live checks passed: page loads under Hospitality, upload panel, all API routes 401 when not signed in, Members drawer shows the Bank Alliances section (Nimra: 2 on). NOT yet tested: the three test accounts (password only in Vercel env, needs the user's card) and a real upload of the November files.

## 18/12/2026 (later) — Access now lives in Members → widgets
- Two widgets under page "Bank Alliances": `bank_alliances.view` and `bank_alliances.manage` (Default / Show / Hide).
- Order of precedence: widget Show/Hide, then the older `can_*_bank_alliances` flags, then role default (Admin/CEO and Finance & Tax managers). PA never. Manage needs View.
- The separate "Bank Alliances" block in the permissions list was removed to avoid two places that can disagree. Old flags still honoured.
- Same rule on the server (`bank-alliance-access.ts`) and in the browser (`permissions.ts`, sidebar). Migration 306g switches both widgets on for Nimra.

## 18/12/2026 — Correction: Allied for Elysian is 70%, not 80%
- Migration 306h. Allied (ABL) share for Elysian Sweets is now 70% (all other Allied shares unchanged: Baranh 80%, HD 70%, Jhang 70%).
- Effect on November: Elysian Allied owed 10,255 -> 8,973; Allied total 1,886,507; all banks 5,639,231.

## 18/12/2026 — Share periods, lock after claim, history (migration 306i)
- A share has a first day and an optional last day. Empty last day = continues until changed. **The last day is inclusive** and swipes are judged on the day the customer swiped (not the bank's processing day): a deal that ended on 15/12 still covers a card used on 15/12 even if processed on the 16th or 17th.
- **Lock:** once a claim has been generated for a month (any status except cancelled), any share change that touches that month can only be made by Admin/CEO. Enforced in the database (`ba_set_share` / `ba_update_share` / `ba_end_share` take `p_is_admin`, set by the server from the user's role, never by the browser). Others see "🔒 Claimed".
- Shares are never deleted: add / edit / end, each logged in `ba_share_rule_log` (who, when, old and new values, whether an admin overrode the lock). Shown in "Change history" on the Shares & banks tab.
- Preview before saving: up to N swipes touched and the bank-owes change (`ba_share_preview`, calculated in the database).
- Swipes with no share valid on their date show as exceptions ("alliance ended, not started, or not set") and are not claimed.
- Admin changing a share after a claim exists does NOT alter the existing claim; cancel and regenerate it.


## No approval code = not claimed (21/12/2026, Khuram)
- Swipes whose approval code reads "null" or is blank are NOT approved and NOT eligible for discount or claim. They get status `no_approval` and are left out of every claim and total (migration 306j). This replaces the earlier decision (306f) to keep them claimed with a warning.
- They stay in the data (nothing deleted). The Overview box "No approval code — NOT claimed" lists them per bank so they can be checked.
- November 2026: 46 swipes, PKR 58,634 of bank share, left out. Banks owe PKR 5,580,597 after this change.
- Nimra's reconciliation (21/12/2026): her file differs from the app by voided swipes (she kept 3 voided originals, PKR 7,877) and one HBL Jhang gap (about PKR 101,102) still being traced.

## Allied shares changed (21/12/2026, Khuram - confirmed)
- ABL Baranh restaurants 70% (was 80%); ABL Haute Dolci 80% (was 70%); ABL K&K Jhang 70% and Elysian 70% unchanged. Applied before any claim existed. November bank total after this: PKR 5,521,706 (ABL 1,819,554). Numbers to be re-checked against Nimra's working before claims are generated.

## Several emails per bank (22/12/2026, Khuram)
- A bank can have many contacts. The "Add contact(s)" form accepts several emails at once (commas, spaces or new lines); one contact row is saved per email, duplicates for the same bank are skipped. No database change.
- The Send dialog now ticks every saved contact by default (all / none links to change it). Up to 25 recipients per send. Replies go to the sender.

## One claim per bank per company (22/12/2026, Khuram)
- The bank file (invoice) is no longer one per bank with every brand merged. There is one claim and one Excel file per BANK per COMPANY per month: Baranh, Haute Dolci, K&K Jhang, and Elysian Sweets (Elysian is its own file; merge with Jhang only if Khuram says so). Claim numbers look like BA-202611-ABL-HD. Migration 306l; ba_claims.group_code; unique per bank+month+company.
- Each file's sheets and SUMMARY only contain that company's branches and show the Company name. File name includes the company. Email subject and body name the company.
- November 2026 regenerated (drafts only, nothing sent): 19 claims, total PKR 5,521,705.71 (ties to the swipes).
- Month filter now on every tab: Claims and Upload history have an "All months" option; the other tabs use the month selector. Older months can be uploaded (the month comes from the file's From date). Share rules currently start 01/01/2026 - anything older needs a share with an earlier start date first.

## Receivables tracker, reminders and task lock (22/12/2026, Khuram) - migration 307
- New tab "Receivables tracker": per claim - invoiced, received, outstanding, days out (counted from the day the claim was sent), status, next step; "Record receipt" uses the existing payment form (part-payments allowed). Month filter applies.
- Daily job 09:00 PKT (`/api/cron/bank-claims-followup`, decisions made by `ba_followup_plan()` in Supabase):
  - Day 30: first reminder email to the bank contacts (claim workbook attached) AND the chase task goes live for the owner. Then a reminder to the bank every Monday morning until paid.
  - Task owner nudged by email every 3 days.
  - Day 45: escalation email to the owner's manager. 7 days after that: a Critical task + email for the HOD showing amount and bank (appears on their dashboard/tasks).
  - Owner = Nimra (nimra@baranh.pk), manager = Hamza Mumtaz, HOD = Kamran Saleem. Stored in `ba_followup_config` (days and people editable there).
- Task lock: tasks with source_type `bank_claim` / `bank_claim_hod` cannot be submitted, completed, cancelled, deleted or detached by hand while the claim has money outstanding (DB trigger `tasks_ba_claim_guard`). They close by themselves when the claim becomes paid (or cancel if the claim is cancelled) via trigger `ba_claims_close_tasks`. If a payment is voided, the next daily run creates a fresh task.
- The task is created when it goes live (day 30), not at send time. The tracker shows the "starts on" date from day 0.
- Banks with no contacts saved are skipped for the bank reminder (logged in the cron result) - add contacts before sending claims.
- Tested in a rolled-back transaction: manual complete/submit/delete blocked, part payment keeps task open, full payment completes it.

### Amendment 22/12/2026 (Khuram) - migration 307b
- The chase task is created when the claim is sent (not on day 30). Due date = sent date + 30 days. The bank may pay earlier; paying any time closes the task.
- From the due date: bank reminded every Monday morning (first one on day 30), owner nudged every 3 days. 15 days after the due date (day 45) the manager (Hamza) is told; 7 days after that the HOD (Kamran) gets a task + email with amount and bank, and is re-alerted every Monday until the money is received.
- Task creation happens in the send route (`ensureChaseTaskForClaim`); the daily job creates any missing task as a safety net.

## Bank Alfalah added (26/12/2026, migration 308)
- Bank Alfalah (BAF): bank 70% / merchant 30%, all companies, 01/06/2026 to 30/09/2026. Discontinued after Sep-2026 (per Nimra, 23/12/2026).
- 53 counted swipes in the September upload (K&K Jhang), discount PKR 87,088.47. Oct/Nov numbers unchanged.

## Card-bank rule (29/12/2026, migrations 309 and 309b)
- Trigger: Nimra's Aug-2026 ABL/JS Bank files differed from the app by two swipes (JS Bank cards used on an Allied offer: 658134 Baranh Gulberg PKR 1,358.89, 476179 K&K Jhang PKR 1,878.89). Nimra confirmed they are JS Bank discounts.
- Rule: bank is chosen from the offer code, EXCEPT: on any non-HBL offer, a swipe on another known bank's card is claimed from the CARD's bank at that bank's share; a named but unknown card bank (foreign) on a non-HBL offer is status `not_eligible` and not claimed. HBL offers keep foreign/other-bank cards (unchanged). Blank card bank name = offer bank.
- Checked all months old vs new (backup table ba_backup_resolved_20261229): only these 2 counted swipes moved (ABL 70% -> JS Bank 80%); 4 zero-money rows also changed bank label. No not_eligible swipes today. HBL and foreign cards unchanged.
- `not_eligible` shows in the Exceptions/Overview issue lists (309b).

## Claim covering letters (30/12/2026, migration 313)
- Every claim email now carries TWO attachments: a PDF covering letter (requests the reimbursement and states the amount and month) and the Excel workbook. The Claims tab has a "Letter" button next to "Excel" to download the letter alone.
- Wording follows the approved DIB/Dolci sample (Jul-2026): Dated / To (addressee, bank) / Subject: Reimbursement of amount against Discount / "Please make payment of PKR x/- for the month of <Month Year>" / claim reference / early response / Regards / stamp + signature.
- Amount, month, bank and claim number come straight from `ba_claim_detail` (bank_total). Nothing is calculated in the letter code (`app/lib/bank-claim-letter.ts`, `bank-claim-letter-data.ts`; library `pdf-lib`).
- Letterhead by company: Baranh = "BARANH (PRIVATE) LIMITED"; Haute Dolci = "DOLCI RESTAURANTS (PRIVATE) LIMITED"; K&K Jhang AND Elysian Sweets = "K&K BARANH JHANG" (Khuram, 30/12/2026). Footer = office address. Originals kept in `assets/bank-letters/` (the three Word letterheads + the sample letter).
- Addressee per bank: `ba_banks.letter_to_name` / `letter_to_title` (DIB = Ayaz Hussain, Manager Alliances); blank = "Manager Alliances".
- Stamp + signature: APPROVED by Khuram 30/12/2026 (preview reviewed). Images (background removed from his photos) are embedded in `app/lib/bank-letter-images.ts` (keys baranh / haute-dolci / kk-jhang; Elysian uses kk-jhang). Layout: stamp bottom-left under "Regards", signature on the "Authorised Signatory" line overlapping the stamp edge, as in the DIB sample. To change an image, regenerate that file. (The storage bucket `bank-letter-assets` created in 313 is unused.) Khuram chose PDF only (no Word copy).

### Letter date is fixed at sending (31/12/2026, migration 314)
- Before sending, the Letter button gives a PREVIEW dated today with a "DRAFT - NOT YET SENT" mark.
- On the first send the letter is dated that day (Pakistan date), saved as `sent/<claim_id>.pdf` in private bucket `bank-letter-assets`, and `ba_claims.letter_date` / `letter_path` are recorded after the send succeeds.
- After sending, the Letter button and any reminder email return the SAME saved PDF (original date, wording, stamp). Safety net: a sent claim with no saved copy is rebuilt using its sent date.
