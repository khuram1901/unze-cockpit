# CCTV (`/cctv`, `/cctv/check`) — Decisions

Source of truth for the CCTV page. Approved by Khuram 26/12/2026.

## Purpose
The CCTV team checks every camera at every site each shift, reports faults and incidents, and hands over. IT fixes, the CCTV team confirms, and anything unfixed climbs to the CEO by itself.

## Who can do what (enforced by `cctv_access()` in the database, mirrored in `app/lib/permissions.ts`)
| Who | Default |
|---|---|
| CEO/Admin, CCTV managers (Fareesa, Shah Zaib), Head of Admin (Akhlaq) | Every section and the shift check |
| CCTV and Surveillance department | `/cctv/check`: shift check, incidents, handover. They keep Tasks and all other access |
| IT department | `/cctv`, Faults only: mark fixed, explain delay |
| Everyone else, PA included | Nothing |

**Per person** (Members → Widget Visibility → CCTV, 28/12/2026). Show or Hide always wins over the default:
`cctv.view` all sections · `cctv.dashboard` · `cctv.checks` shift check history · `cctv.faults` see faults · `cctv.it` mark faults fixed · `cctv.incidents` see and update · `cctv.handover` · `cctv.reports` · `cctv.setup` cameras and settings · `cctv.entry` shift check. A section's own setting beats `cctv.view` for that section. Access does not change who gets the emails.

Full access given by Khuram on 28/12/2026: Umair Ahmad, Taimoor Raza (311b).

Tables have RLS on and no policies; `cctv_*` functions run for the service role only. `/api/cctv` passes the signed-in email and Postgres decides.

## Sites and cameras
Head Office 27, Baranh Head Office 11 (new location), FIEDMC 16 (Excel calls it FESCO), MEPCO 16, Meter Factory 28. Total 98. Unnamed cameras show as CAM n. Managers rename, add and remove cameras and add sites in the page. Excel history was not imported (Khuram's decision).

## Shift check
- Two shifts: Morning 08:00, Evening 20:00 PKT. Editable in the page.
- **One screen for the whole shift** (redesigned 26/12/2026, approved by Khuram; the first version was too much work). Each location has "All OK" and "Problem". It reads "Nothing new" when something is already reported.
- A problem: choose what (Camera, Guard, Stranger…), then what happened, then save. Cameras can be picked several at a time. Saving a problem also finishes that location. Notes and photos are optional, except for "Something unusual" and "Small issue". More problems can be added later in the shift.
- Open faults carry over. One open fault per camera; a whole site or recorder failure is one fault. If IT marked something fixed, the operator answers "is it back?" before "All OK".
- The Excel checklist questions (plant 14, meter 20, office 19, plus office 20 "Anything else unusual?") are still behind the buttons: `cctv_checklist_items.quick_group` / `quick_options`. Not reported = recorded as normal, or NA when the same problem is still open. `is_auto` questions are never asked.
- A problem opens an incident. The same problem reported again while open adds to `times_seen` and, if High or Critical, is emailed again ("seen again").
- **Spot check:** once every location is done, one random High or Critical question per shift for the whole team (`cctv_spot_checks`, `cctv_spot_pick`).
- **Marked OK very quickly:** managers see shifts where every location was marked OK in under 2 minutes with no problems (`cctv_check_quality`, Shift checks tab). Information only, no email.
- Days of recording: once a week per location, shown when all locations are done and the last entry is over 7 days old.
- Photos are Folder-it links (`https://…folderit.com/…` only), always optional.

## Emails (`cctv_alerts` outbox, sent by `/api/cctv` at once and by `/api/cron/cctv-alerts` every 15 minutes)
| When | Who |
|---|---|
| Fault reported (one email per submission) | IT department, CCTV managers |
| 6 hours | Same people |
| 12 and 24 hours | Plus site head: Nadeem Khan (plants, Meter Factory), Akhlaq (the rest). At 24h IT must give a reason and fix date |
| 48 hours | CEO: Khuram for Head Office, plants, Meter Factory; Kamran for restaurants (Baranh Head Office included) and retail |
| High or Critical incident, at once | Plants: Nadeem Khan. The rest: Fareesa, Nadeem (IT), Akhlaq. Critical also goes to that site's CEO |
| Low and Medium incidents | 9am summary to the same people |
| Shift check missed | CCTV managers. A site only counts after its first check |

The clock stops while a fault is marked fixed. "Still not working" reopens it with the original start time. Site heads, CEOs and incident recipients are in `cctv_routing`; IT staff and CCTV managers are read from Members.

## Calculations (all in `cctv_dashboard()`)
- Uptime = (cameras checked − cameras down) ÷ cameras checked, over every shift check in the period. Bad angle and wrong time do not count as down.
- IT repair time = reported to marked fixed, average.
- Repeat camera = 3 faults in 30 days (editable).
- Sites never checked are left out of "Cameras working now".

## Testing
Test accounts see only sites with `is_test = true`; nobody else ever sees those. TEST sites email Resend's test inbox (`delivered+cctv-…@resend.dev`), never staff. Create one, test, delete it (everything under it cascades), and clear `cctv_alerts` and `notification_log` rows for it.

## Migrations
309a tables, security, starting data. 309b functions, 309d blank lines left out of incident emails (applied live as 309b part1, part2 and 309c; the file holds the final version). 310 one-screen shift check (replaces `cctv_check_home`, `cctv_submit_check`, `cctv_alert_incident`). 311 access section by section. 311b full access for Umair and Taimoor, and their emails put in lower case (the app matches the sign-in email exactly, so a capital letter locked them out).
