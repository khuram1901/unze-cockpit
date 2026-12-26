# CCTV (`/cctv`, `/cctv/check`) — Decisions

Source of truth for the CCTV page. Approved by Khuram 26/12/2026.

## Purpose
The CCTV team checks every camera at every site each shift, reports faults and incidents, and hands over. IT fixes, the CCTV team confirms, and anything unfixed climbs to the CEO by itself.

## Who can do what (enforced by `cctv_access()` in the database, mirrored in `app/lib/permissions.ts`)
| Who | Default | Widget toggle |
|---|---|---|
| CEO/Admin, CCTV managers (Fareesa, Shah Zaib), Head of Admin (Akhlaq) | Everything | `cctv.view` |
| CCTV and Surveillance department | `/cctv/check`: shift check, incidents, handover. They keep Tasks and all other access | `cctv.entry` |
| IT department | `/cctv`, faults only: mark fixed, explain delay | `cctv.it` |
| Everyone else, PA included | Nothing | |

Tables have RLS on and no policies; `cctv_*` functions run for the service role only. `/api/cctv` passes the signed-in email and Postgres decides.

## Sites and cameras
Head Office 27, Baranh Head Office 11 (new location), FIEDMC 16 (Excel calls it FESCO), MEPCO 16, Meter Factory 28. Total 98. Unnamed cameras show as CAM n. Managers rename, add and remove cameras and add sites in the page. Excel history was not imported (Khuram's decision).

## Shift check
- Two shifts: Morning 08:00, Evening 20:00 PKT. Editable in the page.
- Tap only faulty cameras. Open faults carry over. One open fault per camera; a whole site or recorder failure is one fault.
- Site checklist comes from the Excel files (plant 14, meter 20, office 19). Camera and paperwork questions (`is_auto`) are not asked, because the app already knows. Everyday questions start on normal; Critical ones and any problem still open must be answered by hand. A problem needs a remark.
- A checklist problem opens an incident. The same problem next shift adds to `times_seen` instead of a new incident or email.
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
309a tables, security, starting data. 309b functions, 309d blank lines left out of incident emails (applied live as 309b part1, part2 and 309c; the file holds the final version).
