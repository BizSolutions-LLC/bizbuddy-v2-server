# Client update — BB-121 Cutoff Page type (List / Calendar)

> **Update 2026-12-15: the Calendar is being released.** Follow `docs/client-update-BB-121-calendar-release.md`. The "List only" note below is history.
>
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
| PadPro | Over 80h per cutoff (leave, training, everything counted) | Works. No change. |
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

## Suggested shift on multi-shift days (server, 2026-12-14)

Each approval row on `GET /api/cutoff-periods/:id/approvals` now has **`suggestedShift`**: the shift the punch most likely belongs to. It's a **hint only**. Scheduled on a multi-shift day still needs `shiftId` (`SHIFT_REQUIRED`), and the picker stays.

```json
"suggestedShift": {
  "id": "…", "shiftName": "Whole Day 1",
  "startTime": "07:30", "endTime": "17:30",
  "timeZone": null, "crossesMidnight": false,
  "overlapMinutes": 600,
  "basis": "overlap"
}
```

- **How it's picked:** the shift in `availableShifts` that the punch overlaps most. It is read in the shift's zone, the same way the approval reads it.
- **One shift per punch:** a shift goes to at most one punch of the employee. Example: on B&C Sat Nov 21, 7:29 AM → 5:38 PM gets the day shift and 5:58 PM → 1:58 AM gets the evening shift.
- **Already decided:** `basis: "approved"` means the punch was already approved against that shift (`approvedShiftId`). `overlapMinutes` is then null, and other punches won't get that shift as their suggestion.
- **`null`** when no shift is plotted, no shift overlaps the punch, or the punch is still open. In that case show nothing.
- **Driver/Aide:** the AM, Regular and PM rows of one punch share the same suggestion.
- **Field type:** new and optional, so nothing breaks before the client uses it.

**UI:**
- Next to "Pick shift…", show a small hint: "Likely: Whole Day 1 · 7:30 AM – 5:30 PM". Show it only when the day has more than one shift.
- In the picker, highlight the suggested shift with a "Suggested" tag. Keep the admin's click as the decision.
- The empty **"Window —"** line can show the suggested shift's times in grey, marked "likely", until a shift is picked. After that, show the picked shift.
- Times: as in `availableShifts`, in the shift's `timeZone` (null = company zone). Shifts from another zone show in the company zone, with the original times in small grey text.

**B&C: "Pick shift" as the default (proposal, user 2026-12-14):**
- When a row has at least one shift in `availableShifts`, open it with **Pick shift** selected instead of Actual. Actual stays one click away.
- With no shift plotted, Pick shift is greyed out and Actual is the default, as today.
- **Approve** on a Pick shift row without a chosen shift opens the picker, with the suggested shift highlighted. Never send `approvalMode: "schedule"` without `shiftId` on a multi-shift day.
- **"Approve remaining":** Pick shift rows without a chosen shift stay pending. The footer already says so.
- **Show the pay before the click.** B&C Scheduled still cuts at the shift end ("cut, don't fill"). So with Pick shift as the default, the one-click amount is usually lower than Actual. Example: 7:29 AM → 5:38 PM on a 7:30 AM – 5:30 PM shift pays about 9h instead of 9.14h, and the 8 minutes after 5:30 PM don't reach the daily OT block. The row's button should show the hours for the picked shift.

## Raw grace: one rule for every company, settings decide (server, 2026-12-14)

**What Raw pays now, DayCare and B&C alike:**
- **Late clock-in within Grace Period** (`gracePeriodMinutes`): counted from the shift start.
- **Early clock-out within Early Clock-Out Grace** (`earlyClockOutGraceMinutes`): counted to the shift end. **New for B&C**: before, B&C Raw only had the late grace.
- **Which shift it's measured against:** the punch's **own shift**. On B&C, if you send `shiftId` with Raw, that shift is used. Otherwise it's the shift the punch overlaps most, the same rule as `suggestedShift`. Before, B&C used the day's first shift, so on a two-shift day the evening punch could lose its grace.
- **The punch's times are never changed.** Only the paid hours (`actualHours`) get the grace.

**Settings: 0 now means off** (Configurations → Time-keeping):
- `gracePeriodMinutes: 0` turns off the late grace. Before, 0 was saved as 15.
- `earlyClockOutGraceMinutes: 0` turns off the early clock-out grace. Before, 0 was ignored.
- `null` still resets to the defaults (15 / 20).
- The form should accept 0 and explain it, e.g. "0 = off".

**On `GET /api/cutoff-periods/:id/approvals`:** `graceRules: { lateGraceMinutes, earlyOutGraceMinutes }` (0 = off). Use it for the **Raw / Actual button preview**, so the hours shown include the grace the approval will add. Example: a 7:35 AM clock-in on a 7:30 AM shift with 15 min grace pays from 7:30 AM.

**Request (B&C Raw):** `approvalMode: "raw"` may now carry an optional `shiftId`. Send it when the admin picked a shift and then chose Actual/Raw, or send the `suggestedShift.id`. If the shift isn't on that day, the server uses the best match. It never returns an error for this.

## "Something looks wrong" on a day (proposal, 2026-12-14)

No new report feature. Each case already has its own fix:

| What's wrong | Where it's fixed |
|---|---|
| Punch times wrong (missed clock-out, e.g. B&C Patricia Macasaet Nov 18, 3:50 PM → 4:48 AM) | **Edit** with a reason, or **Pick shift**, or **Exclude**. Already on the panel. |
| Shift missing or wrong in the schedule ("No schedule") | The schedule. A "Plot a shift" / "Open schedule" link next to "No schedule", for that employee and date. |
| The page or a number looks wrong (a bug) | The existing **Send Feedback** panel, opened from a small "Report a problem" link at the bottom of the day panel, **pre-filled**: category Bug, title "Cutoff · {employee} · {date}", and the description starting with `cutoffPeriodId`, `timeLogId` / `approvalId` and the hours shown. The auto-captured page stays as it is. |

- **No server change for feedback.** `POST` feedback already stores the page, title and description.
- **Feedback goes to BizBuddy, not to the company.** So it's for page problems. Mistakes in the company's own data are fixed with the actions above.

## Calendar fixes found in B&C testing (2026-12-14)

### 1. No OT decision on days with more than one punch
**Seen on:** B&C, Arlene Falces, Fri Nov 20 (Nov 16 – 29).
- Two punches, both approved: 3.25h Raw + 6.00h Scheduled · Evening 1 = 9.25h.
- The server made a daily OT block of **1.25h**, which is correct.
- The day shows "+1.25h OT?" and the header shows "OT TO DECIDE 1.25h", but the day panel has **no button to decide it**.

**Cause** (`CutoffReviewCalendar.jsx`):
- **Approve OT / No OT** (`decideBlock`) only render in the **one-punch** day layout, around line 2008.
- The **multi-punch** layout (one "Regular" card per punch, with the "Approve remaining" footer) never shows them.
- Only the keyboard shortcuts (A / R) and the List page can decide it today.

**Fix:** in the multi-punch layout, once the day's block is pending, show the same two buttons under the rows:
- **Approve OT · {hours}** and **No OT**, calling `PATCH /api/cutoff-periods/:id/ot-blocks/:otBlockId` exactly as the one-punch layout does.
- Show them only when every punch of the day is decided. The block is built from approved hours only, so it only exists after that.
- Once decided, show the result line as the one-punch layout does: "✓ Approved · {paid} + {OT} OT", or "no OT".
- **Cutoff-basis companies (PadPro):** the block is per period, not per day, so nothing changes there. Their OT is still decided from the employee header ("Approve OT").

No server change.

### 2. "Window —" after a row is approved
**Seen on:** B&C, Gemma Navarette, Mon Nov 16.
- **Pending:** the row shows "Window 5:00 AM – 8:00 AM · best match".
- **After approving** (Raw): it shows "Window —".

**Fix:** keep the window line after the decision, so the reviewer can see which shift the pay was measured against.
1. `approvedShift` is set (Scheduled with a picked shift): show its times, no "best match".
2. Otherwise `suggestedShift` (e.g. Raw on a shift day): show its times with "· best match". Raw's grace is measured against this shift.
3. Neither: "No schedule", as on days without a shift.

Both fields are already on every row of `GET /api/cutoff-periods/:id/approvals`. No server change.

### 3. Reset OT (server, 2026-12-14)
A decided OT block can now go back to pending, like **Reset** on a punch. Before, the only way was to reset one of the day's punches.

**Request:** the same endpoint as Approve OT / No OT.
```
PATCH /api/cutoff-periods/:id/ot-blocks/:otBlockId
{ "action": "reset" }
```
- **Answer:** `200 { message: "OT block reset to pending.", data: block }`. The block is back to `pending`, with no approver, time or note.
- **Errors:**
  - `400 OT_BLOCK_ALREADY_PENDING`: the block isn't decided.
  - `400`: the period is locked or processed.
  - `409 SYNC_IN_PROGRESS`: a sync is running, as for the other actions.
- **Who:** admin, supervisor and superadmin, the same people who can approve it.
- Approving or excluding a block that's already decided now says "Reset it first."

**UI:** wherever a decided block shows ("✓ Approved · {paid} + {OT} OT", "no OT", or the employee header for PadPro's per-period block), add a **Reset OT** button:
- secondary style, next to the punch's Reset;
- refresh the day after it.
- Keep **Reset** (the punch) as it is. It resets the punch and recomputes the day's OT.
- **Open periods only.** Hide the button for locked or processed periods.
- **Multi-punch days:** put Reset OT with the Approve OT / No OT buttons from item 1.
- **List page:** a Reset OT next to decided OT rows would be good too. Same call.

### 4. Edit is missing on the Calendar
**Seen on:** B&C, any pending row (e.g. Patricia Macasaet, Thu Nov 19).
- Each row offers **Pick shift** and **Actual** only. There's no way to approve with corrected times.
- In `CutoffReviewCalendar.jsx`, "Edit" only appears as a **label** on punches that were already edited.
- Sending an edit (`editedClockIn` / `editedClockOut`) only exists on the **List** page (`CutoffReview.jsx`, `cutoffReviewShared.jsx`).

**Fix:** add **Edit** as a third choice on every row, next to Pick shift and Actual. It's needed on one-punch and multi-punch days, every company, every punch type the List allows Edit on.
- **Fields:**
  - **Clock-in** and **Clock-out**: date + time in the **company zone**, prefilled with the real punch. They may cross midnight: clock-out on the next day.
  - **Reason**: required, 5–500 characters, with a counter.
- **Preview:** the hours it will pay, clock-out − clock-in minus the lunch rule, the same as the List's Edit. Show it on the option like the other two ("Edit · 8.00h").
- **Approve sends** the same request as the List:
  ```
  PATCH /api/cutoff-periods/:id/approvals/:approvalId
  { "action": "approve", "approvalMode": "edit",
    "editedClockIn": "<ISO>", "editedClockOut": "<ISO>", "reason": "Forgot to clock out" }
  ```
- **Errors:**
  - `400 EDIT_REASON_REQUIRED`: missing or short reason. Show it under the reason field.
  - `400`: "Edited clock-out must be after clock-in."
- **After approval:** "✓ Approved · Edit · {hours}", with the reason visible (on hover is fine) and the real punch in small grey text below, as for the other modes.
  - **Seen 2026-12-15** (BizSolutions, Miguel Alviar, Thu Nov 19, approved with Edit at 8.45h): the row still shows the **Schedule 8h / Actual 5.52h** choice with **Actual** selected, and the punch line shows the clocked times (3:33 PM → 10:04 PM). On an Edit row, hide the Schedule / Actual choice and show **"Edit · 8.45h"** with the **edited** times (`approvedClockIn` / `approvedClockOut`), plus the clocked times in grey.
- **"Approve remaining" (bulk):** **never** includes Edit rows. Bulk has no reason or times per row, so rows set to Edit stay pending and are approved one by one, the same as Pick shift rows without a shift.

No server change: Edit with a reason has been supported since 2026-11-27 (see "Approve actions: final rules").

### 5. Schedule hours preview wrong on a shift from another zone
**Seen on:** BizSolutions, Carlo Corcuera, Fri Nov 27. The shift is 8:00 AM – 5:00 PM Manila; the company is in Los Angeles.
- The row's window is right ("4:00 PM – 1:00 AM · best match"), but the **Schedule** option shows **2h**. It should be about 8h.
- It shows 2h before and after approval. The approval itself stores and pays **8h**, so only the preview is wrong.
- **Cause:** for companies other than B&C, `CutoffReviewCalendar.jsx` (`staffAnalysis`) works out the Schedule hours from `scheduleInfo` or the shift from `/api/timelogs`. When neither has this punch's shift, `punchRowBasic` falls back to the row's stored `scheduledHours`, which isn't the shift length for this punch.

**Fix:** when `staffAnalysis` can't find the shift, take the shift from the row's **`suggestedWindow`** (`startIso` / `endIso`, built in `cutoffReviewShared.jsx` from the server's `suggestedShift`; the same window the "best match" line shows).
- **Schedule hours** = window end − window start − `lunchDeductionMinutes` (here 9h − 1h = **8h**).
- Never show the stored `scheduledHours` as the Schedule preview.
- If the row has no window at all, show **"No schedule"** and offer Actual only, as on other days without a shift.

### 6. Approved OT reads as if added on top
**Seen on:** BizSolutions, Miguel Alviar, Thu Nov 26, approved With OT.
- The panel shows "Regular 8.24h · Overtime 0.24h · Paying 8.24h · 0.24h OT" and the badge "Approved · Scheduled · Development Team · 8.24h + 0.24h OT".
- That reads like 8.48h. In fact the **0.24h OT is part of the 8.24h**: the row's paid hours already include the time past 8h, and the OT block only decides whether that part is OT. The week total (32.24h) is right.

**Fix:** split the paid hours, never add them together.
- **Regular** = paid hours − approved OT (here **8h**).
- **Overtime** = approved OT (**0.24h**).
- **Paying** = the paid hours (**8.24h**).
- **Badge:** "Approved · Scheduled · Development Team · 8.24h (incl. 0.24h OT)".
- **Same rule everywhere** these numbers appear: the day cell chip, the week column, the side panel and the List page.
- **While the OT is still pending** (and after Reset OT), apply the same split. Seen 2026-12-15 (Salome Canonigo, Mon Nov 16): the panel shows "Regular 8.06h · Overtime 0.06h". It should show "Regular 8h · Overtime 0.06h (to decide) · Paying 8.06h". After **No OT**, "Regular 8.06h" with the overtime struck through is right: the hours stay, paid as regular.

### 7. Show that a save is in progress
**Seen on:** every approve, exclude, reset and OT decision.
After a click, the server saves the row, then recalculates that day's and week's OT a moment later. Until the page reloads the period, the day cell and the week column still show the **old** numbers, which looks like a wrong save.

**Fix:**
- **From the click until the refreshed approvals and OT blocks have arrived:**
  - the clicked button shows a spinner and "Saving…";
  - all of that day's action buttons are disabled, so a second click can't send a second request;
  - the **day cell** and the **week column** show a small spinner, or a skeleton bar, in place of the hours.
- **If the request fails,** remove the spinners, show the server's message, and keep the old numbers.
- **Don't** show optimistic numbers before the server answers. OT is decided on the server, and a guessed figure that changes a second later is what confused testers.

### 8. Show when the clock-out was automatic
**Seen on:** BizSolutions, Ivan CJ Villanueva, Mon Nov 16: 4:37 AM → 2:00 PM, where 2:00 PM was set by the system.
- The Calendar shows "Clock out 2:00 PM · on time" with nothing saying the employee **never clocked out**. The system closed the punch at the shift end.
- The approver can't tell that the end time is a guess, and Approve or Raw pay it as worked.
- The List page already shows the tag "Auto clock-out triggered" (`cutoffReviewShared.jsx`, `SHOW_AUTO_CLOCKOUT_TAG`). The Calendar doesn't.

**Data:** already in `/approvals` as `timeLog.autoClockOut` (`true` when the system closed the punch). No server change.

**Fix (Calendar, one-punch and multi-punch layouts):**
- **Clock-out line:** "2:00 PM · **auto clock-out**", in amber, instead of "on time" / "left early" / "past shift".
- **Chip on the row:** "Auto clock-out". Keep it **after approval** too, in grey, so it's still visible when reviewing later. The List hides it once approved; the Calendar shouldn't.
- **Hint under the hours:** "Didn't clock out: the system closed the punch at the shift end. Check the real end time and use Edit if it differs."
- **Day cell:** a small "Auto out" chip, like "Over 8h", so these days stand out in the month.
- **"Approve remaining" (bulk):** don't skip these rows, but list how many auto clock-outs it includes in the confirm ("2 auto clock-outs included").

### 9. "Left early" shown on an automatic clock-out
**Seen on:** PadPro, Robert Ramirez, Wed Nov 25 (Driver/Aide, locked cutoff): 6:30 AM → 1:30 PM. The system closed the punch at 1:30 PM, but the Driver PM window ends at 2:45 PM.
- The day banner says "Left 75m early · Clocked out at 1:30 PM", and the Driver PM row shows the blue tag "Left 75m early" next to "Auto clock-out".
- He never clocked out, so "left early" is wrong. The 75 minutes are the gap between the system's close time and the window end, not time he walked away.

**Data:** `timeLog.autoClockOut` (`true` = the system closed the punch). No server change for the wording.

**Fix (Calendar and List, every punch type):** when `autoClockOut` is true:
- **Never show "Left Xm early"** on the row or in the day banner.
- **The row tag** becomes "Auto clock-out · 75m before the window ended" (amber while pending, grey after approval, as in item 8).
- **The day banner** becomes "Auto clock-out at 1:30 PM · 75m before the Driver PM window ended", with the hint "Didn't clock out. Actual pays only to 1:30 PM; use Schedule or Edit if they worked to the end."
- **On segments after the close time** (here Driver PM, Actual 0h), add the hint under the choices: "Actual is 0h because the system closed the punch before this window."
- **If the close time is at or after the window end,** show the same tag with no minutes ("Auto clock-out").
- **"Approve remaining":** count these rows in the confirm, as in item 8.

**Status:** built by the client, 2026-12-15. **One wording fix:** the banner says "Auto clock-out · Auto clock-out at 1:30 PM · …". Say it once: "Auto clock-out at 1:30 PM · 75m before the Driver PM window ended".

**Related server fix (2026-12-15, no API change):** the auto clock-out used only the roster's latest shift end. PadPro rosters only the Regular Shift (8:00–1:30), so Driver/Aide punches were closed at 1:30 PM and the Driver PM segment was cut off. Driver/Aide punches (full day and PM-only) now run to the end of the Driver PM window: the rostered "Driver/Aide PM Shift", else the company template of that name, the same source the cutoff page uses (`src/services/liveUserService.js`). This applies to new clock-ins only; punches already closed keep their times.

### 10. Punch Logs: early clock-in measured to the wrong window on Driver/Aide days
**Status:** built by the client, 2026-12-15.

**Seen on:** Punch Logs page, row details, Robert Ramirez, Wed Nov 25: "Clock-in 06:30 AM · 90 min before schedule (08:00 AM), excluded".
- On a Driver/Aide day, the paid day starts at the **Driver AM window** (6:45 AM), not at Regular (8:00 AM). Only **15 min** was unpaid. The hours shown are right (1.25 + 5.5 + 1.25 = 8h); only the sentence is wrong.

**Fix (client text only):** for Driver/Aide punches (full day or AM-only), measure early clock-in to the Driver AM window start: "Clock-in 06:30 AM · 15 min before the Driver AM window (06:45 AM), not paid". PM-only punches measure to the Regular start, as today.

### 11. Faster saves on the Calendar (measured 2026-12-15)
**Status:** built by the client, 2026-12-15.

**Measured in production (PadPro, Driver/Aide):**
- one approve click = a preflight (~190 ms) + the PATCH (~240 ms);
- then the page reloads `approvals` (360–880 ms), `timelogs?from=…` (420–530 ms) and the cutoff (~190 ms), each with its own preflight;
- the Calendar locks the **whole day** until all of that is back, so a 3-segment day takes three times as long.

The List page doesn't lock the day, so AM, Regular and PM can be clicked back to back. The server already handles that safely (below).

**Server (done 2026-12-15):** CORS now sends `Access-Control-Max-Age: 7200`, so the browser stops repeating the preflight before every request. Nothing to change on the client.

**Fix (Calendar):**
- **Lock only the row being saved:** its button shows "Saving…", and a second click on that same row does nothing. The other rows of the day stay clickable.
- **"Approve remaining"** stays clickable, but must **leave out rows whose request is still in flight**. Otherwise the same row is sent twice, possibly with two different modes.
- **After approve / exclude / reset / an OT decision, reload only `approvals`.** `timelogs` and the cutoff don't change on an approval, so drop those two reloads.
- **Combine reloads:** while several requests are in flight, reload `approvals` once, about 300 ms after the **last** one returns, not once per click.
- **As each request returns,** mark its row Approved / Excluded from the response (`data.status`, `data.actualHours`, `data.approvalMode`). The day cell and week column keep the spinner from item 7 until the combined reload arrives, and their numbers come only from that reload (no optimistic totals).
- **If a request fails,** only that row goes back to pending, with the server's message; the others keep their result. Still do the combined reload, so the page matches the server.
- **Approvers:** on a Driver/Aide day, set each flagged row's option, then use "Approve remaining". One request instead of three.

**Why parallel clicks are safe on the server (checked 2026-12-15):**
- each segment is its own approval row;
- the Driver/Aide sync-back to the punch checks after saving, so whichever request finishes last writes the day's totals (running it twice is harmless);
- bulk approve only touches rows that are still pending;
- OT blocks are upserted on (cutoff, employee, date). In a rare race one recalculation can fail; it's logged, the others still run, and **Sync** recalculates if an OT figure ever looks stale.
