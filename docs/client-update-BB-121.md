# Client update — BB-121 Cutoff Page type (List / Calendar)

> **Release v2.12.0 (2026-12-04): List type only.** The Calendar type is not released yet (user decision). `GET /api/company-settings` always returns `cutoffPageView: "list"`, and `PATCH` with `"calendar"` returns 400 `CUTOFF_CALENDAR_NOT_AVAILABLE`. Hide the Calendar option (or show it as "Coming soon") and always show the List page. Everything else in this file (shift-zone fix, approve rules, sync job) ships now.

**Server version:** v2.11.12. **Web only:** the mobile app is not affected.

## What changed on the server
There is one new company-wide setting, `cutoffPageView`, on the existing company settings endpoints. Nothing else changed: the cutoff list, review, approval, OT, sync and finalize endpoints are exactly as before.

| Value | Page |
|---|---|
| `"list"` (default) | Today's pages: `/dashboard/company/cutoff-periods` + `.../:id/review` (**List Type**) |
| `"calendar"` | The new **Calendar Type** |

Every company starts on `"list"`, so nobody sees a change until an admin switches it.

### Read it
`GET /api/company-settings` → `data.cutoffPageView` (`"list"` or `"calendar"`)

### Save it (admin / superadmin; supervisor for this field only, during development)
```http
PATCH /api/company-settings
{ "cutoffPageView": "calendar" }
```
- **200:** the response `data` includes `cutoffPageView`.
- **400:** `{ "error": "cutoffPageView must be one of: list, calendar" }` for any other value. Unlike some older fields, it is not silently defaulted.
- **403:** for employees, and for a supervisor whose request contains anything besides `cutoffPageView`.
- **Supervisors (during development):** a supervisor can save this setting only if the body is exactly `{ "cutoffPageView": ... }`. Every other company setting stays admin/superadmin only. The choice still applies to the whole company, admins included.
- The field is optional: leaving it out of a PATCH keeps the current value, so the other Configurations sections don't need to send it.

## UI to build
1. **Configurations → new "Cutoff Page" section.** A List / Calendar choice, editable by admins and (during development) supervisors, read-only (or hidden) for everyone else. Save it with a body that holds only `cutoffPageView`. It applies to the whole company.
2. **Cutoff page routing.** Read `cutoffPageView` (already fetched with the company settings) and show the List or Calendar page. Supervisors follow the company's choice.

## Notes on the Calendar Type designs (agreed in planning)
Use the **same endpoints, buttons and calls** as today. No new or faster endpoints until after BB-114 batch 1 (~2026-11-28).

- **Data sources:**
  - List cards, tabs and "Needs your attention": `GET /api/cutoff-periods` (`approvalStats`, `paymentDate`, `status`, `payrollExport`) + `GET /api/cutoff-settings/departments` ("no upcoming period").
  - Review / calendar: one `GET /api/cutoff-periods/:id/approvals` per period. It returns every employee at once (`data`, `leaves`, `otBlocks[].breakdown.days`, `fixedHours`, `otBasis`, thresholds, `companyTimezone`).
  - Buttons: Approve OT → `approveOtBlock`; "Pay Driver PM on schedule" → the existing Approve Schedule; bulk → `bulkUpdateApprovals`; Sync / Finalize unchanged.
- **Load:** `/approvals` is the slowest cutoff endpoint, and it writes data every time it's read. Until Nov 28:
  - keep each period's response while the page is open;
  - call it again only after an action or a Sync;
  - never prefetch other periods. The period cards in the merged design must not each trigger a load.
- **Previous-cutoff days / "carried in" week totals:** show neighbouring cutoff days greyed out without hours, and drop "carried in". Showing them would need a second `/approvals` call on the previous (locked) period.
- **OT rule toggle (Daily / Weekly / Cutoff):** don't recalculate OT in the browser. Show the company's rule (`otBasis` + its threshold) only, so the page never shows a number payroll won't pay.
- **"Rejected" counts:** the server reports rejected and excluded together as `approvalStats.excluded`, so label it as excluded.
- **"Mark as processed" / "Finalize":** the server doesn't block marking an open period as processed yet. The "decide on overtime first" rule is enforced in the browser only for now.
- **Not only Driver/Aide:** the calendar cells also need to cover:
  - regular daycare staff (no segments);
  - B&C (shift picker);
  - fixed-hours employees (flat 80h);
  - leave days, including the `reverted` status (BB-125);
  - training punches;
  - punch-vs-leave conflict days.
- **Days:** bucket punches into calendar days in `companyTimezone` from the response, never the browser's zone.

## Exclude note fix (server v2.11.12)
`PATCH /api/cutoff-periods/:id/approvals/:approvalId` with `action: "exclude"` (or `"reject"`) used to save `reason || notes`, so the note was dropped whenever a reason was sent. The server now keeps both in the record's `notes`:

| Sent | Saved `notes` |
|---|---|
| `reason` + `notes` | `"<reason> — <notes>"` (just one copy if they're the same) |
| only `reason` or only `notes` | that value |
| neither, `reject` | `"Rejected by supervisor"` |
| neither, `exclude` | `null` |

- The request and response are unchanged, so the client can keep sending both fields. To show them apart again, split the saved `notes` on `" — "`.
- Notes already lost on past records can't be recovered.
- Bulk exclude (`/approvals/bulk`) takes only `notes` and was never affected.

## Shift time zone fix (server, after v2.11.26)
Found while testing the Calendar with BizSolutions LLC: the company is in Los Angeles, but its shifts are in Manila (`shift.timeZone`).

**What the server fixed (no API change):**
- **Late, undertime and OT on a punch** (`computeTimeLogSummary`, which runs on Sync) now read the shift in its own zone. Before, an on-time Manila punch could show "Late 476m".
- **Approve Schedule, Approve Raw, bulk approve and Honor Punch** now take the punch's date in the shift's zone. They join the shift times to that date in the same zone.
  - Before, the date came from LA and the times were read in Manila, so the schedule could end before the clock-in. That stored negative hours (Nov 1: −15h).
  - Approved hours now never go below 0. A punch that falls outside its schedule window is approved at 0h and logged on the server.
- **Next-day shift lookup:** approvals for companies west of UTC no longer pick the next day's shift. For LA companies this showed when the next day's shift was different or missing.

**What the client should change (Calendar "Schedule" preview):**
- Read each shift in `shift.timeZone` when it is set, and fall back to `companyTimezone` only when it isn't.
- Pick the punch's day in that same zone, then put the start and end times on that date in that zone.
- An end at or before the start, or `crossesMidnight`, means the end is the next day.
- Never show a negative preview. Show 0h and a hint that the punch is outside the schedule.

Mobile: no change.

**Display rule (agreed 2026-11-27):**
- Everything on the page is **shown in the company zone** (`companyTimezone`): dates, the calendar day, clock times, scheduled times, late/early minutes, hours. Never the browser's zone or the employee's.
- The shift is **read in the zone it was entered in** (`shift.timeZone`), then converted to the company zone.
- When the shift's zone differs from the company's, show the shift-zone times in small text below.

**Worked example: BizSolutions LLC, Carlo Corcuera, Wed Nov 25, 2026**
- Company zone: Los Angeles. Shift: Regular 8:00 AM – 5:00 PM, `shift.timeZone = Asia/Manila`. Manila is 16h ahead of LA in November.
- What the page shows today is wrong. It reads 8:00 as LA, which gives:
  - "late 7h 52m";
  - "6h 57m past shift";
  - the "about 8h late on 6 of 6 days" banner;
  - a Scheduled bar drawn at 8 AM – 5 PM.

What it should show:

| | Shows (LA) | Small text below |
|---|---|---|
| Day | Wed Nov 25 | |
| Scheduled | 4:00 PM – 1:00 AM | 8:00 AM – 5:00 PM Manila |
| Clock in | 3:52 PM, 8m early | 7:52 AM Manila |
| Clock out | 11:57 PM, 1h 3m early | 3:57 PM Manila |
| Clocked | 8.08h | |

- The server's stored late/undertime for these punches are corrected on the next **Sync** (`computeTimeLogSummary` now reads the shift zone).
- Expected approvals (1h unpaid lunch taken off), no OT block either way:
  - **Scheduled = 8.00h:** the shift as scheduled, 4:00 PM – 1:00 AM = 9h − 1h.
  - **Raw = 7.08h:** 3:52 PM → 11:57 PM, 63 min early (beyond the 20 min Early Clock-Out Grace), so 8.08h − 1h.
- Don't convert shifts to LA times: LA changes its clocks and Manila doesn't. The same Manila shift is 4 PM – 1 AM LA in winter and 5 PM – 2 AM in summer.

### Shift data on `GET /api/timelogs` (server, 2026-11-27)
- Each `userShift` / `userShifts[].shift` now includes `timeZone` (null = company zone) and `crossesMidnight`.
- **Which shift is attached changed too.** A punch now gets the shifts assigned on the punch's date **in each shift's own zone**.
  - Before, it got the shifts on its company-zone date. For BizSolutions that's the wrong day: an LA Sunday 4 PM punch is the Manila Monday shift, and it used to get none.
  - For LA or no-zone shifts nothing changes.
- **Web rule** (as agreed):
  - Read the shift in `shift.timeZone`, falling back to `companyTimezone`.
  - Put start and end on the punch's date in that zone. An end at or before the start, or `crossesMidnight`, means the end is the next day.
  - Show everything in the company zone, with the shift-zone times in small text below.
  - A punch entirely outside its window shows 0h, never a negative figure.

## OT answers (2026-11-27)

### How each live company works
| Company | OT rule | Status |
|---|---|---|
| PadPro | Over 90h per cutoff (leave, training, everything counted) | Works. No change. |
| B&C | Over 8h per day, whatever the schedule says | Works. The per-day `breakdown` under each block is fixed (below). |
| BizSolutions LLC | Over 8h per day, verified OT only | **Was broken:** DayCare + Daily, so blocks were computed but never sent. Fixed (below). |

### Server changes (no API shape change)
- `GET /api/cutoff-periods/:id/approvals` now returns `otBlocks` for **every** company, not only B&C or Cutoff basis. The List page already renders them and calls `PATCH /:id/ot-blocks/:otBlockId`, so the web needs no change.
- Daily blocks: `breakdown.days` / `totalHours` / `otHours` now read the block's real day. Before, `block.date` was converted to the company zone, which gave the previous day west of UTC, so the breakdown came back empty.
- Read `block.date` as a plain `YYYY-MM-DD` date (`date.slice(0, 10)`). Never convert it to the company or browser zone.

### Answers to the open questions
- **a. "Regular only":** OT is a separate approval on top of regular hours, as it is today. The server doesn't change the stored hours (`actualHours`).
- **b. Weekly:** no company uses it. Blocking it in settings is low priority, for later.
- **c. DayCare + Daily:** yes, BizSolutions LLC. That's the fix above.

### "OT decisions per day" request: later ticket
Only the Daily companies (B&C, BizSolutions) need it on the Calendar, so it becomes its own ticket. Corrections for that draft:
- **Action names:** the real call is `action: "approve"` plus `approvalMode: "raw" | "schedule"`. There is no `"approve-raw"`.
- **Honor Punch:** it is its own resolve-conflict route.
- **`withOT`:** Approve Schedule already has this flag (keeps the real clock-out past the shift end). Define `otDecision` alongside it.

### Fixed-hours employees (BB-089): display question
- **Pay:** the flat hours per cutoff, with paid leave included. Punches on scheduled days are auto-excluded. Only off-day punches can be approved, as OT.
- **Data:** `/approvals` already sends both the flat rows (`fixedHours`) and the punches. No server change.
- **Recommendation:**
  - Show **clean** hours (scheduled hours, adding up to the flat total) as the main number.
  - Show **raw** hours underneath in small grey text ("punched 7.6h"), with a clear "not paid" label, so admins don't try to "fix" them.
  - Off-day punches stay the only thing to approve.

### Lunch on approval: now follows the settings (server, 2026-11-27)
DayCare REGULAR approvals (Schedule, Raw, Edit, bulk, Honor Punch) now take off unpaid lunch. They use the same rule as the punch summary and B&C:

| Setting | Lunch taken off |
|---|---|
| Department **Paid** lunch breaks | nothing |
| Unpaid, auto-lunch marked Deductible | its minutes |
| Unpaid, auto-lunch not Deductible | nothing (paid, record only) |
| Unpaid, punched lunch | punched time, or the company minimum if that's longer |
| Unpaid, no lunch | company **Minimum lunch deduction** |

**What this means for each company:**
- **BizSolutions:** unpaid, minimum 60, so 1h comes off.
- **PadPro:** minimum 0, so only a punched lunch comes off. Driver/Aide segments are unchanged (BB-092).
- **B&C:** unchanged. Their approval already paid net hours, with each shift template's Deductible switch deciding.

**What the buttons should preview.** Example: BizSolutions, Tue Nov 24, shift 4:00 PM – 1:00 AM, in 3:37 PM, out 2:25 AM, no lunch punched.

| Button | Server action | Hours | Daily OT block (> 8h) |
|---|---|---|---|
| No OT | Approve Schedule | 4:00 PM – 1:00 AM = 9.00h − 1h lunch = **8.00h** | none |
| With OT | Approve Schedule + `withOT` | 4:00 PM – 2:25 AM = 10.42h − 1h = **9.42h** | 1.42h |
| Raw | Approve Raw | 3:37 PM – 2:25 AM = 10.81h − 1h = **9.81h** | 1.81h |

- **Don't show the clocked hours as the preview.** The card showed "10.81h" for both buttons.
- After approval, show the stored `actualHours`.

## Approve actions: final rules (server, 2026-11-27)
Definitions: `docs/CUTOFF_PAGE_GLOSSARY.md`, section 5.

| Action | Pays | Request |
|---|---|---|
| **Scheduled** | The shift as scheduled, **period**: start → end, minus unpaid lunch. **With OT** adds the real time after the shift end. | `action: "approve"`, `approvalMode: "schedule"`, `withOT?`, **`shiftId`** on a multi-shift day |
| **Raw** | The real punch with grace: late within the grace period → shift start; early clock-out within Early Clock-Out Grace → shift end; otherwise real times. | `approvalMode: "raw"` |
| **Edit** | The edited times, no snapping. | `editedClockIn` / `editedClockOut` + **`reason` (5–500 characters, required)** |
| **Exclude** | 0h | `action: "exclude"` |

**Errors** (`{ message, code }`, 400):
- **`SHIFT_REQUIRED`:** Scheduled on a day with more than one shift and no `shiftId`. Open the picker.
- **`SHIFT_NOT_ON_DAY`:** the `shiftId` isn't one of the employee's shifts that day.
- **`EDIT_REASON_REQUIRED`:** Edit without a reason.

**Multi-shift picker:**
- List the shifts from `GET /api/timelogs` → `userShifts[]`, with each shift's `timeZone`.
- Send the chosen `shift.id` as `shiftId`.
- **Bulk Scheduled** skips multi-shift days and returns them in `data.needsShiftPick` (timeLogIds). They stay pending, to be approved one by one.

**New on each approval** (`GET /api/cutoff-periods/:id/approvals`):
- `approvalMode`: `"schedule" | "raw" | "edit" | null`. Null means approved before this change, or pending.
- `approvedShiftId` + `approvedShift { id, shiftName, startTime, endTime, timeZone, crossesMidnight }`.
- Show them next to the status, e.g. "Scheduled · Whole Day 2". Reset clears them.

**Decided day display:** lead with the paid hours, and show the real punch as a small grey line underneath:
- **Paid hours:** `actualHours`.
- **Paid times:** `approvedClockIn` / `approvedClockOut`.
- **Real punch:** `timeLog.originalTimeIn ?? timeIn` / `originalTimeOut ?? timeOut`.
- Raw keeps the punch's own times, and with lunch taken off, paid hours ≠ end − start.

**B&C:** Scheduled keeps its current rule for now (cut, don't fill). It now also stores `approvalMode` + `approvedShiftId`, and Edit needs a reason.

**Server order:**
1. Run `scripts/add-approval-mode-shift-bb121.sql`.
2. Run `prisma generate`.
3. Restart / deploy. The new code writes the new columns, so approvals fail until the SQL has run.
